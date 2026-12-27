// Reads the placeholders of a suggestion's text.

#include <algorithm>
#include <map>
#include <set>
#include <utility>

#include "snippet.hpp"

namespace codepad {
namespace snippet {
namespace {

int32_t as_int(size_t n) { return static_cast<int32_t>(n); }

constexpr int32_t kMaxNumber = 999;
constexpr size_t kMaxStops = 500;
constexpr size_t kMaxDepth = 16;
// Stops that repeat others that repeat others double a text at each step, so a text over one of these is plain.
constexpr size_t kMaxCopied = 1 << 20;
constexpr int32_t kMaxFollowers = 10000;

bool digit(char16_t u) { return u >= u'0' && u <= u'9'; }
bool name_start(char16_t u) { return (u >= u'a' && u <= u'z') || (u >= u'A' && u <= u'Z') || u == u'_'; }

class Reader {
 public:
  Reader(std::u16string_view source, std::u16string_view indent, std::u16string_view unit)
      : source_(source), indent_(indent), unit_(unit) {}

  Read run() {
    split();
    link();
    Read read;
    if (put(0, pieces_.size(), read.text, &read.stops) && few_followers(read.stops)) return read;
    read = {};
    add({Kind::kText, 0, source_.size(), true}, read.text);
    return read;
  }

 private:
  // kDefault is the default of a variable, whose text goes in without a stop.
  enum class Kind : uint8_t { kText, kStop, kDefault, kClose };

  struct Piece {
    Kind kind = Kind::kText;
    // The units of the source: a text, or the sign that opens or closes a stop.
    size_t from = 0;
    size_t to = 0;
    // Only whitespace stands before it on its line.
    bool leads = false;
    int32_t number = 0;
    // The piece that closes or opens it. For a text the last one it stands for, 0 for itself.
    size_t other = 0;
  };

  char16_t at(size_t i) const { return i < source_.size() ? source_[i] : u'\0'; }
  bool room() const { return stops_ < kMaxStops && open_.size() < kMaxDepth; }

  void split() {
    size_t run = 0;
    size_t i = 0;
    while (i < source_.size()) {
      char16_t u = source_[i];
      char16_t next = at(i + 1);
      if (u == u'\\' && (next == u'$' || next == u'}' || next == u'\\')) {
        text(run, i);
        run = i + 1;
        i += 2;
      } else if (u == u'}' && !open_.empty()) {
        text(run, i);
        close(i, i + 1);
        run = ++i;
      } else if (size_t end = u == u'$' ? stop(run, i) : 0) {
        run = i = end;
      } else if (size_t name = u == u'$' ? unknown_name(i) : 0) {
        i = name;
      } else {
        i++;
      }
    }
    text(run, source_.size());
    // Nothing closed these, so the signs that opened them are plain.
    for (size_t open : open_) pieces_[open].kind = Kind::kText;
  }

  void text(size_t from, size_t to) {
    if (from == to) return;
    pieces_.push_back({Kind::kText, from, to, leads_});
    for (char16_t u : source_.substr(from, to - from)) leads_ = u == u'\n' || (leads_ && (u == u' ' || u == u'\t'));
  }

  void open(Kind kind, int32_t number, size_t from, size_t to) {
    if (kind == Kind::kStop) stops_++;
    open_.push_back(pieces_.size());
    pieces_.push_back({kind, from, to, false, number});
  }

  void close(size_t from, size_t to) {
    size_t opened = open_.back();
    open_.pop_back();
    pieces_[opened].other = pieces_.size();
    if (pieces_.size() == opened + 1) leads_ = false;
    pieces_.push_back({Kind::kClose, from, to, false, 0, opened});
  }

  // Where ${name} ends, 0 for anything else.
  size_t unknown_name(size_t i) const {
    if (at(i + 1) != u'{' || !name_start(at(i + 2))) return 0;
    i += 2;
    while (name_start(at(i)) || digit(at(i))) i++;
    return at(i) == u'}' ? i + 1 : 0;
  }

  // Reads what the $ at start opens, after the text from run on. Returns where reading goes on, 0 when the $ is plain.
  size_t stop(size_t run, size_t start) {
    bool brace = at(start + 1) == u'{';
    size_t i = start + (brace ? 2 : 1);
    if (brace && name_start(at(i))) {
      while (name_start(at(i)) || digit(at(i))) i++;
      if (at(i) != u':' || open_.size() >= kMaxDepth) return 0;
      text(run, start);
      open(Kind::kDefault, 0, start, i + 1);
      return i + 1;
    }
    if (!digit(at(i))) return 0;
    int32_t number = 0;
    for (; digit(at(i)); i++) number = std::min(number * 10 + (at(i) - u'0'), kMaxNumber + 1);
    if (number > kMaxNumber || !room()) return 0;
    if (brace && at(i) == u'|') return choice(run, start, number, i + 1);
    if (brace && at(i) != u':' && at(i) != u'}') return 0;
    text(run, start);
    size_t end = brace ? i + 1 : i;
    open(Kind::kStop, number, start, end);
    if (!brace || at(i) == u'}') close(end, end);
    return end;
  }

  // The options from i on, the first is the text. A | without a } behind it ends the search.
  size_t choice(size_t run, size_t start, int32_t number, size_t i) {
    std::vector<std::pair<size_t, size_t>> first;
    size_t part = i;
    bool in_first = true;
    size_t end = 0;
    size_t begin = i;
    while (i < source_.size() && end == 0) {
      char16_t u = source_[i];
      if (u == u'\\' && std::u16string_view(u",|$}\\").find(at(i + 1)) != std::u16string_view::npos) {
        if (in_first) first.emplace_back(part, i);
        part = i + 1;
        i += 2;
        continue;
      }
      if (u == u'|' && at(i + 1) != u'}') return 0;
      if (u == u'|' || u == u',') {
        if (in_first) first.emplace_back(part, i);
        in_first = false;
      }
      if (u == u'|') end = i + 2;
      i++;
    }
    if (end == 0) return 0;
    text(run, start);
    open(Kind::kStop, number, start, begin);
    for (auto [from, to] : first) text(from, to);
    close(end - 2, end);
    return end;
  }

  // Picks the stop each number takes its text from: the first one with a text, or else the first one that holds a stop.
  void link() {
    const std::vector<Piece> split = pieces_;
    pick();
    while (skip_empty()) {
      pieces_ = split;
      source_of_.clear();
      inner_.clear();
      pick();
    }
  }

  // Takes the first stop of each number with something in it. A stop that would lie in its own text stays as written.
  void pick() {
    std::vector<int32_t> around;
    for (size_t i = 0; i < pieces_.size(); i++) {
      Piece &piece = pieces_[i];
      if (piece.kind == Kind::kClose && pieces_[piece.other].kind == Kind::kStop) around.pop_back();
      if (piece.kind != Kind::kStop) continue;
      if (!around.empty()) {
        if (holds(piece.number, around.back())) {
          piece.kind = Kind::kText;
          piece.to = pieces_[piece.other].to;
          i = piece.other;
          continue;
        }
        inner_[around.back()].push_back(piece.number);
      }
      if (piece.other > i + 1 && !empty_.contains(i) && source_of_.try_emplace(piece.number, i).second) {
        around.push_back(piece.number);
      } else {
        i = piece.other;
      }
    }
  }

  // Marks the stops without a text that stand before a linked one with a text. False when there are none.
  bool skip_empty() {
    std::map<int32_t, bool> known;
    std::map<int32_t, std::vector<size_t>> before;
    bool found = false;
    for (size_t i = 0; i < pieces_.size(); i++) {
      const Piece &piece = pieces_[i];
      if (piece.kind != Kind::kStop) continue;
      if (piece.other > i + 1 && !empty_.contains(i) && !has_text(piece.number, known)) {
        std::vector<size_t> &empty = before[piece.number];
        if (gives_text(i + 1, piece.other, known)) {
          found = found || !empty.empty();
          empty_.insert(empty.begin(), empty.end());
          empty.clear();
        } else {
          empty.push_back(i);
        }
      }
      if (!is_source(i)) i = piece.other;
    }
    return found;
  }

  bool has_text(int32_t number, std::map<int32_t, bool> &known) const {
    auto [found, added] = known.try_emplace(number, false);
    auto source = source_of_.find(number);
    if (added && source != source_of_.end()) {
      found->second = gives_text(source->second + 1, pieces_[source->second].other, known);
    }
    return found->second;
  }

  // The pieces [from, to) are more than stops without a text.
  bool gives_text(size_t from, size_t to, std::map<int32_t, bool> &known) const {
    for (size_t i = from; i < to; i++) {
      const Piece &piece = pieces_[i];
      if (piece.kind == Kind::kText) return true;
      if (piece.kind != Kind::kStop) continue;
      if (has_text(piece.number, known)) return true;
      i = piece.other;
    }
    return false;
  }

  // True when the text of number is, or has in it, the one of other.
  bool holds(int32_t number, int32_t other) const {
    std::vector<int32_t> left{number};
    std::map<int32_t, bool> seen;
    while (!left.empty()) {
      int32_t n = left.back();
      left.pop_back();
      if (n == other) return true;
      if (!seen.emplace(n, true).second) continue;
      auto found = inner_.find(n);
      if (found != inner_.end()) left.insert(left.end(), found->second.begin(), found->second.end());
    }
    return false;
  }

  bool is_source(size_t piece) const {
    auto found = source_of_.find(pieces_[piece].number);
    return found != source_of_.end() && found->second == piece;
  }

  void add(const Piece &piece, std::u16string &out) const {
    bool leads = piece.leads;
    for (char16_t u : source_.substr(piece.from, piece.to - piece.from)) {
      if (u == u'\t' && leads) {
        out += unit_;
        continue;
      }
      out += u;
      if (u == u'\n') out += indent_;
      leads = u == u'\n' || (leads && u == u' ');
    }
  }

  // Appends the pieces [from, to). False once the copies are over their limit.
  bool put(size_t from, size_t to, std::u16string &out, std::vector<Stop> *stops) {
    std::vector<int32_t> open;
    for (size_t i = from; i < to; i++) {
      const Piece &piece = pieces_[i];
      if (piece.kind == Kind::kText) {
        add(piece, out);
        i = std::max(i, piece.other);
      } else if (piece.kind == Kind::kClose && pieces_[piece.other].kind == Kind::kStop) {
        if (stops != nullptr) (*stops)[static_cast<size_t>(open.back())].end = as_int(out.size());
        open.pop_back();
      } else if (piece.kind == Kind::kStop) {
        int32_t index = stops != nullptr ? as_int(stops->size()) : 0;
        if (stops != nullptr) {
          int32_t start = as_int(out.size());
          stops->push_back({piece.number, start, start, open.empty() ? -1 : open.back()});
        }
        if (is_source(i)) {
          open.push_back(index);
          continue;
        }
        const std::u16string *copy = text_of(piece.number);
        if (copy == nullptr) return false;
        copied_ += copy->size();
        if (copied_ > kMaxCopied) return false;
        out += *copy;
        if (stops != nullptr) stops->back().end = as_int(out.size());
        i = piece.other;
      }
    }
    return true;
  }

  // The text all stops of a number have, or null over the limit. No text has itself in it, so this ends.
  const std::u16string *text_of(int32_t number) {
    auto known = texts_.find(number);
    if (known != texts_.end()) return &known->second;
    std::u16string out;
    auto source = source_of_.find(number);
    if (source != source_of_.end() && !put(source->second + 1, pieces_[source->second].other, out, nullptr))
      return nullptr;
    return &texts_.emplace(number, std::move(out)).first->second;
  }

  static bool few_followers(const std::vector<Stop> &stops) {
    std::map<int32_t, std::vector<const Stop *>> linked;
    for (const Stop &stop : stops) linked[stop.number].push_back(&stop);
    std::map<int32_t, int32_t> known;
    for (const auto &[number, all] : linked) {
      if (followers(number, stops, linked, known) > kMaxFollowers) return false;
    }
    return true;
  }

  // How many copies change with one letter in a stop of number, the ones of the stops around them included.
  static int32_t followers(int32_t number, const std::vector<Stop> &stops,
                           const std::map<int32_t, std::vector<const Stop *>> &linked,
                           std::map<int32_t, int32_t> &known) {
    auto found = known.find(number);
    if (found != known.end()) return found->second;
    const std::vector<const Stop *> &all = linked.at(number);
    int32_t count = as_int(all.size()) - 1;
    for (const Stop *stop : all) {
      if (stop->parent < 0) continue;
      count += followers(stops[static_cast<size_t>(stop->parent)].number, stops, linked, known);
      count = std::min(count, kMaxFollowers + 1);
    }
    known[number] = count;
    return count;
  }

  std::u16string_view source_;
  std::u16string_view indent_;
  std::u16string_view unit_;
  std::vector<Piece> pieces_;
  std::vector<size_t> open_;
  size_t stops_ = 0;
  bool leads_ = true;
  std::map<int32_t, size_t> source_of_;
  // Stops whose number has a text further on.
  std::set<size_t> empty_;
  std::map<int32_t, std::vector<int32_t>> inner_;
  std::map<int32_t, std::u16string> texts_;
  size_t copied_ = 0;
};

}  // namespace

Read read(std::u16string_view source, std::u16string_view indent, std::u16string_view unit) {
  std::u16string lines = normalize_newlines(source);
  return Reader(lines, indent, unit).run();
}

}  // namespace snippet

}  // namespace codepad
