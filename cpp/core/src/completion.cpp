#include "completion.hpp"

#include <algorithm>
#include <cstddef>
#include <cstring>
#include <functional>
#include <iterator>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>

#include "editor.hpp"
#include "engine.hpp"
#include "language.hpp"
#include "snapshot.hpp"
#include "snippet.hpp"
#include "unicode.hpp"

namespace codepad {

using completion::Answer;
using completion::Extra;
using completion::Item;
using completion::Rank;
using completion::Source;

namespace {

// Why the provider is asked, as cp_completion_request reports it.
enum Reason : int32_t { kTyping, kCharacter, kByHand };

constexpr int32_t kTypingDelayMillis = 100;
// Enter and Tab may have been meant for the text when the list changed this recently.
constexpr int64_t kKeyGuardMillis = 75;
constexpr int32_t kPageRows = 8;
// With this many names that start like the word, nobody looks for one that is further away.
constexpr int32_t kFewNames = 20;
// A longer run of letters on a side of the caret is data, and reading it on every key would cost its length.
constexpr int32_t kMaxSide = 256;

int32_t as_int(size_t n) { return static_cast<int32_t>(n); }

// Where the start of a word went, -1 when the edit took it. What a keyboard puts right there belongs to the word.
int32_t start_after(int32_t start, const Change &c, bool typed) {
  auto from = static_cast<int32_t>(c.start);
  if (start < from || (start == from && typed)) return start;
  return start >= static_cast<int32_t>(c.end()) ? start + static_cast<int32_t>(c.delta()) : -1;
}

const Words &words_of(const cp_language &language) { return language.completions.get(language.ts); }

bool in_word(char16_t unit, std::u16string_view signs) {
  return unicode::is_name_unit(unit) || signs.find(unit) != std::u16string_view::npos;
}

// True when typing over a selection took the word at start, whole or from before it. A correction has a caret instead.
bool typed_over(int32_t start, const Change &c, Selection before, const Document &doc, std::u16string_view signs) {
  auto from = static_cast<int32_t>(c.start);
  auto to = static_cast<int32_t>(c.end());
  if (start < before.min() || start >= before.max() || from < before.min() || to > before.max()) return false;
  if (before.min() < start) return true;
  // The edit may hold only what differs from the selected text, so the word is looked for in the text before it.
  auto name_before = [&](int32_t at) {
    if (at >= from && at < to) return in_word(c.removed[static_cast<size_t>(at - from)], signs);
    return in_word(doc.unit_at(static_cast<uint32_t>(at < from ? at : at + c.delta())), signs);
  };
  int32_t end = start;
  while (end < before.max() && name_before(end)) end++;
  return !name_before(end);
}

// What tells one row from another on screen. An import of the same name from another module has another detail.
struct RowKey {
  std::u16string_view label;
  std::u16string_view detail;
  bool operator==(const RowKey &) const = default;
};

struct RowKeyHash {
  size_t operator()(const RowKey &key) const {
    std::hash<std::u16string_view> hash;
    return hash(key.label) * 31 + hash(key.detail);
  }
};

RowKey key_of(const Item &item) { return {item.label, item.detail}; }

// The order inside a rank.
bool comes_first(const Item &a, const Item &b) {
  return std::tie(a.order, a.near, a.sort, a.label, a.index) < std::tie(b.order, b.near, b.sort, b.label, b.index);
}

// Drops the items that look like one before them in the answer, then takes the order they have inside a rank.
void arrange(std::vector<Item> &items) {
  std::unordered_set<RowKey, RowKeyHash> keys;
  keys.reserve(items.size());
  std::erase_if(items, [&](const Item &item) { return !keys.insert(key_of(item)).second; });
  for (Item &item : items) item.letters = completion::letters_of(item.filter);
  std::sort(items.begin(), items.end(), comes_first);
}

// The whitespace that starts the line of at, up to there.
std::u16string indent_at(const Document &doc, int32_t at) {
  uint32_t start = doc.line_start(doc.line_at(static_cast<uint32_t>(at)));
  uint32_t end = start;
  while (end < static_cast<uint32_t>(at) && (doc.unit_at(end) == u' ' || doc.unit_at(end) == u'\t')) end++;
  return doc.text(start, end);
}

// text with the indent of the line that holds at on each line after its first.
std::u16string indented(std::u16string_view text, const Document &doc, int32_t at) {
  std::u16string lines = normalize_newlines(text);
  if (lines.find(u'\n') == std::u16string::npos) return lines;
  std::u16string indent = indent_at(doc, at);
  std::u16string out;
  for (char16_t u : lines) {
    out += u;
    if (u == u'\n') out += indent;
  }
  return out;
}

}  // namespace

void Completion::configure(const cp_completion_config &config, std::u16string_view triggers) {
  cp_completion_config next{config.enabled != 0, config.built_in != 0, config.provider != 0,
                            std::clamp(config.min_length, 1, 20)};
  if (std::memcmp(&next, &config_, sizeof next) == 0 && triggers == triggers_) return;
  config_ = next;
  triggers_ = triggers;
  hidden_ = -1;
  replaced();
}

Completion::Typed Completion::new_text(const Change &c, Selection before) {
  if (!before.empty() && as_int(c.start) >= before.min() && as_int(c.end()) <= before.max()) {
    // All that stands in place of a selection was typed, as long as the caret ends up behind its last unit.
    int32_t end = before.max() + static_cast<int32_t>(c.delta());
    return {std::max(before.min(), end - 1), end, end - before.min() == 1};
  }
  // With a caret, Safari sends a composed or corrected word whole, so only what is new in it counts.
  size_t shorter = std::min(c.removed.size(), c.inserted.size());
  size_t head = 0;
  while (head < shorter && c.removed[head] == c.inserted[head]) head++;
  size_t tail = 0;
  while (tail < shorter - head &&
         c.removed[c.removed.size() - 1 - tail] == c.inserted[c.inserted.size() - 1 - tail]) {
    tail++;
  }
  int32_t start = as_int(c.start + head);
  int32_t end = as_int(c.new_end() - tail);
  return {start, end, end - start == 1};
}

void Completion::edited(const Change &c, int32_t origin, Selection before) {
  if (config_.enabled == 0) return;
  bool typed = origin == CP_ORIGIN_INPUT;
  auto delta = static_cast<int32_t>(c.delta());
  bool holds = inserted_.start < inserted_.end;
  if (holds && static_cast<int32_t>(c.end()) <= inserted_.start) {
    // The line moved back for the letter just typed.
    inserted_.start += delta;
    inserted_.end += delta;
  } else {
    Typed added = new_text(c, before);
    if (typed && added.start < added.end) {
      inserted_ = added;
    } else if (holds && static_cast<int32_t>(c.start) < inserted_.end) {
      inserted_ = {};
    }
  }
  // Text typed over a selected word is a new word.
  auto follow_start = [&](int32_t start) {
    return typed && typed_over(start, c, before, editor_.doc, signs_) ? -1 : start_after(start, c, typed);
  };
  if (hidden_ >= 0) hidden_ = follow_start(hidden_);
  if (!live_) return;
  int32_t start = follow_start(word_.start);
  if (start < 0) return close();
  word_.caret += start - word_.start;
  word_.start = start;
}

void Completion::replaced() {
  inserted_ = {};
  close();
}

const cp_completion_state &Completion::sync(const cp_snapshot *snapshot, int32_t flags) {
  update(snapshot, flags);
  return publish();
}

const cp_completion_state &Completion::show(const cp_snapshot *snapshot, int32_t flags) {
  update(snapshot, flags & ~CP_COMPLETION_TYPED);
  Selection s = editor_.selection();
  if (!open_ && config_.enabled != 0 && s.empty() && (flags & CP_COMPLETION_SUSPENDED) == 0) {
    if (!live_ && hidden_ < 0) signs_ = editor_signs();
    if (std::optional<Word> word = word_at(s.head)) {
      hidden_ = -1;
      begin(kByHand, *word);
      arrive(snapshot);
    }
  }
  return publish();
}

void Completion::hide() {
  if (!live_) return;
  hidden_ = word_.start;
  hidden_had_letters_ = !word_.text.empty();
  close();
}

void Completion::select(int32_t index) {
  if (index >= -1 && index < count()) pick(index);
}

int32_t Completion::key(int32_t key, int32_t flags) {
  if (!open_ || language_ != editor_.language()) return CP_COMPLETION_PASS;
  if (key == CP_KEY_ESCAPE) {
    hide();
    return CP_COMPLETION_HANDLED;
  }
  if (rows_.empty()) {
    // The row that says nothing was found goes with the next key.
    if (!loading()) close();
    return CP_COMPLETION_PASS;
  }
  // The clock is the wall's, so it can go back.
  int64_t since = editor_.now() - changed_at_;
  int32_t accepts = since >= 0 && since < kKeyGuardMillis ? CP_COMPLETION_PASS : CP_COMPLETION_ACCEPT;
  if (key == CP_KEY_TAB) {
    // Without a highlight Tab takes the first row. In a snippet one that adds nothing leaves it to the next stop.
    if (!editor_.snippets.active() || !is_typed_word(row(std::max(selected_, 0)))) return accepts;
    close();
    return CP_COMPLETION_PASS;
  }
  if (strip_) return CP_COMPLETION_PASS;
  int32_t last = count() - 1;
  switch (key) {
    case CP_KEY_UP:
      pick(selected_ <= 0 ? last : selected_ - 1);
      return CP_COMPLETION_HANDLED;
    case CP_KEY_DOWN:
      pick(selected_ >= last ? 0 : selected_ + 1);
      return CP_COMPLETION_HANDLED;
    case CP_KEY_PAGE_UP:
      pick(std::max(selected_ - kPageRows, 0));
      return CP_COMPLETION_HANDLED;
    case CP_KEY_PAGE_DOWN:
      pick(std::min(selected_ + kPageRows, last));
      return CP_COMPLETION_HANDLED;
    case CP_KEY_ENTER:
      if ((flags & CP_COMPLETION_ON_SCREEN) != 0 || selected_ < 0) return CP_COMPLETION_PASS;
      // The word is typed in full, so only the extra edits of a row the user went to are left to add.
      if (typed_in_full(row(selected_)) && (!picked_ || row(selected_).extra_count == 0)) {
        close();
        return CP_COMPLETION_PASS;
      }
      return accepts;
    default:
      return CP_COMPLETION_PASS;
  }
}

bool Completion::accept(int32_t id) {
  const Item *item = open_ ? find(id) : nullptr;
  if (item == nullptr) return false;
  std::optional<Word> word = own_word();
  if (!word) {
    close();
    return false;
  }
  const Document &doc = editor_.doc;
  Range main = replaced(*item, *word);
  // Apart and in order, with the item's own text last among those at one offset.
  std::vector<TextEdit> edits;
  if (knows_answer()) {
    for (uint32_t i = 0; i < item->extra_count; i++) {
      const Extra &extra = answer_->extras[item->first_extra + i];
      if (extra.start < 0 || extra.end < extra.start) continue;
      Range then{std::min(extra.start, answered_.length), std::min(extra.end, answered_.length)};
      // An import at the very start of the word goes above it, whatever was typed there since.
      bool above = then.end == then.start && then.start == answered_.word.start;
      std::optional<Range> now = above ? Range{word->start, word->start} : moved(then);
      if (!now || (now->start < main.end && main.start < now->end)) continue;
      edits.push_back({static_cast<uint32_t>(now->start), static_cast<uint32_t>(now->end),
                       normalize_newlines(extra.text)});
    }
  }
  std::optional<snippet::Read> read;
  if (item->snippet) {
    std::u16string own = indent_at(doc, main.start);
    bool deeper = item->insert.find(u'\t') != std::u16string::npos;
    read = snippet::read(item->insert, own, deeper ? editor_.one_level(doc.line_at(static_cast<uint32_t>(main.start)), own) : u"");
  }
  edits.push_back({static_cast<uint32_t>(main.start), static_cast<uint32_t>(main.end),
                   read ? read->text : indented(insert_of(*item, *word), doc, main.start), true});
  std::stable_sort(edits.begin(), edits.end(), [](const TextEdit &a, const TextEdit &b) {
    return std::tie(a.start, a.end) < std::tie(b.start, b.end);
  });
  uint32_t end = 0;
  std::erase_if(edits, [&](const TextEdit &edit) {
    if (edit.start < end) return true;
    end = edit.end;
    return false;
  });
  // An undo step that changes nothing would swallow one undo.
  bool changes = std::any_of(edits.begin(), edits.end(),
                             [&](const TextEdit &edit) { return doc.text(edit.start, edit.end) != edit.text; });
  // The item goes away here, and the host may call back during the edits.
  close();
  if (changes) {
    editor_.apply(std::move(edits), read ? &*read : nullptr);
  } else if (read) {
    editor_.start_snippet(main.start, *read);
  } else {
    editor_.set_selection(main.end, main.end);
  }
  inserted_ = {};
  return true;
}

bool Completion::wants(int32_t id) const { return id != 0 && id == request_ && language_ == editor_.language(); }

bool Completion::request(int32_t id, int32_t out[7], const cp_language **language) {
  std::optional<Word> word = wants(id) ? own_word() : std::nullopt;
  if (!word) return false;
  asked_ = asked_now(*word);
  cp_point caret = editor_.doc.position(static_cast<uint32_t>(word->caret));
  int32_t values[7] = {word->start, word->end(), caret.line, caret.column, static_cast<int32_t>(inside_),
                       reason_, asked_.revision};
  std::copy(std::begin(values), std::end(values), out);
  if (language != nullptr) *language = language_at_;
  return true;
}

bool Completion::answer(int32_t id, std::unique_ptr<Answer> answer, bool incomplete) {
  if (!wants(id)) return false;
  arrange(answer->items);
  request_ = 0;
  answered_ = asked_;
  incomplete_ = incomplete;
  nothing_sent_ = answer->items.empty();
  // The old rows are read while they join, so what their texts point into lives on until the end.
  std::unique_ptr<Answer> old = std::exchange(answer_, std::move(answer));
  join(std::move(answer_->items));
  if (outdated()) ask(kTyping);
  settle(true, true);
  if (open_ && !rows_.empty()) changed_at_ = editor_.now();
  return true;
}

std::u16string_view Completion::editor_signs() const {
  const cp_language *language = editor_.language();
  return language != nullptr ? std::u16string_view(words_of(*language).signs) : std::u16string_view();
}

std::optional<Completion::Word> Completion::word_at(int32_t caret) const {
  int32_t from = std::max(caret - kMaxSide - 1, 0);
  std::u16string near = editor_.doc.text(static_cast<uint32_t>(from), static_cast<uint32_t>(caret + kMaxSide + 1));
  auto at = static_cast<size_t>(caret - from);
  size_t start = at;
  size_t end = at;
  // What stands behind the current stop of a snippet is no part of the word that is typed in it.
  std::optional<int32_t> stop = editor_.snippets.end_at(caret);
  size_t limit = stop ? std::min(near.size(), static_cast<size_t>(*stop - from)) : near.size();
  while (start > 0 && in_word(near[start - 1], signs_)) start--;
  while (end < limit && in_word(near[end], signs_)) end++;
  if (as_int(at - start) > kMaxSide || as_int(end - at) > kMaxSide) return std::nullopt;
  return Word{from + as_int(start), caret, near.substr(start, end - start)};
}

std::optional<Completion::Word> Completion::own_word() const {
  Selection s = editor_.selection();
  if (!live_ || !s.empty() || language_ != editor_.language()) return std::nullopt;
  std::optional<Word> word = word_at(s.head);
  if (word && word->start != word_.start) return std::nullopt;
  return word;
}

bool Completion::long_enough(const Word &word) const {
  std::u16string_view typed = word.typed();
  if (as_int(typed.size()) < config_.min_length) return false;
  auto first = std::find_if(typed.begin(), typed.end(), unicode::is_name_unit);
  return first != typed.end() && (*first < u'0' || *first > u'9');
}

bool Completion::is_trigger(char16_t unit, bool alone) const {
  if (unit == u'\n' || (unicode::is_white_space(unit) && !alone)) return false;
  return triggers_.find(unit) != std::u16string::npos;
}

void Completion::update(const cp_snapshot *snapshot, int32_t flags) {
  flags_ = flags;
  Typed inserted = std::exchange(inserted_, Typed{});
  bool by_keyboard = (flags & CP_COMPLETION_TYPED) != 0 && inserted.start < inserted.end;
  if (live_ && language_ != editor_.language()) close();
  if (config_.enabled != 0 && editor_.engine() != nullptr) {
    engine_read_words(*editor_.engine(), config_.built_in != 0);
  }
  if (!live_ && hidden_ < 0 && !by_keyboard) return;
  Selection s = editor_.selection();
  std::u16string_view signs = editor_signs();
  // A word that is live or hidden keeps the signs it was read with.
  if (!live_ && hidden_ < 0) signs_ = signs;
  std::optional<Word> word = word_at(s.head);
  if (hidden_ >= 0) {
    bool letters = word && !word->text.empty();
    if (!word || word->start != hidden_ || (hidden_had_letters_ && !letters)) hidden_ = -1;
    hidden_had_letters_ = letters;
  }
  if (!word || !s.empty() || (flags & CP_COMPLETION_SUSPENDED) != 0) return close();
  if (live_ && (word->start != word_.start || !(any_length_ || long_enough(*word)))) close();
  if (!live_ && hidden_ < 0 && signs_ != signs) {
    signs_ = signs;
    word = word_at(s.head);
    if (!word) return;
  }
  bool typed = by_keyboard && inserted.end == s.head;
  // A bracket may have come with its closer, so the caret can sit inside what was inserted.
  bool triggered = by_keyboard && config_.provider != 0 && inserted.start < s.head && s.head <= inserted.end &&
                   is_trigger(editor_.doc.unit_at(static_cast<uint32_t>(s.head) - 1), inserted.alone);
  if (live_) {
    follow(*word, typed, triggered, snapshot);
  } else if (hidden_ < 0 && triggered) {
    begin(kCharacter, *word);
  } else if (hidden_ < 0 && typed && long_enough(*word)) {
    begin(kTyping, *word);
  }
  arrive(snapshot);
}

void Completion::begin(int32_t reason, const Word &word) {
  close();
  live_ = true;
  word_ = word;
  language_ = editor_.language();
  any_length_ = reason != kTyping;
  by_hand_ = reason == kByHand;
  provider_only_ = config_.built_in == 0 || reason == kCharacter;
  opens_ = true;
  if (config_.provider != 0) ask(reason);
}

void Completion::arrive(const cp_snapshot *snapshot) {
  if (!live_ || placed_) return;
  bool was_open = open_;
  if (read_place(snapshot)) {
    if (asks_) ask(reason_);
    join({});
    if (was_open && !rows_.empty()) changed_at_ = editor_.now();
  }
  // One opened by hand while it waited stays open, whatever it found.
  if (!was_open) settle(opens_, true);
}

bool Completion::read_place(const cp_snapshot *snapshot) {
  if (language_ != nullptr) {
    if (snapshot == nullptr) return false;
    std::optional<Place> place = place_in(*snapshot);
    if (!place) return false;
    std::u16string_view signs = words_of(*place->language()).signs;
    if (signs != signs_) {
      // The language here has other signs than the editor's, so the word may start elsewhere.
      signs_ = signs;
      std::optional<Word> word = word_at(word_.caret);
      if (!word || !(any_length_ || long_enough(*word))) {
        close();
        return false;
      }
      word_ = std::move(*word);
      place = place_in(*snapshot);
      if (!place) return false;
    }
    language_at_ = place->language();
    inside_ = place->inside();
    if (!provider_only_) read_own(&*place);
  } else if (!provider_only_) {
    read_own(nullptr);
  }
  placed_ = true;
  return true;
}

std::optional<Place> Completion::place_in(const cp_snapshot &snapshot) const {
  if (!engine_has(*editor_.engine(), editor_.doc, snapshot, word_.start)) return std::nullopt;
  return Place(snapshot, word_.start, word_.text.empty());
}

void Completion::read_own(const Place *place) {
  if (inside_ != Inside::kCode) return;
  if (language_at_ != nullptr) add_words(place);
  std::sort(own_.begin(), own_.end(), comes_first);
  add_names();
}

bool Completion::renew(const cp_snapshot *snapshot, bool narrow) {
  if (!placed_ || config_.built_in == 0 || inside_ != Inside::kCode) return false;
  // The items at hand are read while the new ones take their place, so what they point into lives on until the end.
  std::shared_ptr<const void> old = labels_;
  if (provider_only_) {
    if (!long_enough(word_)) return false;
    provider_only_ = false;
    std::optional<Place> place = snapshot != nullptr && language_ != nullptr ? place_in(*snapshot) : std::nullopt;
    read_own(place ? &*place : nullptr);
  } else {
    if (completion::narrows(named_, word_.typed())) {
      if (all_named_) return false;
      // What was left out is further away than the names at hand, so it only counts when few of these are left or when
      // it is the typed word itself.
      auto starts = [&](const Row &row) {
        return items_[static_cast<size_t>(row.item)].source == Source::kName &&
               completion::match_start(word_.typed(), items_[static_cast<size_t>(row.item)].filter) <= Rank::kPrefix;
      };
      bool few = !narrow || std::count_if(rows_.begin(), rows_.end(), starts) < kFewNames;
      if (!few && !lacks_typed_name()) return false;
    }
    add_names();
  }
  replace_own();
  filter(false);
  return true;
}

void Completion::replace_own() {
  // The provider's items come first and stay as they are, since a long answer would cost every letter its length.
  auto first = std::find_if(items_.begin(), items_.end(),
                            [](const Item &item) { return item.source != Source::kProvider; });
  std::vector<Item> before(first, items_.end());
  items_.erase(first, items_.end());
  std::unordered_map<std::u16string_view, int32_t> ids;
  for (const Item &item : before) ids.emplace(item.label, item.id);
  for (const Item &item : dropped_) ids.emplace(item.label, item.id);
  // Between two sources a label shows once, the one that comes first.
  std::unordered_set<std::u16string_view> labels;
  for (const Item &item : own_) labels.insert(item.label);
  for (const Item &item : items_) labels.erase(item.label);
  for (const Item &item : own_) {
    if (labels.erase(item.label) == 0) continue;
    auto known = ids.find(item.label);
    items_.push_back(item);
    items_.back().id = known != ids.end() ? known->second : take_id();
    if (known != ids.end()) ids.erase(known);
  }
  // A finger can be on a row that this letter takes away.
  for (const Item &item : before) {
    if (item.source != Source::kName || !ids.contains(item.label)) continue;
    bool known = std::any_of(dropped_.begin(), dropped_.end(), [&](const Item &old) { return old.id == item.id; });
    if (known) continue;
    Item &kept = dropped_.emplace_back(item);
    kept.label = dropped_labels_.emplace_back(item.label);
    kept.insert = kept.filter = kept.sort = kept.label.substr(static_cast<size_t>(item.lead));
  }
}

bool Completion::behind_private_sign() const {
  return language_at_ != nullptr && words_of(*language_at_).private_names && word_.start > 0 &&
         editor_.doc.unit_at(static_cast<uint32_t>(word_.start) - 1) == u'#';
}

bool Completion::lacks_typed_name() const {
  std::u16string_view typed = word_.typed();
  auto shows = [&](const Row &row) { return items_[static_cast<size_t>(row.item)].filter == typed; };
  if (std::any_of(rows_.begin(), rows_.end(), shows)) return false;
  // Without a table, only reading the text again can tell.
  if (language_at_ == nullptr) return true;
  std::u16string name(typed);
  return engine_has_name(*editor_.engine(), behind_private_sign() ? u"#" + name : name);
}

void Completion::add_names() {
  std::vector<Item> words = std::exchange(own_, {});
  std::erase_if(words, [](const Item &item) { return item.source == Source::kName; });
  // println! says more than the name println, which the file has from using it.
  std::unordered_set<std::u16string_view> covered;
  for (const Item &word : words) {
    if (word.behind > 0) covered.insert(word.filter.substr(0, word.filter.size() - static_cast<size_t>(word.behind)));
  }
  // The copies of the typed word in the linked stops of a snippet are no names of the file.
  std::vector<OffsetRange> ranges = editor_.snippets.copies();
  ranges.insert(ranges.begin(), OffsetRange{word_.start, word_.end()});
  bool behind_sign = behind_private_sign();
  // Words that begin with a sign, such as #include, are only there when it stands before the typed word, and come first.
  bool words_first = !words.empty() && !in_word(words.front().label.front(), signs_);
  if (words_first) own_ = words;
  Names::Matches found =
      language_at_ != nullptr
          ? engine_names(*editor_.engine(), editor_.doc, std::move(ranges), word_.typed(), behind_sign)
          : words_near(editor_.doc, std::move(ranges), word_.typed());
  labels_ = std::move(found.labels);
  named_ = word_.typed();
  all_named_ = found.whole;
  for (const Names::Found &name : found.names) {
    std::u16string_view text = name.label.substr(behind_sign ? 1 : 0);
    // Another language of the text can have a sign that ends the word here, such as the hyphen of a tag.
    bool fits = std::all_of(text.begin(), text.end(), [&](char16_t u) { return in_word(u, signs_); });
    if (!fits || covered.contains(text)) continue;
    Item &item = add(Source::kName, name.label, name.near, words_first ? 5 : 1, name.letters);
    item.lead = behind_sign ? 1 : 0;
    item.insert = item.filter = item.sort = text;
  }
  if (!words_first) own_.insert(own_.end(), words.begin(), words.end());
}

void Completion::add_words(const Place *place) {
  const cp_language &language = *language_at_;
  const Words &words = words_of(language);
  std::u16string before = editor_.doc.text(static_cast<uint32_t>(std::max(word_.start - words.reach, 0)),
                                           static_cast<uint32_t>(word_.start));
  // The grammars take nearly anything behind a member access, so the language lists what makes sense there.
  const Words::After *access = words.access(before);
  std::vector<std::pair<const Words::Word *, int32_t>> found;
  bool sign = false;
  for (const Words::Word &word : words.words) {
    std::optional<int32_t> lead = words.lead(word, before);
    if (!lead) continue;
    if (access != nullptr && !access->takes(word)) continue;
    sign = sign || word.front > 0;
    found.emplace_back(&word, *lead);
  }
  // Behind a sign that starts words of its own, such as @ or #, no other word makes sense.
  if (sign) std::erase_if(found, [](const auto &fit) { return fit.first->front == 0; });
  // What the grammar accepts where the word starts, by how much of it stands there already.
  std::unordered_map<int32_t, std::vector<bool>> accepted;
  for (const auto &[word, lead] : found) {
    uint8_t order = 3;
    if (word->symbol != 0) {
      auto [at, added] = accepted.try_emplace(lead);
      if (added) {
        if (place != nullptr) at->second = accepted_symbols(language.ts, place->state(lead));
        for (auto [twin, symbol] : words.twins) {
          if (!at->second.empty() && at->second[twin]) at->second[symbol] = true;
        }
      }
      order = at->second.empty() || at->second[word->symbol] ? 2 : 4;
    }
    Item &item = add(Source::kWord, word->text, INT32_MAX, order, word->letters);
    item.kind = word->symbol != 0 ? CP_COMPLETION_KEYWORD : CP_COMPLETION_TEXT;
    item.lead = lead;
    item.behind = word->behind;
    item.insert = item.filter = item.label.substr(static_cast<size_t>(lead));
    item.sort = item.label.substr(static_cast<size_t>(word->front));
  }
}

Item &Completion::add(Source source, std::u16string_view label, int32_t near, uint8_t order, uint64_t letters) {
  Item &item = own_.emplace_back();
  item.source = source;
  item.kind = CP_COMPLETION_TEXT;
  item.order = order;
  item.near = near;
  item.label = item.insert = item.filter = item.sort = label;
  item.letters = letters;
  return item;
}

void Completion::follow(const Word &word, bool typed, bool triggered, const cp_snapshot *snapshot) {
  bool same_letters = word.typed() == word_.typed();
  if (same_letters && word.text == word_.text) return;
  if (!same_letters) opens_ = typed || triggered;
  bool narrow = completion::narrows(word_.typed(), word.typed());
  word_ = word;
  if (renew(snapshot, narrow) || filter(narrow) || !same_letters) rows_changed_ = true;
  if (triggered) {
    any_length_ = true;
    ask(kCharacter);
  } else if (request_ == 0 && (open_ || typed) && outdated()) {
    ask(kTyping);
  }
  if (open_) highlight_first();
  settle(typed || triggered, false);
}

void Completion::ask(int32_t reason) {
  reason_ = reason;
  asks_ = !placed_;
  if (asks_) return;
  request_ = ++last_request_;
  asked_ = asked_now(word_);
}

bool Completion::outdated() const {
  if (!answer_) return false;
  std::u16string_view asked = answered_.word.typed();
  if (incomplete_) return word_.typed() != asked;
  // No items for an empty word say nothing about the word typed there next.
  if (nothing_sent_ && asked.empty()) return long_enough(word_);
  return !word_.typed().starts_with(asked);
}

bool Completion::filter(bool narrow) {
  std::u16string_view typed = word_.typed();
  uint64_t letters = completion::letters_of(typed);
  std::vector<Row> found;
  auto look = [&](int32_t index) {
    const Item &item = items_[static_cast<size_t>(index)];
    if ((letters & ~item.letters) != 0) return;
    Rank rank = completion::match(typed, item.filter);
    if (rank != Rank::kNone) found.push_back({rank, index});
  };
  if (narrow) {
    for (const Row &row : rows_) look(row.item);
  } else {
    for (int32_t i = 0; i < as_int(items_.size()); i++) look(i);
  }
  std::sort(found.begin(), found.end());
  bool changed = found != rows_;
  rows_ = std::move(found);
  return changed;
}

int32_t Completion::take_id() {
  int32_t id = next_id_;
  next_id_ = (next_id_ + 1) & INT32_MAX;
  return id;
}

void Completion::join(std::vector<Item> sent) {
  std::vector<Item> before = std::exchange(items_, std::move(sent));
  if (!own_.empty()) {
    // Between two sources a label shows once, and the provider knows more about it.
    std::unordered_set<std::u16string_view> labels;
    for (const Item &item : items_) labels.insert(item.label);
    auto sent_count = static_cast<ptrdiff_t>(items_.size());
    std::copy_if(own_.begin(), own_.end(), std::back_inserter(items_),
                 [&](const Item &item) { return labels.insert(item.label).second; });
    std::inplace_merge(items_.begin(), items_.begin() + sent_count, items_.end(), comes_first);
  }
  // An item that comes again keeps its id, so a tap that began on its row takes it as it is now.
  std::unordered_map<RowKey, int32_t, RowKeyHash> ids;
  for (const Item &item : before) ids.emplace(key_of(item), item.id);
  for (Item &item : items_) {
    auto known = ids.find(key_of(item));
    item.id = known != ids.end() ? known->second : -1;
    if (known != ids.end()) ids.erase(known);
  }
  // So does a label that goes from one source to the other.
  std::unordered_map<std::u16string_view, const Item *> left;
  for (const Item &item : before) {
    if (!own_.empty() && ids.contains(key_of(item))) left.emplace(item.label, &item);
  }
  for (Item &item : items_) {
    if (item.id >= 0) continue;
    auto other = left.find(item.label);
    if (other != left.end() && (other->second->source == Source::kProvider) != (item.source == Source::kProvider)) {
      item.id = other->second->id;
      left.erase(other);
    } else {
      item.id = take_id();
    }
  }
  std::vector<Row> shown;
  if (open_) shown = rows_;
  auto shown_item = [&](const Row &row) -> const Item & { return before[static_cast<size_t>(row.item)]; };
  auto item_of = [&](const Row &row) -> const Item & { return items_[static_cast<size_t>(row.item)]; };
  int32_t highlighted = selected_ >= 0 ? shown_item(shown[static_cast<size_t>(selected_)]).id : -1;
  filter(false);
  if (!open_) return;
  std::unordered_map<int32_t, size_t> places;
  for (const Row &row : shown) places.emplace(shown_item(row).id, places.size());
  std::vector<const Row *> kept(shown.size(), nullptr);
  std::vector<Row> below;
  for (const Row &row : rows_) {
    auto place = places.find(item_of(row).id);
    if (place == places.end()) {
      below.push_back(row);
    } else {
      kept[place->second] = &row;
    }
  }
  std::vector<Row> rows;
  for (const Row *row : kept) {
    if (row != nullptr) rows.push_back(*row);
  }
  rows.insert(rows.end(), below.begin(), below.end());
  rows_ = std::move(rows);
  bool same = std::equal(shown.begin(), shown.end(), rows_.begin(), rows_.end(), [&](const Row &a, const Row &b) {
    const Item &old_item = shown_item(a);
    const Item &item = item_of(b);
    return old_item.id == item.id && old_item.kind == item.kind && old_item.index == item.index;
  });
  if (!same) rows_changed_ = true;
  if (!shown.empty() && selected_ < 0) return;
  auto found = std::find_if(rows_.begin(), rows_.end(), [&](const Row &row) { return item_of(row).id == highlighted; });
  if (found == rows_.end()) return highlight_first();
  selected_ = as_int(static_cast<size_t>(found - rows_.begin()));
}

void Completion::settle(bool may_open, bool empty_too) {
  bool shows = rows_.size() > 1 || (rows_.size() == 1 && !is_typed_word(row(0)));
  if (rows_.empty()) shows = by_hand_ && (empty_too || loading());
  if (!shows) {
    open_ = false;
    by_hand_ = false;
    selected_ = -1;
    return;
  }
  if (open_ || !may_open) return;
  open_ = true;
  strip_ = (flags_ & CP_COMPLETION_STRIP) != 0;
  highlight_first();
  changed_at_ = editor_.now();
}

void Completion::close() {
  live_ = false;
  open_ = false;
  by_hand_ = false;
  selected_ = -1;
  placed_ = false;
  asks_ = false;
  language_at_ = nullptr;
  inside_ = Inside::kCode;
  request_ = 0;
  // Assigned, not cleared, so a long list gives its memory back.
  rows_ = std::vector<Row>();
  items_ = std::vector<Item>();
  own_ = std::vector<Item>();
  dropped_ = std::vector<Item>();
  dropped_labels_.clear();
  labels_.reset();
  answer_.reset();
}

void Completion::pick(int32_t index) {
  selected_ = index;
  picked_ = index >= 0;
}

void Completion::highlight_first() {
  selected_ = rows_.empty() || strip_ || (flags_ & CP_COMPLETION_ON_SCREEN) != 0 ? -1 : 0;
  picked_ = false;
}

std::u16string_view Completion::insert_of(const Item &item, const Word &word) const {
  std::u16string_view text = item.insert;
  if (item.behind == 0) return text;
  auto end = static_cast<uint32_t>(word.end());
  auto behind = static_cast<uint32_t>(item.behind);
  if (editor_.doc.text(end, end + behind) == text.substr(text.size() - behind)) text.remove_suffix(behind);
  return text;
}

bool Completion::typed_in_full(const Item &item) const {
  Range now = replaced(item, word_);
  std::u16string there = editor_.doc.text(static_cast<uint32_t>(now.start), static_cast<uint32_t>(now.end));
  if (!item.snippet) return insert_of(item, word_) == there;
  snippet::Read read = snippet::read(item.insert, u"", u"\t");
  return read.plain() && read.text == there;
}

bool Completion::is_typed_word(const Item &item) const { return item.extra_count == 0 && typed_in_full(item); }

std::vector<int32_t> Completion::matched(int32_t index) const {
  const Item &item = row(index);
  std::vector<int32_t> at = completion::matched(word_.typed(), item.label.substr(static_cast<size_t>(item.lead)));
  for (int32_t &i : at) i += item.lead;
  return at;
}

const Item *Completion::find(int32_t id) const {
  if (id == -1) return rows_.empty() ? nullptr : &row(std::max(selected_, 0));
  for (const std::vector<Item> *items : {&items_, &dropped_}) {
    auto it = std::find_if(items->begin(), items->end(), [&](const Item &item) { return item.id == id; });
    if (it != items->end()) return &*it;
  }
  return nullptr;
}

Completion::Asked Completion::asked_now(const Word &word) const {
  return Asked{word, editor_.doc.revision(), static_cast<int32_t>(editor_.doc.length())};
}

std::optional<Completion::Range> Completion::moved(Range range) const {
  return editor_.decorations.moved(range, answered_.revision);
}

bool Completion::knows_answer() const {
  return answered_.revision == editor_.doc.revision() || editor_.decorations.knows(answered_.revision);
}

Completion::Range Completion::replaced(const Item &item, const Word &word) const {
  return knows_answer() ? target(item, word) : Range{word.start, word.end()};
}

Completion::Range Completion::target(const Item &item, const Word &word) const {
  Range whole{word.start, word.end()};
  const Word &then = answered_.word;
  if (item.start < 0 || item.start > then.caret || item.end < then.caret) return whole;
  int32_t end = std::min(item.end, answered_.length);
  // The parts of the word that the range leaves alone have to be there still.
  std::u16string_view text = then.text;
  auto before = static_cast<size_t>(std::max(item.start - then.start, 0));
  auto after = static_cast<size_t>(std::max(then.end() - end, 0));
  if (before + after > word.text.size() || !word.text.starts_with(text.substr(0, before)) ||
      !word.text.ends_with(text.substr(text.size() - after))) {
    return whole;
  }
  Range out{word.start + as_int(before), word.end() - as_int(after)};
  if (item.start < then.start) {
    std::optional<Range> left = moved({item.start, then.start});
    if (!left || left->end != word.start) return whole;
    out.start = left->start;
  }
  if (end > then.end()) {
    std::optional<Range> right = moved({then.end(), end});
    if (!right || right->start != word.end()) return whole;
    out.end = right->end;
  }
  return out;
}

const cp_completion_state &Completion::publish() {
  cp_completion_state next{};
  next.open = open_;
  next.by_hand = by_hand_;
  next.loading = loading();
  next.strip = open_ && strip_;
  next.count = count();
  next.selected = selected_;
  if (open_) {
    next.start = word_.start;
    next.end = word_.end();
  }
  next.version = state_.version;
  next.request = request_;
  next.request_delay = request_ != 0 && reason_ == kTyping ? kTypingDelayMillis : 0;
  // The request comes after the version, and is nothing to draw.
  bool moved = std::memcmp(&next, &state_, offsetof(cp_completion_state, version)) != 0;
  if (moved || (count() > 0 && rows_changed_)) next.version++;
  rows_changed_ = false;
  state_ = next;
  return state_;
}

}  // namespace codepad
