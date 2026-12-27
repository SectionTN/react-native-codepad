#include "completion_place.hpp"

#include <algorithm>
#include <climits>
#include <memory>
#include <string>
#include <string_view>

#include "highlighter.hpp"
#include "language.hpp"
#include "tree.hpp"
#include "unicode.hpp"

namespace codepad {
namespace {

// Tree-sitter's own numbers: where the parser recovers from an error, where every text starts, and none at all.
constexpr TSStateId kLost = 0;
constexpr TSStateId kStart = 1;
constexpr TSStateId kNone = UINT16_MAX;

// What starts a comment, a string of several lines or raw text.
struct Opener {
  std::u16string_view text;
  // Empty when it closes with the text it opens with.
  std::u16string_view closer;
  Inside inside;
};
constexpr Opener kOpeners[] = {{u"/*", u"*/", Inside::kComment},
                               {u"<!--", u"-->", Inside::kComment},
                               {u"<![CDATA[", u"]]>", Inside::kText},
                               {u"\"\"\"", u"", Inside::kString},
                               {u"'''", u"", Inside::kString}};
// How many units back one is looked for.
constexpr int32_t kOpenerReach = 4096;

// Not the notes in a comment, and not a part of the host's own grammar, such as markdown_inline.
bool own_language(const cp_language &host, const cp_language &injected) {
  return !comment_language(injected) && !injected.id.starts_with(host.id + "_");
}

constexpr std::u16string_view kQuotes = u"\"'`";
// A longer token than f", r#" or """ opens no string.
constexpr int32_t kLongestQuote = 16;

bool is_quote(char16_t unit) { return kQuotes.find(unit) != std::u16string_view::npos; }

// flags are by symbol id, and an error has none.
bool is(const std::vector<bool> &flags, TSNode node) {
  if (ts_node_is_null(node)) return false;
  TSSymbol symbol = ts_node_symbol(node);
  return symbol < flags.size() && flags[symbol];
}

// A tree parsed from pieces of the text reads only those.
bool reads(const InjectedTree &injected, int32_t offset, bool empty) {
  auto within = [&](int32_t start, int32_t end) {
    return start <= offset && (offset < end || (empty && offset == end));
  };
  if (!within(injected.start, injected.end)) return false;
  if (injected.clip.empty()) return true;
  for (size_t i = 0; i + 1 < injected.clip.size(); i += 2) {
    if (within(injected.clip[i] + injected.shift, injected.clip[i + 1] + injected.shift)) return true;
  }
  return false;
}

}  // namespace

Place::Place(const cp_snapshot &snapshot, int32_t offset, bool empty)
    : snapshot_(&snapshot), offset_(offset), empty_(empty) {
  int32_t smallest = INT32_MAX;
  for (const InjectedTree &injected : *snapshot.injected) {
    if (injected.start > offset) break;
    int32_t size = injected.end - injected.start;
    if (size >= smallest || !reads(injected, offset, empty)) continue;
    if (!own_language(*snapshot.language, *injected.language)) continue;
    injected_ = &injected;
    smallest = size;
  }
}

Inside Place::inside() const {
  if (in_text()) return Inside::kText;
  Inside color = colored();
  if (color != Inside::kCode) return color;
  return in_quotes() ? Inside::kString : unclosed();
}

TSNode Place::node_at(int32_t offset) const {
  TSNode root = ts_tree_root_node(tree());
  // The unit in front of an injected tree is in none of its nodes, and can have no position in it.
  if (injected_ && offset < injected_->start) return root;
  int32_t at = offset - (injected_ ? injected_->shift : 0);
  return ts_node_descendant_for_byte_range(root, bytes(at), bytes(at + 1));
}

int32_t Place::start_of(TSNode node) const {
  return units(ts_node_start_byte(node)) + (injected_ ? injected_->shift : 0);
}

int32_t Place::end_of(TSNode node) const {
  return units(ts_node_end_byte(node)) + (injected_ ? injected_->shift : 0);
}

TSNode Place::next_token(int32_t offset) const {
  auto end = static_cast<int32_t>(snapshot_->text->length());
  while (offset < end && unicode::is_white_space(snapshot_->text->unit_at(static_cast<uint32_t>(offset)))) offset++;
  TSNode node = node_at(offset);
  return offset < end && ts_node_child_count(node) == 0 && start_of(node) == offset ? node : TSNode{};
}

bool Place::in_text() const {
  const std::vector<bool> &text = words().text;
  if (std::find(text.begin(), text.end(), true) == text.end()) return false;
  // Markdown has a token for each sign in a paragraph.
  auto holds = [&](int32_t offset) {
    TSNode node = node_at(offset);
    return is(text, node) || is(text, ts_node_parent(node));
  };
  if (holds(offset_)) return true;
  if (!empty_) return false;
  if (offset_ > 0 && holds(offset_ - 1)) return true;
  // Between two tags there is no text yet, so the state of the tag behind tells whether some can stand there.
  TSNode next = next_token(offset_);
  if (ts_node_is_null(next)) return false;
  std::vector<bool> accepted = accepted_symbols(language()->ts, ts_node_parse_state(next));
  for (size_t i = 0; i < accepted.size(); i++) {
    if (accepted[i] && text[i]) return true;
  }
  return false;
}

Inside Place::colored() const {
  if (offset_ == 0) return Inside::kCode;
  auto [before, at] = styles_around(*snapshot_, injected_, offset_);
  // A word begins no string and no comment, so what is before it has to be one too.
  Inside left = side(offset_ - 1, before);
  if (left == Inside::kCode || side(offset_, at) != Inside::kCode) return left;
  if (!empty_ || left != Inside::kComment) return Inside::kCode;
  // A line comment goes on up to the line's end, one with a closer ended.
  const Text &text = *snapshot_->text;
  auto offset = static_cast<uint32_t>(offset_);
  if (offset < text.length() && text.unit_at(offset) != u'\n') return Inside::kCode;
  return closed() ? Inside::kCode : left;
}

Inside Place::side(int32_t offset, int32_t style) const {
  Inside color = style_quotes(style);
  // Only the smallest node counts, since SQL has a whole statement named after comments.
  bool comment = color == Inside::kCode && std::string_view(ts_node_type(node_at(offset))).ends_with("comment");
  return comment ? Inside::kComment : color;
}

bool Place::closed() const {
  int32_t start = start_of(node_at(offset_ - 1));
  auto stands = [&](std::u16string_view what, int32_t end) {
    int32_t from = end - static_cast<int32_t>(what.size());
    return snapshot_->text->string(static_cast<uint32_t>(from), static_cast<uint32_t>(end)) == what;
  };
  return std::any_of(std::begin(kOpeners), std::end(kOpeners), [&](const Opener &opener) {
    int32_t closer = offset_ - static_cast<int32_t>(opener.closer.size());
    if (opener.closer.empty() || closer < start || !stands(opener.closer, offset_)) return false;
    // The closer can be a token of its own, and an opener shares no unit with it.
    int32_t opened = start + static_cast<int32_t>(opener.text.size());
    return closer == start || (opened <= closer && stands(opener.text, opened));
  });
}

bool Place::in_quotes() const {
  auto offset = static_cast<uint32_t>(offset_);
  if (offset >= snapshot_->text->length()) return false;
  TSNode node = node_at(offset_);
  // A name with a quote is no string, such as a Rust lifetime or `default` in Swift.
  if (is(words().names, node)) return false;
  bool starts = start_of(node) == offset_;
  // With nothing typed another token can be the end of an interpolation, and white space can stand in one.
  char16_t unit = snapshot_->text->unit_at(offset);
  bool code = starts ? !is_quote(unit) && unit != u'/' : ts_node_child_count(node) > 0 && unicode::is_white_space(unit);
  if (empty_ && code) return false;
  if (!starts && quoted(node)) return true;
  // XML has the quotes of a version next to it.
  TSNode before = ts_node_prev_sibling(node);
  if (!ts_node_is_null(before) && end_of(before) == offset_ && is_quote_token(before)) return true;
  // The text of a string is a token right under it, while code there has a node of its own.
  TSNode parent = ts_node_parent(node);
  return !ts_node_is_null(parent) && start_of(parent) < offset_ && quoted(parent);
}

bool Place::quoted(TSNode node) const {
  if (ts_node_is_error(node) || start_of(node) == end_of(node)) return false;
  auto unit_at = [&](int32_t offset) { return snapshot_->text->unit_at(static_cast<uint32_t>(offset)); };
  TSNode first = ts_node_child(node, 0);
  char16_t last = unit_at(end_of(node) - 1);
  // Some grammars have no token for the quotes.
  if (ts_node_is_null(first) || ts_node_start_byte(first) != ts_node_start_byte(node)) {
    return is_quote(last) && unit_at(start_of(node)) == last;
  }
  // A regular expression can have its flags behind the second slash.
  uint32_t count = ts_node_child_count(node);
  auto slash = [&](uint32_t i) {
    TSNode child = ts_node_child(node, i);
    return end_of(child) - start_of(child) == 1 && unit_at(start_of(child)) == u'/';
  };
  if (slash(0)) return (count > 1 && slash(count - 1)) || (count > 2 && slash(count - 2));
  // The lines of a code fence can start with a string of their own.
  return is_quote_token(first) && unit_at(end_of(first) - 1) == last;
}

bool Place::is_quote_token(TSNode token) const {
  int32_t start = start_of(token);
  int32_t size = end_of(token) - start;
  if (ts_node_child_count(token) > 0 || size > kLongestQuote) return false;
  std::u16string text = snapshot_->text->string(static_cast<uint32_t>(start), static_cast<uint32_t>(start + size));
  size_t at = text.find_first_of(kQuotes);
  if (at == std::u16string::npos || text.find_first_not_of(text[at], at) != std::u16string::npos) return false;
  // Three backticks are a code fence.
  return text[at] != u'`' || text.size() - at == 1;
}

bool Place::opens(int32_t offset, int32_t size) const {
  if (injected_ && !reads(*injected_, offset, false)) return false;
  TSNode token = node_at(offset);
  // The parser skips an opener it finds no token for.
  if (ts_node_is_error(token)) return true;
  if (ts_node_child_count(token) > 0 || end_of(token) > offset + size || is(words().text, token)) return false;
  return start_of(token) == offset || is_quote_token(token);
}

Inside Place::unclosed() const {
  if (!ts_node_has_error(ts_tree_root_node(tree()))) return Inside::kCode;
  int32_t from = std::max(offset_ - kOpenerReach, injected_ ? injected_->start : 0);
  std::u16string before = snapshot_->text->string(static_cast<uint32_t>(from), static_cast<uint32_t>(offset_));
  for (const Opener &opener : kOpeners) {
    auto counts = [&](size_t at) {
      return opens(from + static_cast<int32_t>(at), static_cast<int32_t>(opener.text.size()));
    };
    // An open comment has no closer behind it, and shares no unit with one, as in /*/.
    size_t closer = opener.closer.empty() ? std::u16string::npos : before.rfind(opener.closer);
    auto open = [&](size_t at) {
      return at != std::u16string::npos && (closer == std::u16string::npos || closer < at + opener.text.size());
    };
    size_t at = before.rfind(opener.text);
    // What looks like an opener can be a path such as src/*, so one before it may count.
    while (!opener.closer.empty() && open(at) && !counts(at)) {
      at = at == 0 ? std::u16string::npos : before.rfind(opener.text, at - 1);
    }
    if (!open(at) || !counts(at)) continue;
    // A closed string has the color of one, and so has an opener inside another comment or string.
    int32_t style = styles_around(*snapshot_, injected_, from + static_cast<int32_t>(at))[1];
    if (style_quotes(style) == Inside::kCode) return opener.inside;
  }
  return Inside::kCode;
}

TSStateId Place::state(int32_t back) const {
  int32_t start = injected_ ? injected_->start : 0;
  TSStateId state = kLost;
  if (!empty_ || back > 0) {
    int32_t offset = offset_ - back;
    if (offset < start) return kLost;
    TSNode token = node_at(offset);
    if (ts_node_child_count(token) > 0 || start_of(token) != offset) return kLost;
    state = ts_node_parse_state(token);
  } else {
    int32_t end = offset_;
    while (end > start && unicode::is_white_space(snapshot_->text->unit_at(static_cast<uint32_t>(end - 1)))) end--;
    if (end == start) return kStart;
    TSNode token = node_at(end - 1);
    if (ts_node_child_count(token) > 0 || end_of(token) != end) return kLost;
    state = ts_node_next_parse_state(token);
  }
  return state == kNone ? kLost : state;
}

std::vector<bool> accepted_symbols(const TSLanguage *language, TSStateId state) {
  std::unique_ptr<TSLookaheadIterator, decltype(&ts_lookahead_iterator_delete)> next(
      state == kLost ? nullptr : ts_lookahead_iterator_new(language, state), ts_lookahead_iterator_delete);
  if (!next) return {};
  std::vector<bool> out(ts_language_symbol_count(language));
  while (ts_lookahead_iterator_next(next.get())) out[ts_lookahead_iterator_current_symbol(next.get())] = true;
  return out;
}

}  // namespace codepad
