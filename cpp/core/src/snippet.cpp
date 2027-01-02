#include "snippet.hpp"

#include <algorithm>
#include <utility>

#include "codepad.h"
#include "editor.hpp"

namespace codepad {
namespace {

int32_t as_int(size_t n) { return static_cast<int32_t>(n); }

// How many units two texts share at their start and at their end, with no surrogate pair cut in two.
std::pair<size_t, size_t> shared_ends(std::u16string_view a, std::u16string_view b) {
  size_t shorter = std::min(a.size(), b.size());
  size_t head = 0;
  while (head < shorter && a[head] == b[head]) head++;
  if (head > 0 && a[head - 1] >= 0xD800 && a[head - 1] <= 0xDBFF) head--;
  size_t tail = 0;
  while (tail < shorter - head && a[a.size() - 1 - tail] == b[b.size() - 1 - tail]) tail++;
  if (tail > 0 && a[a.size() - tail] >= 0xDC00 && a[a.size() - tail] <= 0xDFFF) tail--;
  return {head, tail};
}

constexpr size_t kMaxLevels = 8;
// The units one edit may write into copies. A paste that needs more goes into none and ends the snippet.
constexpr size_t kMaxWritten = 1 << 22;
// How often follow starts again for edits a listener made while it wrote.
constexpr int kMaxRounds = 8;

bool holds(const SnippetState::Stop &stop, Selection s) { return stop.start <= s.min() && s.max() <= stop.end; }

// The caret is not only at an edge. An empty stop is all edge, so there it counts.
bool well_in(const SnippetState::Stop &stop, Selection s) {
  if (!s.empty()) return holds(stop, s);
  return stop.start == stop.end ? s.head == stop.start : stop.start < s.head && s.head < stop.end;
}

// A linked stop that the app changed goes on with the others when they get a new text anyway, or have its text.
template <typename Same>
bool stays_linked(const SnippetState::Level &level, size_t stop, size_t other, Same same) {
  using Text = SnippetState::Stop::Text;
  if (level.stops[stop].text != Text::kOther) return false;
  return (level.live(other) && level.stops[other].text != Text::kSame) || same(other, stop);
}

}  // namespace

bool SnippetState::Level::within(size_t stop, size_t outer) const {
  auto wanted = static_cast<int32_t>(outer);
  for (auto i = static_cast<int32_t>(stop); i >= wanted; i = stops[static_cast<size_t>(i)].parent) {
    if (i == wanted) return true;
  }
  return false;
}

bool SnippetState::Level::follows(size_t stop) const {
  if (live(stop)) return false;
  for (size_t i = current; i > 0; i = static_cast<size_t>(stops[i].parent)) {
    if (stops[i].number == stops[stop].number) return true;
  }
  return false;
}

bool SnippetState::Level::link_changed() const {
  for (size_t at = 1; at < stops.size(); at++) {
    if (stops[at].text == Stop::Text::kSame || stops[at].text == Stop::Text::kWaits) continue;
    for (size_t i = 1; i < stops.size(); i++) {
      if (i != at && stops[i].number == stops[at].number) return true;
    }
  }
  return false;
}

size_t SnippetState::Level::changed(bool all) const {
  using Text = Stop::Text;
  // From the last one back, so a stop comes before the one it lies in. One that waits has no newer text than these.
  size_t at = stops.size() - 1;
  while (at > 0 && (stops[at].text == Text::kSame || stops[at].text == Text::kWaits)) at--;
  if (at > 0 || !all) return at;
  at = stops.size() - 1;
  while (at > 0 && stops[at].text == Text::kSame) at--;
  return at;
}

bool SnippetState::Level::leads(size_t stop) const {
  return live(stop) || (stops[stop].text != Stop::Text::kOther && stops[stop].text != Stop::Text::kCut);
}

size_t SnippetState::Level::linked_to(size_t stop) const {
  size_t other = 0;
  for (size_t i = 1; i < stops.size(); i++) {
    if (i == stop || stops[i].number != stops[stop].number) continue;
    if (live(i)) return i;
    bool untouched = stops[i].text != Stop::Text::kOther && stops[i].text != Stop::Text::kCut;
    if (other == 0 || (untouched && stops[other].text != Stop::Text::kSame)) other = i;
  }
  return other;
}

size_t SnippetState::Level::beside(bool forward) const {
  int32_t now = stops[current].number;
  size_t found = 0;
  for (size_t i = 1; i < stops.size(); i++) {
    int32_t number = stops[i].number;
    if (number < 1 || (forward ? number <= now : number >= now)) continue;
    if (found == 0 || (forward ? number < stops[found].number : number > stops[found].number)) found = i;
  }
  return found;
}

Selection SnippetState::Level::last() const {
  for (const Stop &stop : stops) {
    if (stop.number == 0) return {stop.start, stop.end};
  }
  return Selection::caret(stops[0].end);
}

struct Snippets::Edit {
  int32_t whole_start;
  int32_t whole_end;
  // Without what the removed and the inserted text begin and end with alike, as Safari sends a whole word for each key.
  int32_t start;
  int32_t end;
  int32_t new_end;
  int32_t delta;

  static Edit of(const Change &c) {
    auto [head, tail] = shared_ends(c.removed, c.inserted);
    return {as_int(c.start),
            as_int(c.end()),
            as_int(c.start + head),
            as_int(c.end() - tail),
            as_int(c.new_end() - tail),
            static_cast<int32_t>(c.delta())};
  }

  bool empty() const { return start == end && new_end == start; }
  Edit whole() const { return {whole_start, whole_end, whole_start, whole_end, whole_end + delta, delta}; }
  // Where an offset at or behind the start is now, with the new text in front of it.
  int32_t behind(int32_t offset) const { return offset >= end ? offset + delta : new_end; }
};

std::vector<int32_t> Snippets::ranges() const {
  std::vector<int32_t> out;
  auto put = [&](Selection s, int32_t flags) { out.insert(out.end(), {s.anchor, s.head, flags}); };
  // A stop in the current one comes before a snippet that was accepted there when it starts first or holds it.
  auto before = [](const Stop &stop, Selection inner) {
    bool holds = stop.start == stop.end || !inner.empty();
    return stop.start < inner.min() || (stop.start == inner.min() && holds);
  };
  // Each level lies in the current stop of the one around it.
  auto level = [&](auto &self, size_t l) -> void {
    const Level &here = levels_[l];
    bool inner_left = l + 1 < levels_.size();
    size_t last = 0;
    for (size_t i = 1; i < here.stops.size(); i++) {
      const Stop &stop = here.stops[i];
      if (last == 0 && stop.number == 0) last = i;
      if (inner_left && i > here.current && !(here.within(i, here.current) && before(stop, levels_[l + 1].span()))) {
        inner_left = false;
        self(self, l + 1);
      }
      int32_t flags = last == i ? CP_SNIPPET_LAST : 0;
      if (i == here.current && l + 1 == levels_.size()) flags |= CP_SNIPPET_CURRENT;
      if (i != here.current && stop.number == here.stops[here.current].number) flags |= CP_SNIPPET_COPY;
      put({stop.start, stop.end}, flags);
    }
    if (inner_left) self(self, l + 1);
    if (last == 0) put(here.last(), CP_SNIPPET_LAST);
  };
  if (active()) level(level, 0);
  return out;
}

std::optional<int32_t> Snippets::end_at(int32_t caret) const {
  if (!active()) return std::nullopt;
  const Stop &stop = top().stops[top().current];
  return holds(stop, Selection::caret(caret)) ? std::optional(stop.end) : std::nullopt;
}

std::vector<OffsetRange> Snippets::copies() const {
  std::vector<OffsetRange> out;
  for (const Level &level : levels_) {
    for (size_t i = 1; i < level.stops.size(); i++) {
      if (level.follows(i)) out.push_back({level.stops[i].start, level.stops[i].end});
    }
  }
  return out;
}

Selection Snippets::begin(int32_t at, const snippet::Read &read) {
  Level level;
  level.id = next_id_++;
  level.stops.push_back({-1, at, at + as_int(read.text.size()), -1});
  for (const snippet::Stop &stop : read.stops) {
    level.stops.push_back({stop.number, at + stop.start, at + stop.end, stop.parent + 1});
  }
  size_t first = level.beside(true);
  Selection next = first == 0 ? level.last() : Selection{level.stops[first].start, level.stops[first].end};
  // Letters in front of the outer stop that the insert has too stay outside of it, unless a stop stands in them.
  int32_t from = first == 0 ? next.min() : level.span().min();
  for (size_t l = levels_.size(); l-- > 0;) {
    if (from >= levels_[l].stops[levels_[l].current].start) continue;
    reach(levels_[l], at);
    from = at;
    version_++;
  }
  if (first == 0) return next;
  level.current = first;
  if (levels_.size() == kMaxLevels) levels_.erase(levels_.begin());
  levels_.push_back(std::move(level));
  version_++;
  outside_++;
  return next;
}

bool Snippets::move(bool forward) {
  if (!active()) return false;
  write_copies(true);
  // A listener or a huge copy can have ended it.
  if (!active()) return true;
  Level &level = levels_.back();
  size_t next = level.beside(forward);
  if (next == 0 && !forward) return true;
  Selection to = level.last();
  if (next == 0) {
    levels_.pop_back();
  } else {
    level.current = next;
    to = {level.stops[next].start, level.stops[next].end};
  }
  version_++;
  outside_++;
  editor_.set_selection(to.anchor, to.head);
  return true;
}

void Snippets::end() {
  write_copies(true);
  clear();
}

void Snippets::clear() {
  if (!active()) return;
  levels_.clear();
  version_++;
  outside_++;
}

void Snippets::edited(const Change &change, EditBy by) {
  outside_++;
  Edit edit = Edit::of(change);
  if (by == EditBy::kEnter) {
    edit = edit.whole();
    by = EditBy::kKeyboard;
  }
  // The same letter typed over a stop still takes the ones in it along.
  if (edit.empty() && by != EditBy::kKeyboard) return;
  for (size_t l = levels_.size(); l-- > 0;) {
    if (edit.start > levels_[l].stops[0].end) continue;
    version_++;
    // An accept that changed letters in front of the stop belongs to it as a whole, and to the stops around it.
    if (by == EditBy::kAccept && edit.start < levels_[l].stops[levels_[l].current].start) edit = edit.whole();
    if (!map(levels_[l], edit, by) && by != EditBy::kHistory)
      levels_.erase(levels_.begin() + static_cast<ptrdiff_t>(l));
  }
  // The undo step its copies would go into belongs to earlier work.
  bool ends = by == EditBy::kUnrecorded &&
              std::any_of(levels_.begin(), levels_.end(), [](const Level &level) { return level.link_changed(); });
  if (ends) clear();
}

bool Snippets::map(Level &level, const Edit &edit, EditBy by) {
  const Stop &now = level.stops[level.current];
  if (by == EditBy::kAccept && edit.start < now.start) reach(level, edit.start);
  bool inside = now.start <= edit.start && edit.end <= now.end;
  // Enter takes the spaces behind the caret along. The new line is still what the user typed there.
  if (by == EditBy::kKeyboard || by == EditBy::kAccept) inside = now.start <= edit.start && edit.start <= now.end;
  bool left = true;
  if (inside && by != EditBy::kExtra) {
    map_in(level, edit, level.current);
  } else {
    left = map_around(level, edit, by);
  }
  tidy(level);
  return left;
}

void Snippets::reach(Level &level, int32_t start) {
  for (size_t i = 0; i <= level.current; i++) {
    Stop &stop = level.stops[i];
    if (level.within(level.current, i)) {
      if (stop.start > start) stop.text = Stop::Text::kLeads;
      stop.start = std::min(stop.start, start);
    } else if (stop.end > start) {
      stop.start = std::min(stop.start, start);
      stop.end = start;
      stop.text = Stop::Text::kCut;
    }
  }
}

void Snippets::map_in(Level &level, const Edit &edit, size_t owner) {
  Stop old = level.stops[owner];
  bool typed_over = old.start < old.end && edit.whole_start <= old.start && edit.whole_end >= old.end;
  for (size_t i = level.stops.size(); i-- > 0;) {
    Stop &stop = level.stops[i];
    if (level.within(owner, i)) {
      stop.end = edit.behind(stop.end);
      stop.text = Stop::Text::kLeads;
    } else if (level.within(i, owner)) {
      bool gone = stop.start < stop.end ? edit.start <= stop.start && stop.end <= edit.end
                                        : edit.start < stop.start && stop.start < edit.end;
      if (typed_over || gone) {
        remove(level, i, false);
      } else if (stop.start < stop.end ? stop.start >= edit.end : stop.start >= edit.end && stop.start > edit.start) {
        stop.start += edit.delta;
        stop.end += edit.delta;
      } else if (stop.start < stop.end && stop.end > edit.start) {
        // Text at an edge stays outside, also when it took a part of the stop along.
        bool from_edge = edit.start <= stop.start;
        bool to_edge = edit.end >= stop.end;
        if (from_edge) stop.start = edit.new_end;
        stop.end = to_edge ? edit.start : stop.end + edit.delta;
        stop.text = Stop::Text::kOther;
      }
    } else if (i > owner) {
      if (stop.start < edit.end) stop.text = Stop::Text::kCut;
      stop.start = edit.behind(stop.start);
      stop.end = edit.behind(stop.end);
    }
  }
}

bool Snippets::map_around(Level &level, const Edit &edit, EditBy by) {
  const Stop root = level.stops[0];
  bool above = by == EditBy::kExtra && edit.end <= root.start;
  for (size_t i = level.stops.size(); i-- > 0;) {
    Stop &stop = level.stops[i];
    bool moves = above;
    if (above) {
      // The whole insert moves.
    } else if (stop.start == stop.end) {
      // An empty stop stays where text goes in. Only an import that goes above the word moves the ones from there on.
      bool pushed = by == EditBy::kExtra && (i >= level.current || level.within(level.current, i));
      moves = stop.start >= edit.end && (stop.start > edit.start || pushed);
      if (!moves && stop.start > edit.start) stop.start = stop.end = edit.new_end;
    } else if (edit.whole_start < edit.whole_end && stop.start <= edit.whole_start && edit.whole_end <= stop.end) {
      stop.end += edit.delta;
      stop.text = Stop::Text::kOther;
    } else if (stop.start >= edit.end) {
      moves = true;
    } else if (stop.end > edit.start) {
      bool from_before = edit.start < stop.start;
      bool past_end = edit.end > stop.end;
      bool all = edit.start <= stop.start && edit.end >= stop.end;
      if (all && stop.parent > 0) {
        remove(level, i, false);
        continue;
      }
      stop.text = from_before || past_end ? Stop::Text::kCut : Stop::Text::kOther;
      if (all && stop.text == Stop::Text::kCut) {
        stop.start = stop.end = edit.new_end;
      } else {
        if (from_before) stop.start = edit.new_end;
        stop.end = past_end ? edit.start : stop.end + edit.delta;
      }
    }
    if (moves) {
      stop.start += edit.delta;
      stop.end += edit.delta;
    }
  }
  return root.start == root.end || edit.start > root.start || edit.end < root.end;
}

void Snippets::tidy(Level &level) {
  behind_.assign(level.stops.size(), 0);
  behind_[0] = level.stops[0].start;
  for (size_t i = 1; i < level.stops.size(); i++) {
    Stop &stop = level.stops[i];
    auto parent = static_cast<size_t>(stop.parent);
    int32_t limit = level.stops[parent].end;
    stop.start = std::clamp(stop.start, behind_[parent], limit);
    stop.end = std::clamp(stop.end, stop.start, limit);
    behind_[parent] = stop.end;
    behind_[i] = stop.start;
  }
}

void Snippets::remove(Level &level, size_t stop, bool keep_inner) {
  std::vector<bool> gone(level.stops.size());
  for (size_t i = stop; i < gone.size(); i++) gone[i] = i == stop || (!keep_inner && level.within(i, stop));
  // The nearest one around it that stays. The first stop always does.
  auto kept = [&](size_t i) {
    while (gone[i]) i = static_cast<size_t>(level.stops[i].parent);
    return i;
  };
  std::vector<int32_t> index(gone.size());
  int32_t count = 0;
  for (size_t i = 0; i < gone.size(); i++) index[i] = gone[i] ? 0 : count++;
  size_t current = static_cast<size_t>(index[kept(level.current)]);
  std::vector<Stop> stops;
  for (size_t i = 0; i < gone.size(); i++) {
    if (gone[i]) continue;
    stops.push_back(level.stops[i]);
    if (i > 0) stops.back().parent = index[kept(static_cast<size_t>(level.stops[i].parent))];
  }
  level.stops = std::move(stops);
  level.current = current;
}

void Snippets::selected(Selection selection, bool by_hand) {
  for (size_t l = levels_.size(); l-- > 0;) {
    size_t before = levels_[l].current;
    // The one around a snippet that goes on stays where it is, as long as it still is around it.
    const Stop &now = levels_[l].stops[before];
    bool stays = l + 1 < levels_.size() ? now.number > 0 && holds(now, levels_[l + 1].span())
                                        : choose(levels_[l], selection, by_hand);
    if (stays && levels_[l].current == before) continue;
    if (!stays) levels_.erase(levels_.begin() + static_cast<ptrdiff_t>(l));
    version_++;
    outside_++;
  }
}

bool Snippets::choose(Level &level, Selection selection, bool by_hand) {
  const Stop now = level.stops[level.current];
  size_t found = 0;
  if (now.number > 0 && holds(now, selection)) {
    found = level.current;
    if (!by_hand) return true;
    // A tap into a stop inside this one goes there. An end in here is passed by, or an arrow key would end the snippet.
    for (size_t i = level.current + 1; i < level.stops.size(); i++) {
      const Stop &stop = level.stops[i];
      bool smaller = stop.start != now.start || stop.end != now.end;
      if (stop.number > 0 && smaller && level.within(i, found) && well_in(stop, selection)) found = i;
    }
  } else {
    bool deep = false;
    for (size_t i = 1; i < level.stops.size(); i++) {
      const Stop &stop = level.stops[i];
      if (stop.number < 1 || !holds(stop, selection)) continue;
      bool in = well_in(stop, selection);
      if (found != 0 && in == deep ? !level.within(i, found) : found != 0 && !in) continue;
      found = i;
      deep = in;
    }
  }
  // A caret at the end of the snippet is in no numbered stop, so it leaves as Tab does.
  if (found == 0) return false;
  level.current = found;
  return true;
}

void Snippets::follow() {
  // An edit from a listener. The follow it interrupts goes on with it.
  if (writing_ || !active()) return;
  write_copies(!editor_.composing());
  if (!active()) return;
  Selection now = editor_.selection();
  // The edit took the caret out of the stop, so no copy waits any longer.
  if (!holds(top().stops[top().current], now)) write_copies(true);
  selected(editor_.selection(), false);
}

void Snippets::write_copies(bool all) {
  if (writing_ || !active()) return;
  writing_ = true;
  for (int round = 0; active(); round++) {
    if (round == kMaxRounds || !fits()) {
      clear();
      break;
    }
    uint32_t seen = outside_;
    for (size_t l = levels_.size(); l-- > 0 && seen == outside_;) {
      while (seen == outside_ && write_next(l, all)) {
      }
    }
    if (seen == outside_) break;
  }
  writing_ = false;
}

std::u16string Snippets::text_of(const Stop &stop) const {
  return editor_.doc.text(static_cast<uint32_t>(stop.start), static_cast<uint32_t>(stop.end));
}

bool Snippets::fits() const {
  using Text = Stop::Text;
  size_t units = 0;
  // What the copies in a snippet do to the stops around it.
  bool inner = false;
  int32_t grown = 0;
  for (size_t l = levels_.size(); l-- > 0;) {
    // The steps of write_next, on the lengths alone.
    Level level = levels_[l];
    std::vector<Stop> &stops = level.stops;
    std::vector<bool> written(stops.size());
    auto write = [&](size_t stop, int32_t by) {
      for (auto i = static_cast<int32_t>(stop); i >= 0; i = stops[static_cast<size_t>(i)].parent) {
        auto around = static_cast<size_t>(i);
        stops[around].end += by;
        stops[around].text = Text::kLeads;
        written[around] = true;
      }
    };
    // Only a stop that nothing was written into has the text that stands there now.
    auto same = [&](size_t a, size_t b) {
      return !written[a] && !written[b] && stops[a].end - stops[a].start == stops[b].end - stops[b].start &&
             text_of(stops[a]) == text_of(stops[b]);
    };
    if (inner) write(level.current, grown);
    while (size_t at = level.changed(true)) {
      size_t other = level.linked_to(at);
      if (!level.leads(at) || other == 0) {
        bool stays = other == 0 || stays_linked(level, at, other, same);
        stops[at].text = Text::kSame;
        if (stays) continue;
        remove(level, at, true);
        written.erase(written.begin() + static_cast<ptrdiff_t>(at));
        continue;
      }
      int32_t size = stops[at].end - stops[at].start;
      for (size_t i = stops.size(); i-- > 1;) {
        if (i == at || stops[i].number != stops[at].number || same(i, at)) continue;
        units += static_cast<size_t>(size);
        if (units > kMaxWritten) return false;
        write(i, size - (stops[i].end - stops[i].start));
        stops[i].text = Text::kWaits;
      }
      stops[at].text = Text::kWaits;
      for (Stop &stop : stops) {
        if (stop.number == stops[at].number && stop.text == Text::kWaits) stop.text = Text::kSame;
      }
    }
    inner = written[0];
    grown = stops[0].end - levels_[l].stops[0].end;
  }
  return true;
}

bool Snippets::write_next(size_t l, bool all) {
  Level &level = levels_[l];
  using Text = Stop::Text;
  size_t at = level.changed(all);
  if (at == 0) return false;
  size_t other = level.linked_to(at);
  if (!level.leads(at) || other == 0) {
    auto same = [&](size_t a, size_t b) { return text_of(level.stops[a]) == text_of(level.stops[b]); };
    bool stays = other == 0 || stays_linked(level, at, other, same);
    level.stops[at].text = Text::kSame;
    if (stays) return true;
    remove(level, at, true);
    version_++;
    return true;
  }
  int32_t number = level.stops[at].number;
  std::u16string text = text_of(level.stops[at]);
  bool waits = false;
  uint32_t seen = outside_;
  for (size_t i = level.stops.size(); i-- > 1;) {
    if (i == at || level.stops[i].number != number) continue;
    place_ = level.live(i) ? CopyAt::kAround : i < level.current ? CopyAt::kAhead : CopyAt::kBehind;
    if (place_ == CopyAt::kAhead && !all) {
      waits = true;
      continue;
    }
    std::u16string old = text_of(level.stops[i]);
    if (old == text) continue;
    auto [head, tail] = shared_ends(old, text);
    level_ = l;
    stop_ = i;
    size_t count = level.stops.size();
    editor_.write_copy(static_cast<uint32_t>(level.stops[i].start) + static_cast<uint32_t>(head),
                       static_cast<uint32_t>(level.stops[i].end) - static_cast<uint32_t>(tail),
                       std::u16string_view(text).substr(head, text.size() - head - tail), place_);
    // A listener edited, so nothing read before it holds. The mark stays and the rest is written in the next round.
    if (seen != outside_) return true;
    // The copy lost the stops that were in it.
    if (at > i) at -= count - level.stops.size();
  }
  // With copies left to write, all that have the new text say so, since an edit may take this one away.
  Text now = waits ? Text::kWaits : Text::kSame;
  for (size_t i = 1; i < level.stops.size(); i++) {
    Stop &stop = level.stops[i];
    if (i == at || (stop.number == number && stop.text == Text::kWaits)) stop.text = now;
  }
  return true;
}

void Snippets::wrote(const Change &change) {
  Edit edit = Edit::of(change);
  version_++;
  for (size_t l = 0; l < levels_.size(); l++) {
    Level &level = levels_[l];
    if (l < level_) {
      map(level, edit, EditBy::kApp);
    } else if (l == level_) {
      map_in(level, edit, stop_);
      // It has the new text, should a listener now take away the one it came from.
      level.stops[stop_].text = Stop::Text::kWaits;
      tidy(level);
    } else if (place_ == CopyAt::kAround) {
      map(level, edit, EditBy::kApp);
    } else if (place_ == CopyAt::kAhead) {
      for (Stop &stop : level.stops) {
        stop.start += edit.delta;
        stop.end += edit.delta;
      }
    }
  }
  for (Selection *next : leaving_) {
    for (int32_t *offset : {&next->anchor, &next->head}) {
      if (*offset >= edit.end || *offset > edit.start) *offset = edit.behind(*offset);
    }
  }
}

Selection Snippets::leave(Selection next) {
  if (!active() || holds(top().stops[top().current], next)) return next;
  leaving_.push_back(&next);
  write_copies(true);
  leaving_.pop_back();
  return next;
}

std::shared_ptr<const SnippetState> Snippets::saved() const {
  if (!active()) return nullptr;
  return std::make_shared<const SnippetState>(SnippetState{levels_, editor_.doc.length()});
}

void Snippets::restore(const SnippetState *state) {
  if (!active()) return;
  std::vector<Level> levels;
  // An undo from a listener can take back a step that was not complete, so the text is another one.
  if (state != nullptr && state->length == editor_.doc.length()) {
    for (const Level &level : state->levels) {
      bool goes_on = std::any_of(levels_.begin(), levels_.end(), [&](const Level &now) { return now.id == level.id; });
      if (!goes_on) continue;
      levels.push_back(level);
      for (Stop &stop : levels.back().stops) stop.text = Stop::Text::kSame;
    }
  }
  levels_ = std::move(levels);
  version_++;
  outside_++;
}

}  // namespace codepad
