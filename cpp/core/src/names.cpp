#include "names.hpp"

#include <algorithm>
#include <array>
#include <climits>
#include <cstdlib>
#include <iterator>
#include <optional>
#include <tuple>
#include <unordered_set>
#include <utility>

#include "regex.hpp"
#include "tree.hpp"
#include "unicode.hpp"

namespace codepad {
namespace {

constexpr int32_t kMinName = 2;
constexpr int32_t kMaxName = 100;
// Fewer names than this without a use are not worth a new table.
constexpr int32_t kManyUnused = 1000;
// The names of one rank a list has at most. The next letter reads them again when there are more.
constexpr size_t kMost = 100;
// Looking for the typed letters inside a label costs the most, so only this many of the nearest names get it: of those
// whose words start with the letters, and of those that only have them.
constexpr size_t kMostStarts = 500;
// These get what the first ones left of that, and never less than this.
constexpr size_t kFewestLoose = 200;
// How many labels ahead the next one is fetched.
constexpr size_t kAhead = 8;
// In the letters of an outline, a name that begins with #. No letter has this bit.
constexpr uint64_t kPrivate = uint64_t{1} << 63;
// How far from the word names are looked for first, twice as far each time after that.
constexpr int32_t kReach = 4096;
// Names further away than this, some thousand lines, are equally far. Looking at every use would cost each key.
constexpr int32_t kFar = kReach << 5;
// With no language, words are read from this many lines and units on each side of the caret.
constexpr int32_t kTextLines = 1000;
constexpr int32_t kTextUnits = 32768;

int32_t as_int(size_t n) { return static_cast<int32_t>(n); }

class TreeCursor {
 public:
  explicit TreeCursor(TSNode node) : cursor_(ts_tree_cursor_new(node)) {}
  ~TreeCursor() { ts_tree_cursor_delete(&cursor_); }
  TreeCursor(const TreeCursor &) = delete;
  TreeCursor &operator=(const TreeCursor &) = delete;
  TSTreeCursor *get() { return &cursor_; }

 private:
  TSTreeCursor cursor_;
};

// The first four units of text in one case, and the bits they take.
std::pair<uint64_t, uint64_t> head_of(std::u16string_view text) {
  uint64_t head = 0;
  uint64_t bits = 0;
  for (size_t i = 0; i < std::min<size_t>(text.size(), 4); i++) {
    head |= uint64_t{unicode::fold(text[i])} << (16 * i);
    bits |= uint64_t{0xFFFF} << (16 * i);
  }
  return {head, bits};
}

// A private name without its sign.
std::u16string_view bare(std::u16string_view label) {
  if (label.starts_with(u'#')) label.remove_prefix(1);
  return label;
}

// The capitals behind the first unit of text.
std::u16string capitals_of(std::u16string_view text) {
  std::u16string out;
  for (char16_t unit : text.substr(std::min<size_t>(text.size(), 1))) {
    if (unicode::is_uppercase(unit)) out += unit;
  }
  return out;
}

// The rest of what makes a name is that every unit can be part of a word.
bool has_name_size(std::u16string_view label) {
  int32_t size = as_int(label.size());
  return size >= kMinName && size <= kMaxName && !(label[0] >= u'0' && label[0] <= u'9');
}

// How many names there are of each rank.
using Counts = std::array<size_t, static_cast<size_t>(completion::Rank::kNone)>;

// Puts the nearest first and leaves out what is over kMost in a rank. False when it left some out.
bool keep_nearest(std::vector<Names::Found> &names, Counts &counts) {
  std::sort(names.begin(), names.end(), [](const Names::Found &a, const Names::Found &b) {
    return std::tie(a.near, a.label) < std::tie(b.near, b.label);
  });
  return std::erase_if(names, [&](const Names::Found &found) {
           return ++counts[static_cast<size_t>(found.rank)] > kMost;
         }) == 0;
}

}  // namespace

struct Names::Typed {
  std::u16string_view text;
  // Only names that begin with #, or only the others.
  uint64_t sign;
  uint64_t letters = completion::letters_of(text);
  uint64_t first = completion::letters_of(text.substr(0, 1));
  // The letters meant as the starts of words: the capitals when some are typed, else all.
  uint64_t starts = first | completion::letters_of(capitals_of(text).empty() ? text : capitals_of(text));
  std::pair<uint64_t, uint64_t> head = head_of(text);

  bool may_match(const Outline &outline) const {
    return (letters & ~outline.letters) == 0 && (first & ~outline.starts) == 0 && (outline.letters & kPrivate) == sign;
  }
  // The rank of a label that starts with the word.
  completion::Rank start_of(std::u16string_view label, const Outline &outline) const {
    bool same = (outline.head & head.second) == head.first;
    return same ? completion::match_start(text, bare(label)) : completion::Rank::kNone;
  }
};

Names::Outline Names::outline_of(std::u16string_view label) {
  std::u16string_view word = bare(label);
  uint64_t sign = word.size() < label.size() ? kPrivate : 0;
  return {completion::letters_of(word) | sign, completion::starts_of(word), head_of(word).first};
}

int32_t Names::Table::use(std::u16string_view label) {
  auto known = ids.find(label);
  if (known != ids.end()) {
    Name &name = names[static_cast<size_t>(known->second)];
    if (name.count++ == 0) unused--;
    return known->second;
  }
  int32_t id = as_int(names.size());
  std::u16string_view kept = labels->emplace_back(label);
  names.push_back({kept, 1});
  outlines.push_back(outline_of(kept));
  ids.emplace(kept, id);
  return id;
}

void Names::Table::drop(int32_t name) {
  if (--names[static_cast<size_t>(name)].count == 0) unused++;
}

size_t Names::Table::first_near(int32_t offset) const {
  auto it = std::lower_bound(places.begin(), places.end(), offset - kMaxName,
                             [](const Place &place, int32_t at) { return place.at < at; });
  return static_cast<size_t>(it - places.begin());
}

void Names::reset(uint64_t epoch, int32_t revision) {
  // Freed after the lock is.
  Table old;
  std::lock_guard lock(mutex_);
  std::swap(old, table_);
  epoch_ = epoch;
  revision_ = revision;
  whole_ = false;
}

void Names::edited(int32_t start, int32_t old_end, int32_t new_end, int32_t revision) {
  std::lock_guard lock(mutex_);
  revision_ = revision;
  std::vector<Place> &places = table_.places;
  size_t read = table_.first_near(start);
  size_t write = read;
  for (; read < places.size() && places[read].at < old_end; read++) {
    if (table_.end(places[read]) > start) {
      table_.drop(places[read].name);
    } else {
      places[write++] = places[read];
    }
  }
  int32_t delta = new_end - old_end;
  for (size_t i = read; i < places.size(); i++) places[i].at += delta;
  places.erase(places.begin() + static_cast<ptrdiff_t>(write), places.begin() + static_cast<ptrdiff_t>(read));
}

void Names::put(int32_t from, int32_t to, std::vector<Use> found) {
  auto order = [](const Use &a, const Use &b) { return std::tie(a.at, a.label) < std::tie(b.at, b.label); };
  std::sort(found.begin(), found.end(), order);
  // The tree of a tag and that of the script in it can both have a name.
  auto same = [](const Use &a, const Use &b) { return a.at == b.at && a.label == b.label; };
  found.erase(std::unique(found.begin(), found.end(), same), found.end());
  int32_t low = from;
  int32_t high = to;
  for (const Use &use : found) {
    low = std::min(low, use.at);
    high = std::max(high, use.at + as_int(use.label.size()));
  }
  std::lock_guard lock(mutex_);
  std::vector<Place> &places = table_.places;
  size_t first = table_.first_near(low);
  size_t last = first;
  std::vector<Place> stay;
  for (; last < places.size() && places[last].at <= high; last++) {
    const Place &place = places[last];
    std::u16string_view label = table_.names[static_cast<size_t>(place.name)].label;
    bool gone = place.at <= to && table_.end(place) >= from;
    // A name that only starts or ends in the range is found again.
    if (gone || std::any_of(found.begin(), found.end(),
                            [&](const Use &use) { return use.at == place.at && use.label == label; })) {
      table_.drop(place.name);
    } else {
      stay.push_back(place);
    }
  }
  std::vector<Place> next;
  next.reserve(stay.size() + found.size());
  for (const Use &use : found) next.push_back({use.at, table_.use(use.label)});
  auto middle = static_cast<ptrdiff_t>(next.size());
  next.insert(next.end(), stay.begin(), stay.end());
  std::inplace_merge(next.begin(), next.begin() + middle, next.end(),
                     [](const Place &a, const Place &b) { return a.at < b.at; });
  size_t over = std::min(next.size(), last - first);
  std::copy_n(next.begin(), over, places.begin() + static_cast<ptrdiff_t>(first));
  if (over < next.size()) {
    places.insert(places.begin() + static_cast<ptrdiff_t>(last), next.begin() + static_cast<ptrdiff_t>(over),
                  next.end());
  } else {
    places.erase(places.begin() + static_cast<ptrdiff_t>(first + over), places.begin() + static_cast<ptrdiff_t>(last));
  }
}

void Names::walked(bool whole) {
  if (whole && table_.unused > kManyUnused && table_.unused > as_int(table_.names.size()) / 2) compact();
  std::lock_guard lock(mutex_);
  // Not to the last unit, or the next name would take twice the room again.
  if (whole && table_.places.capacity() > table_.places.size() * 3 / 2) {
    std::vector<Place> places;
    places.reserve(table_.places.size() + table_.places.size() / 16);
    places.assign(table_.places.begin(), table_.places.end());
    table_.places.swap(places);
  }
  whole_ = whole;
}

void Names::compact() {
  Table next;
  std::vector<int32_t> moved(table_.names.size(), -1);
  for (size_t i = 0; i < table_.names.size(); i++) {
    const Name &name = table_.names[i];
    if (name.count == 0) continue;
    moved[i] = next.use(name.label);
    next.names.back().count = name.count;
  }
  next.places = table_.places;
  for (Place &place : next.places) place.name = moved[static_cast<size_t>(place.name)];
  std::lock_guard lock(mutex_);
  std::swap(table_, next);
}

Names::Matches Names::matching(std::u16string_view typed, bool behind_sign, uint64_t epoch,
                               std::vector<OffsetRange> ranges, const Back &back) const {
  Matches out;
  out.whole = false;
  Typed wanted{typed, behind_sign ? kPrivate : 0};
  // A name that may match, with the rank of its start, kNone when the letters are still to be looked for inside.
  struct Seen {
    int32_t name;
    int32_t near;
    completion::Rank rank;
  };
  std::vector<Seen> seen;
  std::lock_guard lock(mutex_);
  if (epoch_ != epoch || !back(revision_, ranges)) return out;
  OffsetRange word = ranges.front();
  out.labels = table_.labels;
  // By name: 0 until it is looked at, 1 when it does not match, else two more than its place in seen.
  std::vector<int32_t> known(table_.names.size());
  Counts found{};
  auto full = [&](completion::Rank rank) { return found[static_cast<size_t>(rank)] >= kMost; };
  // No name that matches was left out.
  bool all = true;
  auto look = [&](int32_t name, int32_t near) {
    int32_t &index = known[static_cast<size_t>(name)];
    if (index == 1) return;
    if (index > 1) {
      Seen &again = seen[static_cast<size_t>(index - 2)];
      again.near = std::min(again.near, near);
      return;
    }
    index = 1;
    const Outline &outline = table_.outlines[static_cast<size_t>(name)];
    if (!wanted.may_match(outline)) return;
    completion::Rank rank = wanted.start_of(table_.names[static_cast<size_t>(name)].label, outline);
    if (rank != completion::Rank::kNone) {
      // Far names are all equally far, so one more behind a full rank would only cost its place in the sort.
      if (near == INT32_MAX && full(rank)) {
        all = false;
        return;
      }
      found[static_cast<size_t>(rank)]++;
    }
    seen.push_back({name, near, rank});
    index = as_int(seen.size()) + 1;
  };
  const std::vector<Place> &places = table_.places;
  // The uses that count for nothing: at the caret, and in the copies of what is typed there.
  std::vector<int32_t> typed_here;
  std::unordered_set<size_t> left_out;
  auto look_at = [&](size_t place) {
    if (!left_out.empty() && left_out.contains(place)) return;
    look(places[place].name, std::abs(places[place].at - word.start));
  };
  size_t left = table_.first_near(word.start);
  size_t right = left;
  for (size_t i = 1; i < ranges.size(); i++) {
    for (size_t at = table_.first_near(ranges[i].start); at < places.size() && places[at].at < ranges[i].end; at++) {
      bool word_too = places[at].at <= word.end && table_.end(places[at]) >= word.start;
      if (word_too || table_.end(places[at]) <= ranges[i].start || !left_out.insert(at).second) continue;
      typed_here.push_back(places[at].name);
    }
  }
  for (; right < places.size() && places[right].at <= word.end; right++) {
    if (table_.end(places[right]) >= word.start) {
      typed_here.push_back(places[right].name);
    } else {
      look_at(right);
    }
  }
  std::sort(typed_here.begin(), typed_here.end());
  // Names that start like the word come first, so none further away is missed once there are enough of them.
  auto enough = [&] { return full(completion::Rank::kPrefix); };
  for (int32_t reach = kReach; reach <= kFar && !enough(); reach *= 2) {
    while (left > 0 && places[left - 1].at >= word.start - reach) look_at(--left);
    while (right < places.size() && places[right].at <= word.start + reach) look_at(right++);
  }
  auto look_far = [&](int32_t id) {
    // Most names go here, before anything else of theirs is read.
    if (known[static_cast<size_t>(id)] != 0 || !wanted.may_match(table_.outlines[static_cast<size_t>(id)])) return;
    const Name &name = table_.names[static_cast<size_t>(id)];
    auto [first, last] = std::equal_range(typed_here.begin(), typed_here.end(), id);
    if (name.count == last - first) return;
    look(id, INT32_MAX);
  };
  // The word typed in full stands above all others, so it is there even when there are enough names.
  auto exact = table_.ids.find(behind_sign ? u"#" + std::u16string(typed) : std::u16string(typed));
  if (exact != table_.ids.end()) look_far(exact->second);
  for (int32_t id = 0; !enough() && id < as_int(known.size()); id++) look_far(id);
  all = all && !enough();
  std::vector<Seen> starts;
  std::vector<Seen> loose;
  auto put = [&](const Seen &name, completion::Rank rank) {
    size_t id = static_cast<size_t>(name.name);
    out.names.push_back({table_.names[id].label, table_.outlines[id].letters, rank, name.near});
  };
  for (const Seen &name : seen) {
    bool words = (wanted.starts & ~table_.outlines[static_cast<size_t>(name.name)].starts) == 0;
    if (name.rank != completion::Rank::kNone) {
      put(name, name.rank);
    } else {
      (words ? starts : loose).push_back(name);
    }
  }
  // The nearest first, on either side of the word. Returns how many it looked at. Each group counts its own matches, or
  // one full of far names would keep the near ones of the other out.
  auto look_inside = [&](std::vector<Seen> &names, size_t most) {
    auto nearer = [](const Seen &a, const Seen &b) { return std::tie(a.near, a.name) < std::tie(b.near, b.name); };
    size_t count = std::min(names.size(), most);
    std::partial_sort(names.begin(), names.begin() + static_cast<ptrdiff_t>(count), names.end(), nearer);
    auto label_of = [&](size_t i) { return table_.names[static_cast<size_t>(names[i].name)].label; };
    size_t at = 0;
    size_t matched = 0;
    for (; at < count && matched < kMost; at++) {
      // The labels lie all over the memory, and waiting for each would take longer than the match.
      if (at + kAhead < count) __builtin_prefetch(label_of(at + kAhead).data());
      completion::Rank rank = completion::match(typed, bare(label_of(at)));
      if (rank == completion::Rank::kNone) continue;
      if (rank == completion::Rank::kWordStarts) matched++;
      put(names[at], rank);
    }
    if (at < names.size()) all = false;
    return at;
  };
  size_t looked = look_inside(starts, kMostStarts);
  look_inside(loose, std::max(kMostStarts - looked, kFewestLoose));
  Counts kept{};
  out.whole = keep_nearest(out.names, kept) && all && whole_;
  return out;
}

Names::Matches words_near(const Document &doc, std::vector<OffsetRange> ranges, std::u16string_view typed) {
  OffsetRange word = ranges.front();
  ranges.erase(ranges.begin());
  std::sort(ranges.begin(), ranges.end(), [](OffsetRange a, OffsetRange b) { return a.start < b.start; });
  int32_t line = doc.line_at(static_cast<uint32_t>(word.start));
  auto first = static_cast<int32_t>(doc.line_start(std::max(line - kTextLines, 0)));
  auto last = static_cast<int32_t>(doc.line_end(std::min(line + kTextLines, doc.line_count() - 1)));
  int32_t from = std::max(first, word.start - kTextUnits);
  int32_t to = std::min(last, word.end + kTextUnits);
  auto text = std::make_shared<const std::u16string>(doc.text(static_cast<uint32_t>(from), static_cast<uint32_t>(to)));
  uint64_t typed_letters = completion::letters_of(typed);
  Names::Matches out;
  std::unordered_map<std::u16string_view, size_t> known;
  int32_t size = to - from;
  for (int32_t start = 0, end = 0; start < size; start = end + 1) {
    end = start;
    while (end < size && unicode::is_name_unit((*text)[static_cast<size_t>(end)])) end++;
    std::u16string_view label(text->data() + start, static_cast<size_t>(end - start));
    if (!has_name_size(label) || from + start == word.start) continue;
    auto copy = std::partition_point(ranges.begin(), ranges.end(), [&](OffsetRange r) { return r.end <= from + start; });
    if (copy != ranges.end() && copy->start < from + end) continue;
    // A long line is cut anywhere, which can be inside a word.
    if ((start == 0 && from > first) || (end == size && to < last)) continue;
    uint64_t letters = completion::letters_of(label);
    if ((typed_letters & ~letters) != 0) continue;
    completion::Rank rank = completion::match(typed, label);
    if (rank == completion::Rank::kNone) continue;
    int32_t near = std::abs(from + start - word.start);
    auto [place, added] = known.try_emplace(label, out.names.size());
    if (added) {
      out.names.push_back({label, letters, rank, near});
    } else {
      out.names[place->second].near = std::min(out.names[place->second].near, near);
    }
  }
  Counts counts{};
  out.whole = keep_nearest(out.names, counts);
  out.labels = std::move(text);
  return out;
}

bool Names::has(std::u16string_view label) const {
  std::lock_guard lock(mutex_);
  auto known = table_.ids.find(label);
  return known != table_.ids.end() && table_.names[static_cast<size_t>(known->second)].count > 0;
}

std::string Names::list() const {
  std::lock_guard lock(mutex_);
  // By label too, since two trees can have a name at one offset.
  std::vector<std::pair<int32_t, std::u16string_view>> first;
  std::vector<bool> seen(table_.names.size());
  for (const Place &place : table_.places) {
    auto name = static_cast<size_t>(place.name);
    if (!seen[name]) first.emplace_back(place.at, table_.names[name].label);
    seen[name] = true;
  }
  std::sort(first.begin(), first.end());
  std::string out;
  for (const auto &[at, label] : first) {
    const Name &name = table_.names[static_cast<size_t>(table_.ids.at(label))];
    if (!out.empty()) out += '\n';
    out += utf16_to_utf8(label) + '\t' + std::to_string(name.count);
  }
  return out;
}

bool is_name(std::u16string_view label, const Words &words) {
  if (words.private_names) label = bare(label);
  return has_name_size(label) &&
         std::all_of(label.begin(), label.end(), [&](char16_t unit) { return words.holds(unit); });
}

void read_names(const TSTree *tree, const Words &words, const Text &text, int32_t shift, int32_t from, int32_t to,
                std::vector<Names::Use> &out) {
  if (std::find(words.names.begin(), words.names.end(), true) == words.names.end()) return;
  // A keyword used as a name can stand in the node as a token of its own.
  auto holds_token = [](TSNode node) {
    TSNode token = ts_node_child(node, 0);
    return ts_node_child_count(node) == 1 && !ts_node_is_named(token) && ts_node_child_count(token) == 0 &&
           ts_node_start_byte(token) == ts_node_start_byte(node) && ts_node_end_byte(token) == ts_node_end_byte(node);
  };
  // A child counts when it ends behind this unit, so one that ends at from does.
  uint32_t first = bytes(std::max(from - shift - 1, 0));
  int32_t last = to - shift;
  TreeCursor cursor(ts_tree_root_node(tree));
  while (true) {
    TSNode node = ts_tree_cursor_current_node(cursor.get());
    int32_t start = units(ts_node_start_byte(node));
    if (start > last) return;
    TSSymbol symbol = ts_node_symbol(node);
    bool named = symbol < words.names.size() && words.names[symbol] &&
                 (ts_node_child_count(node) == 0 || holds_token(node));
    if (!named) {
      if (ts_tree_cursor_goto_first_child_for_byte(cursor.get(), first) >= 0) continue;
      // It finds none when first is in a part of a broken node that shows no child, though one can stand behind it.
      if (ts_node_end_byte(node) > first && ts_tree_cursor_goto_first_child(cursor.get())) continue;
    }
    int32_t end = units(ts_node_end_byte(node));
    bool inside = start + shift >= 0 && end + shift <= static_cast<int32_t>(text.length());
    if (named && inside && end - start >= kMinName && end - start <= kMaxName) {
      std::u16string label =
          text.string(static_cast<uint32_t>(start + shift), static_cast<uint32_t>(end + shift));
      if (is_name(label, words)) out.push_back({start + shift, std::move(label)});
    }
    while (!ts_tree_cursor_goto_next_sibling(cursor.get())) {
      if (!ts_tree_cursor_goto_parent(cursor.get())) return;
    }
  }
}

}  // namespace codepad
