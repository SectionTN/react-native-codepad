// A C++ port of lua/nvim-treesitter/indent.lua at e289100, Apache-2.0, in LICENSE-nvim-treesitter.
#include "indent_query.hpp"

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <initializer_list>
#include <string>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "indent_triggers.hpp"
#include "tree.hpp"
#include "unicode.hpp"

namespace codepad::indent {
namespace {

enum Capture { kAuto, kBegin, kEnd, kDedent, kBranch, kIgnore, kAlign, kZero, kCaptureCount };

constexpr const char *kCaptureNames[] = {"indent.auto",   "indent.begin",  "indent.end",   "indent.dedent",
                                         "indent.branch", "indent.ignore", "indent.align", "indent.zero"};

using Properties = std::unordered_map<std::string, std::string>;

// Captured node to the last pattern that captured it, per capture name, as nvim's get_indents.
struct Captures {
  const CompiledQuery &query;
  std::unordered_map<const void *, uint32_t> of[kCaptureCount];
  bool has(Capture c, TSNode n) const { return of[c].count(n.id) > 0; }
  const Properties *settings(Capture c, TSNode n) const {
    auto it = of[c].find(n.id);
    return it == of[c].end() ? nullptr : &query.settings(it->second);
  }
};

bool blank(char16_t c) { return c == u' ' || c == u'\t' || c == u'\f' || c == u'\v' || c == u'\r'; }

// Units of leading whitespace, nvim's get_indentcols_at_line.
uint32_t leading(const std::u16string &line) {
  uint32_t n = 0;
  while (n < line.size() && blank(line[n])) n++;
  return n;
}

std::u16string line_text(const Document &doc, int32_t line) {
  uint32_t start = doc.line_start(line);
  return doc.text(start, start + doc.line_length(line));
}

std::u16string trim(const std::u16string &s) {
  size_t a = 0;
  size_t b = s.size();
  while (a < b && blank(s[a])) a++;
  while (b > a && blank(s[b - 1])) b--;
  return s.substr(a, b - a);
}

struct Context {
  const Document &doc;
  TSNode root;
  int32_t row(uint32_t byte) const { return doc.line_at(static_cast<uint32_t>(units(byte))); }
  int32_t col(uint32_t byte) const {
    auto offset = static_cast<uint32_t>(units(byte));
    return static_cast<int32_t>(offset - doc.line_start(doc.line_at(offset)));
  }
  // nvim's root:descendant_for_range(row, col, row, col + 1).
  TSNode at(int32_t line, uint32_t col) const {
    uint32_t offset = doc.line_start(line) + col;
    return ts_node_descendant_for_byte_range(root, bytes(offset), bytes(offset + 1));
  }
};

// nvim's find_delimiter: the first child of that type, and whether only whitespace and delimiter characters follow
// it on its line.
std::pair<TSNode, bool> find_delimiter(const Context &cx, TSNode node, const std::string &delimiter) {
  uint32_t count = ts_node_child_count(node);
  for (uint32_t i = 0; i < count; i++) {
    TSNode child = ts_node_child(node, i);
    if (delimiter != ts_node_type(child)) continue;
    int32_t row = cx.row(ts_node_start_byte(child));
    std::u16string line = line_text(cx.doc, row);
    uint32_t end = ts_node_end_byte(child);
    size_t from = cx.row(end) == row ? static_cast<size_t>(cx.col(end)) : line.size();
    bool last = true;
    for (size_t k = from; k < line.size() && last; k++) {
      char16_t c = line[k];
      last = unicode::is_white_space(c) || (c < 0x80 && delimiter.find(static_cast<char>(c)) != std::string::npos);
    }
    return {child, last};
  }
  return {TSNode{}, false};
}

bool is_null(TSNode n) { return ts_node_is_null(n); }

// Closing brackets and words of line, past its first token, that end code opened on a line above.
int32_t closed_on(const Context &cx, int32_t line) {
  std::u16string text = line_text(cx.doc, line);
  int32_t count = 0;
  for (uint32_t col = leading(text) + 1; col < text.size(); col++) {
    TSNode token = cx.at(line, col);
    if (is_null(token) || cx.col(ts_node_start_byte(token)) != static_cast<int32_t>(col)) continue;
    TSNode block = ts_node_parent(token);
    if (is_null(block) || ts_node_is_named(token) || ts_node_child_count(token) > 0) continue;
    TSNode last = ts_node_child(block, ts_node_child_count(block) - 1);
    if (last.id == token.id && cx.row(ts_node_start_byte(block)) < line) count++;
  }
  return count;
}

// The nodes from the root down to node, empty for a null node. Tree-sitter finds a parent by coming down from the root
// again, so asking for each one costs the square of the depth.
std::vector<TSNode> path_to(TSNode root, TSNode node) {
  std::vector<TSNode> path;
  if (is_null(node)) return path;
  for (TSNode at = root; !is_null(at); at = ts_node_child_with_descendant(at, node)) {
    path.push_back(at);
    if (ts_node_eq(at, node)) break;
  }
  return path;
}

constexpr size_t kEndedRows = 64;
constexpr int32_t kSampledLines = 100;
constexpr uint32_t kScannedUnits = 200000;

// A line that goes on with the expression above it, as a chained call or the ? of a condition does.
bool starts_with_operator(std::u16string_view line) {
  if (line.substr(0, 2) == u"..") return false;
  for (std::u16string_view start : {u".", u"->", u"?", u": ", u"&&", u"||", u"| ", u"+ "}) {
    if (line.substr(0, start.size()) == start) return true;
  }
  return false;
}

// Grammars let a comment stand anywhere, which tree-sitter calls an extra. It marks the code it cannot read as one too.
bool is_comment(TSNode node) { return ts_node_is_extra(node) && !ts_node_is_error(node); }

// True when line is inside a comment or a string, whatever the query says about it.
bool in_text(const Context &cx, int32_t line) {
  TSNode node = cx.at(line, 0);
  if (is_null(node) || !ts_node_is_named(node) || cx.row(ts_node_start_byte(node)) >= line) return false;
  if (static_cast<uint32_t>(units(ts_node_end_byte(node))) <= cx.doc.line_start(line)) return false;
  // Two string literals in a row are one node, with room for code between them.
  if (ts_node_child_count(node) > 0 && ts_node_is_named(ts_node_child(node, 0))) return false;
  const char *type = ts_node_type(node);
  return is_comment(node) || std::strstr(type, "comment") != nullptr || std::strstr(type, "string") != nullptr;
}

// How far up a line looks for the ones it depends on, so a key never reads a whole file.
constexpr int32_t kLinesUp = 1000;

// -1 when every line above is blank.
int32_t previous_text_line(const Document &doc, int32_t line) {
  for (int32_t above = line - 1; above >= std::max(line - kLinesUp, 0); above--) {
    if (!trim(line_text(doc, above)).empty()) return above;
  }
  return -1;
}

// True when the operand at offset goes on from code above it, an open bracket, an equals sign or a comma, and does not
// start a statement.
bool goes_on_from_above(const Document &doc, uint32_t offset) {
  int32_t row = doc.line_at(offset);
  int32_t above = previous_text_line(doc, row);
  if (above < 0) return false;
  std::u16string line = trim(line_text(doc, above));
  return std::u16string_view(u"([=,?:>&|+").find(line.back()) != std::u16string_view::npos;
}

// The usual step of the lines from first to last, counted only behind a line that opens something, so aligned lines are out.
int32_t usual_step(const Document &doc, int32_t first, int32_t last, int32_t tab) {
  int32_t steps[9] = {};
  int32_t opened = -1;
  for (int32_t l = first; l <= last; l++) {
    std::u16string text = line_text(doc, l);
    uint32_t lead = leading(text);
    // The star of a comment stands one space in.
    if (lead == text.size() || text[lead] == u'*') continue;
    if (text[0] == u'\t') return tab;
    int32_t step = opened < 0 ? 0 : static_cast<int32_t>(lead) - opened;
    if (step > 1 && step < 9) steps[step]++;
    char16_t end = text[text.find_last_not_of(u" \t\r")];
    opened = std::u16string_view(u"{([:>)").find(end) != std::u16string_view::npos ? static_cast<int32_t>(lead) : -1;
  }
  int32_t best = tab < 9 ? tab : 0;
  for (int32_t step = 2; step < std::min(tab, 9); step++) {
    if (steps[step] > 1 && steps[step] > steps[best]) best = step;
  }
  return best == 0 ? tab : best;
}

// Around row, where nothing above row is less deep.
int32_t usual_step(const Context &cx, int32_t row, int32_t tab) {
  return usual_step(cx.doc, std::max(row - kSampledLines, cx.row(ts_node_start_byte(cx.root))),
                    std::min(row + kSampledLines, cx.row(ts_node_end_byte(cx.root))), tab);
}

// The tabs or spaces line starts with. Empty on a blank line.
std::u16string lead_of(const Document &doc, int32_t line) {
  std::u16string text = line_text(doc, line);
  size_t n = 0;
  while (n < text.size() && (text[n] == u' ' || text[n] == u'\t')) n++;
  return n < text.size() ? text.substr(0, n) : std::u16string();
}

// Whether the lines around line are indented with tabs. With tree, lines inside strings and comments do not count.
bool tabs_around(const TSTree *tree, const Document &doc, int32_t line, const Settings &settings) {
  bool tabs = !settings.insert_spaces;
  int32_t top = std::max(line - kLinesUp, 0);
  int32_t bottom = std::min(line + kLinesUp, doc.line_count() - 1);
  bool found = false;
  auto style = [&](int32_t l) {
    std::u16string own = lead_of(doc, l);
    // One space is how a comment aligns its lines, not an indent.
    if (own.empty() || own == u" " || (own.back() == u' ' && doc.unit_at(doc.line_start(l) + static_cast<uint32_t>(own.size())) == u'*')) return false;
    if (tree && in_text(Context{doc, ts_tree_root_node(tree)}, l)) return false;
    tabs = own[0] == u'\t';
    return true;
  };
  for (int32_t l = line - 1; l >= top && !found; l--) found = style(l);
  for (int32_t l = line + 1; l <= bottom && !found; l++) found = style(l);
  return tabs;
}

bool starts_its_line(const Context &cx, TSNode node) {
  uint32_t start = ts_node_start_byte(node);
  return cx.col(start) == static_cast<int32_t>(leading(line_text(cx.doc, cx.row(start))));
}

// The path to the last thing on line that is not a space, or a comma for an item of a list. Empty on a blank line.
std::vector<TSNode> path_to_end(const Context &cx, int32_t line, bool item = false) {
  std::u16string text = line_text(cx.doc, line);
  size_t n = text.size();
  while (n > 0 && (blank(text[n - 1]) || (item && text[n - 1] == u','))) n--;
  return n == 0 ? std::vector<TSNode>() : path_to(cx.root, cx.at(line, static_cast<uint32_t>(n - 1)));
}

// The lines above line where the statements and blocks that end with it start, the widest first.
std::vector<int32_t> ended_on(const Context &cx, int32_t line) {
  std::vector<TSNode> path = path_to_end(cx, line, true);
  std::vector<int32_t> rows;
  if (path.empty()) return rows;
  uint32_t end = ts_node_end_byte(path.back());
  bool comma = trim(line_text(cx.doc, line)).back() == u',';
  for (size_t i = 1; i < path.size() && rows.size() < kEndedRows; i++) {
    if (ts_node_end_byte(path[i]) != end || ts_node_is_error(path[i])) continue;
    // A missing brace takes no room, so a block with no end yet stops here too, with one more child.
    if (i + 1 < path.size() && !ts_node_eq(ts_node_child(path[i], ts_node_child_count(path[i]) - 1), path[i + 1])) continue;
    // The comma belongs to a list the grammar can read, with this as its item.
    TSNode next = comma ? ts_node_next_sibling(path[i]) : TSNode{};
    if (comma && (is_null(next) || std::strcmp(ts_node_type(next), ",") != 0 || ts_node_is_error(path[i - 1]))) continue;
    int32_t row = cx.row(ts_node_start_byte(path[i]));
    if (row < line && starts_its_line(cx, path[i]) && (rows.empty() || rows.back() != row)) rows.push_back(row);
  }
  return rows;
}

// The line where the declaration whose body opens at the end of line starts, when it starts higher: a class above its
// extends, a method above its throws. Else -1.
int32_t header_of(const Context &cx, int32_t line) {
  std::u16string text = trim(line_text(cx.doc, line));
  if (text.size() < 2 || text.back() != u'{' || starts_with_operator(text)) return -1;
  char16_t before = trim(text.substr(0, text.size() - 1)).back();
  if (!unicode::is_word_unit(before) && std::u16string_view(u")>]").find(before) == std::u16string_view::npos) return -1;
  std::vector<TSNode> path = path_to_end(cx, line);
  if (path.size() < 3 || std::strcmp(ts_node_type(path.back()), "{") != 0) return -1;
  uint32_t open = ts_node_start_byte(path.back());
  for (size_t i = path.size() - 1; i-- > 1;) {
    if (ts_node_start_byte(path[i]) == open) continue;
    std::u16string first = line_text(cx.doc, cx.row(ts_node_start_byte(path[i])));
    char16_t c = first[static_cast<size_t>(cx.col(ts_node_start_byte(path[i])))];
    if (std::u16string_view(u"([{").find(c) != std::u16string_view::npos) return -1;
    int32_t row = cx.row(ts_node_start_byte(path[i]));
    return row < line ? row : -1;
  }
  return -1;
}

bool starts_case(const Document &doc, int32_t line) {
  std::u16string text = trim(line_text(doc, line));
  for (std::u16string_view word : {u"case", u"default"}) {
    if (text.compare(0, word.size(), word) == 0 && (text.size() == word.size() || !unicode::is_word_unit(text[word.size()]))) return true;
  }
  return false;
}

// What the first token of a line belongs to.
struct Block {
  // The line where the block it ends or goes on with starts, else -1.
  int32_t row = -1;
  // It is the last thing in that block.
  bool closes = false;
  // The block starts with a bracket, so what is in it is a value or a statement of its own.
  bool bracketed = false;
  // The line of the last case or branch before it in the block, else -1.
  int32_t before = -1;
};

Block block_of(const Context &cx, int32_t line) {
  std::vector<TSNode> path = path_to(cx.root, cx.at(line, leading(line_text(cx.doc, line))));
  for (size_t i = path.size(); i-- > 1;) {
    int32_t row = cx.row(ts_node_start_byte(path[i]));
    if (row >= line) continue;
    if (i + 1 >= path.size()) return {};
    Block block{row};
    block.closes = ts_node_eq(ts_node_child(path[i], ts_node_child_count(path[i]) - 1), path[i + 1]);
    std::u16string first = cx.doc.text(static_cast<uint32_t>(units(ts_node_start_byte(path[i]))), static_cast<uint32_t>(units(ts_node_start_byte(path[i]))) + 1);
    block.bracketed = !first.empty() && std::u16string_view(u"([{").find(first[0]) != std::u16string_view::npos;
    TSNode sibling = ts_node_prev_named_sibling(path[i + 1]);
    if (!is_null(sibling) && std::strcmp(ts_node_type(sibling), ts_node_type(path[i + 1])) == 0 && starts_its_line(cx, sibling)) {
      block.before = cx.row(ts_node_start_byte(sibling));
    }
    return block;
  }
  return {};
}

// A statement after which the block ends, for a language with nothing else to say so.
bool jumps(std::u16string_view line) {
  for (std::u16string_view word : {u"return", u"break", u"continue", u"raise", u"throw", u"goto"}) {
    if (line.substr(0, word.size()) == word && (line.size() == word.size() || !unicode::is_word_unit(line[word.size()]))) return true;
  }
  return false;
}

// True when line ends a value that started higher, or is the body of an if without braces, in a language where the end of
// the line is the end of a statement. A block of Python ends with its last statement too, but only the author knows that.
bool ends_expression(const Context &cx, int32_t line) {
  std::vector<TSNode> path = path_to_end(cx, line);
  if (path.empty()) return false;
  uint32_t start = bytes(cx.doc.line_start(line) + leading(line_text(cx.doc, line)));
  uint32_t end = ts_node_end_byte(path.back());
  for (size_t i = 1; i < path.size(); i++) {
    if (ts_node_start_byte(path[i]) != start || ts_node_end_byte(path[i]) != end) continue;
    if (ts_node_has_error(path[i - 1])) return false;
    std::string_view type = ts_node_type(path[i]);
    std::string_view parent = ts_node_type(path[i - 1]);
    auto holds = [](std::string_view name, std::initializer_list<const char *> words) {
      return std::any_of(words.begin(), words.end(), [name](const char *word) { return name.find(word) != std::string_view::npos; });
    };
    if (holds(type, {"block", "body", "suite"})) return false;
    if (holds(type, {"statement"})) return holds(parent, {"if_", "else_", "for_", "while_"});
    return holds(type, {"expression"}) && holds(parent, {"declarator"});
  }
  return false;
}

// True when line ends with the brace of a block of statements, not of a dict or an object.
bool ends_block(const Context &cx, int32_t line) {
  std::vector<TSNode> path = path_to_end(cx, line);
  if (path.size() < 2 || std::strcmp(ts_node_type(path.back()), "}") != 0) return false;
  std::string_view type = ts_node_type(path[path.size() - 2]);
  for (std::string_view word : {"block", "body", "compound", "statement", "declaration"}) {
    if (type.find(word) != std::string_view::npos) return true;
  }
  return false;
}

// True when line is a whole statement with its body after a colon, class A(B): pass in Python.
bool one_line(const Context &cx, int32_t line) {
  std::u16string text = line_text(cx.doc, line);
  size_t colon = text.find(u": ");
  if (colon == std::u16string::npos || trim(text.substr(colon + 1)).empty()) return false;
  if (std::u16string_view(u"{([:,=").find(trim(text).back()) != std::u16string_view::npos) return false;
  if (starts_case(cx.doc, line)) return true;
  std::vector<TSNode> path = path_to_end(cx, line);
  if (path.empty()) return false;
  uint32_t start = bytes(cx.doc.line_start(line) + leading(text));
  uint32_t end = ts_node_end_byte(path.back());
  return std::any_of(path.begin() + 1, path.end(), [&](TSNode node) {
    if (ts_node_start_byte(node) != start || ts_node_end_byte(node) != end || ts_node_has_error(node)) return false;
    std::string_view type = ts_node_type(node);
    return type.find("statement") != std::string_view::npos || type.find("definition") != std::string_view::npos || type.find("entry") != std::string_view::npos || type.find("clause") != std::string_view::npos;
  });
}

// True for a line of a block comment, which may have no end yet and then parses as code.
bool comment_line(std::u16string_view line) {
  if (line.find(u"*/") != std::u16string_view::npos) return false;
  if (line.substr(0, 2) == u"/*") return true;
  return line[0] == u'*' && line.back() != u'{' && (line.size() == 1 || line[1] == u' ' || line[1] == u'*');
}

constexpr size_t kDeepest = 2000;
constexpr uint32_t kLongestLine = 10000;

// Columns text takes from the line start, a tab reaching the next multiple of tab_size.
int32_t width(std::u16string_view text, int32_t tab_size) {
  int32_t columns = 0;
  for (char16_t c : text) columns += c == u'\t' ? tab_size - columns % tab_size : 1;
  return columns;
}

}  // namespace

int32_t measure(const Document &doc, int32_t line, int32_t tab_size) {
  std::u16string text = line_text(doc, line);
  size_t n = 0;
  while (n < text.size() && (text[n] == u' ' || text[n] == u'\t')) n++;
  return width(std::u16string_view(text).substr(0, n), tab_size);
}

// The nearest line above row that is less deep than indent, or -1.
int32_t less_deep(const Document &doc, int32_t row, int32_t indent, int32_t tab) {
  int32_t outer = previous_text_line(doc, row);
  while (outer >= 0 && measure(doc, outer, tab) >= indent) outer = row - outer < kLinesUp ? previous_text_line(doc, outer) : -1;
  return outer;
}

// The step to row, as deep as indent, from a less deep line. Only one under tab_size, or that every level of row has, is the file's.
int32_t step_to(const Context &cx, int32_t row, int32_t indent, const Result &at, int32_t tab) {
  int32_t outer = less_deep(cx.doc, row, indent, tab);
  if (outer < 0 || at.levels <= 0) return usual_step(cx, row, tab);
  int32_t step = indent - measure(cx.doc, outer, tab);
  int32_t inside = indent - (at.columns - at.levels * tab);
  return step < tab || step * at.levels == inside ? step : tab;
}

// The brackets line leaves open, past the closers it starts with, or -1 when it closes one opened above it.
int32_t left_open(std::u16string_view line) {
  constexpr std::u16string_view openers = u"([{", closers = u")]}";
  size_t i = line.find_first_not_of(closers);
  int32_t depth = 0;
  char16_t quote = 0;
  for (; i < line.size(); i++) {
    char16_t c = line[i];
    if (quote) {
      if (c == u'\\') i++;
      else if (c == quote) quote = 0;
    } else if (c == u'"' || c == u'\'' || c == u'`') {
      quote = c;
    } else if (openers.find(c) != std::u16string_view::npos) {
      depth++;
    } else if (closers.find(c) != std::u16string_view::npos && --depth < 0) {
      return -1;
    }
  }
  return depth;
}

bool closes_above(std::u16string_view line) { return left_open(line) < 0; }

// True when line ends with an open bracket and closes nothing opened above it. The next line is then one level in from
// it, whatever the grammar counts.
bool opens_level(std::u16string_view line) {
  return !line.empty() && std::u16string_view(u"([{").find(line.back()) != std::u16string_view::npos &&
         !closes_above(line);
}

// True when the next line goes under this one: it starts with an operator, as a chained call or the ? of a condition
// does, or it is an attribute of what comes next. One that ends, or opens or closes something, or waits for a value,
// says nothing.
bool goes_on(const std::u16string &line) {
  if (line.empty() || std::u16string_view(u";,:{([=").find(line.back()) != std::u16string_view::npos) return false;
  if (line.size() > 1 && line.back() == u'>' && line[line.size() - 2] == u'=') return false;
  return !closes_above(line) && (starts_with_operator(line) || line[0] == u'@' || line.compare(0, 2, u"#[") == 0);
}

// True when the last three quotes above line opened a string that nothing closed yet, a docstring being typed.
bool in_open_quotes(const Document &doc, int32_t line) {
  int32_t first = line;
  while (first > 0 && line - first < kLinesUp && doc.line_start(line) - doc.line_start(first - 1) < kScannedUnits) first--;
  char16_t open = 0;
  for (int32_t l = first; l < line; l++) {
    std::u16string text = line_text(doc, l);
    for (size_t i = 0; i + 2 < text.size(); i++) {
      char16_t c = text[i];
      if ((c != u'"' && c != u'\'') || text[i + 1] != c || text[i + 2] != c || (open && open != c)) continue;
      open = open ? 0 : c;
      i += 2;
    }
  }
  return open != 0;
}

bool starts_with_token(const TSTree *tree, const Document &doc, int32_t line, uint32_t length) {
  uint32_t start = leading(line_text(doc, line));
  TSNode token = Context{doc, ts_tree_root_node(tree)}.at(line, start);
  uint32_t from = bytes(doc.line_start(line) + start);
  return !is_null(token) && ts_node_start_byte(token) >= from && ts_node_end_byte(token) <= from + bytes(length);
}

std::optional<int32_t> line_indent(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
                                   const Settings &settings, std::optional<int32_t> above_indent, Limit *limit) {
  int32_t tab = settings.tab_size;
  Context cx{doc, ts_tree_root_node(tree)};
  if (in_text(cx, line) || (ts_node_has_error(cx.root) && in_open_quotes(doc, line))) return std::nullopt;
  auto levels = [&](int32_t row) { return compute(language, tree, doc, row, tab, tab, limit); };
  Result target = levels(line);
  if (target.kind == Result::Kind::Keep) return std::nullopt;
  int32_t above = previous_text_line(doc, line);
  int32_t own = above < 0 ? 0 : measure(doc, above, tab);
  std::u16string text = trim(line_text(doc, line));
  std::u16string before = above < 0 ? std::u16string() : trim(line_text(doc, above));
  if (above >= 0 && text.empty() && comment_line(before)) return above_indent ? *above_indent : own;
  bool opens = above >= 0 && text.empty() && opens_level(before);
  // Enter goes back only after something that ended. A list goes on after its comma, and code with no end yet, a call in
  // Python or an element in an open one, says nothing of what comes next.
  bool closers = !before.empty() && std::u16string_view(u")]}").find(before[0]) != std::u16string_view::npos;
  bool comment_end = before.size() > 1 && before.compare(before.size() - 2, 2, u"*/") == 0;
  bool ended = above < 0 || !text.empty() || closers || comment_end || target.ended || before.back() == u';' || ends_block(cx, above) ||
               jumps(before) || closes_above(before) || (before.back() == u',' ? !ended_on(cx, above).empty() : ends_expression(cx, above));
  // Python's def ends with its last statement too, but only a semicolon, the brace of a block, a return or the query says
  // that it is over. Without one, the next line goes no further left than the statement that ended.
  std::vector<int32_t> rows = above >= 0 && text.empty() && !opens && ended && !above_indent ? ended_on(cx, above) : std::vector<int32_t>();
  bool over = rows.empty() || target.ended || jumps(before) || before.back() == u';' || ends_block(cx, above) ||
              jumps(trim(line_text(doc, rows.back())));
  if (!over) rows = {rows.back()};
  int32_t floor = over ? 0 : measure(doc, rows.back(), tab);
  auto at_least = [&](int32_t columns) {
    return std::max(columns, ended ? floor : above_indent ? *above_indent : own);
  };
  if (target.kind == Result::Kind::Absolute) return at_least(std::max(target.columns, 0));
  auto unit_at = [&](int32_t row, const Result &at) { return step_to(cx, row, measure(doc, row, tab), at, tab); };

  char16_t head = text.empty() ? u'\0' : text[0];
  bool bracket = head == u')' || head == u']' || head == u'}';
  // The word itself, not a method with its name.
  TSNode word = cx.at(line, leading(line_text(doc, line)));
  bool label = starts_case(doc, line) && !is_null(word) && !ts_node_is_named(word);
  // A bracket the grammar reads as text, in a script or a style with no end yet, closes nothing it knows of.
  if (bracket && (is_null(word) || ts_node_type(word)[0] != static_cast<char>(head))) return std::nullopt;
  if (target.branch || bracket || label) {
    // A closer goes under the line that opens its block, and a branch such as else under the line its statement starts
    // on, when the grammar counts the same levels for both. A case goes under the case before it.
    Block block = block_of(cx, line);
    // An opener moves its line only as the body of a statement, a brace on a line of its own.
    bool opener = head == u'(' || head == u'[' || head == u'{';
    if (opener && (head != u'{' || block.bracketed)) return above_indent ? *above_indent : measure(doc, line, tab);
    // In code with no end yet a word may be the last thing read without closing anything.
    block.closes = block.closes && (bracket || head == u'<');
    Result from = block.row < 0 ? Result{} : levels(block.row);
    if (from.kind == Result::Kind::Relative) {
      int32_t step = std::min(target.levels - from.levels, 0);
      if (int32_t header = block.closes ? header_of(cx, block.row) : -1; header >= 0) return measure(doc, header, tab);
      if (block.closes || (target.levels == from.levels && !(label && block.before >= 0))) {
        return std::max(measure(doc, block.row, tab) + step * unit_at(block.row, from), 0);
      }
      if (block.before >= 0) return measure(doc, block.before, tab);
    }
  }

  // A comment that ends the line above opens and goes on with nothing.
  std::vector<TSNode> end = above < 0 ? std::vector<TSNode>() : path_to_end(cx, above);
  bool comment = std::any_of(end.begin(), end.end(), is_comment);
  bool under = above >= 0 && text.empty() && !comment;
  opens = opens && under;
  if (under) {
    if (int32_t header = header_of(cx, above); header >= 0) {
      return measure(doc, header, tab) + unit_at(header, levels(header));
    }
    if (!opens && goes_on(before)) return above_indent ? *above_indent : own;
    // After the closers of a chained call, more calls may follow, until a semicolon.
    if (std::u16string_view(u")]}").find(before[0]) != std::u16string_view::npos && before.back() != u';' && before.back() != u',') {
      int32_t opener = block_of(cx, above).row;
      if (opener >= 0 && starts_with_operator(trim(line_text(doc, opener)))) return measure(doc, opener, tab);
    }
  }
  Result reference = above < 0 ? Result{} : levels(above);
  if (opens) {
    reference.levels = std::max(reference.levels, 0);
    target.levels = reference.levels + 1;
  } else if (reference.kind != Result::Kind::Relative) {
    // Vim keeps the line for a negative answer.
    return target.columns < 0 ? std::nullopt : std::optional(at_least(target.columns));
  }
  // After a return, the last line of the text, Neovim goes back to column 0 however deep the return was. It ends one
  // block, and each closer after it on its line one more.
  if (target.outside && reference.levels > 1) {
    target.levels = std::max(target.levels, reference.levels - 1 - closed_on(cx, above));
  }
  closers = closers || reference.branch;
  ended = ended || closers;
  if (under && !opens && !ended) target.levels = std::max(target.levels, reference.levels);
  // What ended may start higher, and that line shows where its level is. The last line of a chained call says nothing:
  // the grammar counts it one level in, wherever it was typed.
  if (under && !opens && ended && !above_indent) {
    for (int32_t row : rows) {
      Result start = levels(row);
      if (start.kind != Result::Kind::Relative || start.levels != target.levels) continue;
      // The statements under a case end with the last of them, and the next one goes with them.
      bool in_case = row == rows.front() && (before.back() == u'}' || before.back() == u';') && starts_case(doc, row);
      if (!in_case) return measure(doc, row, tab);
      target.levels++;
    }
    // Nothing of an open block ended, whatever the grammar makes of it, and nothing goes left of a closer.
    if ((rows.empty() || closers) && !jumps(before)) target.levels = std::max(target.levels, reference.levels);
  }
  // A line opens one level at most, however low the one above it counts, as a Rust where does. Under a closer alone, a
  // statement that ended or an item of a list it opens none.
  bool tag = before.compare(0, 2, u"</") == 0 && before.back() == u'>' && before.find(u'<', 1) == std::u16string::npos;
  bool done = !before.empty() && before.back() == u';' && ts_node_has_error(cx.root) && !starts_case(doc, above);
  bool item = !before.empty() && before.back() == u',' && left_open(before) == 0;
  int32_t most = under && (tag || done || item || one_line(cx, above) || before.find_first_not_of(u")]}") == std::u16string::npos) ? 0 : 1;
  int32_t step = std::min(target.levels - reference.levels, most);
  return std::max((above_indent ? *above_indent : own) + step * unit_at(above, reference), floor);
}

bool enclosed(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line) {
  Context cx{doc, ts_tree_root_node(tree)};
  uint32_t start = bytes(doc.line_start(line));
  for (TSNode node : path_to(cx.root, cx.at(line, 0))) {
    uint32_t count = ts_node_child_count(node);
    if (count == 0) continue;
    TSNode last = ts_node_child(node, count - 1);
    if (ts_node_start_byte(last) < start) continue;
    const char *type = ts_node_type(last);
    for (const char *tag : {"end_tag", "jsx_closing_element", "ETag"}) {
      if (std::strcmp(type, tag) == 0) return true;
    }
    if (ts_node_child_count(last) > 0) continue;
    std::u16string text = doc.text(static_cast<uint32_t>(units(ts_node_start_byte(last))),
                                   static_cast<uint32_t>(units(ts_node_end_byte(last))));
    for (const triggers::Pair &p : language.indent_tokens.pairs) {
      if (triggers::same(text, p.close, p.ignore_case)) return true;
    }
  }
  return false;
}

int32_t shallower_side(const Document &doc, int32_t line, int32_t tab_size) {
  int32_t above = previous_text_line(doc, line);
  int32_t below = line;
  int32_t last = std::min(line + kLinesUp, doc.line_count() - 1);
  while (below <= last && trim(line_text(doc, below)).empty()) below++;
  auto indent = [&](int32_t l) {
    // The star of a comment stands one space in from where the comment starts.
    bool star = trim(line_text(doc, l))[0] == u'*';
    return std::max(measure(doc, l, tab_size) - (star ? 1 : 0), 0);
  };
  return above < 0 || below > last ? 0 : std::min(indent(above), indent(below));
}

std::u16string whitespace(const TSTree *tree, const Document &doc, int32_t line, int32_t columns, const Settings &settings) {
  bool tabs = tabs_around(tree, doc, line, settings);
  int32_t above = previous_text_line(doc, line);
  std::u16string out;
  int32_t wide = 0;
  if (above >= 0) {
    for (char16_t c : lead_of(doc, above)) {
      int32_t next = wide + (c == u'\t' ? settings.tab_size - wide % settings.tab_size : 1);
      if (next > columns) break;
      out += c;
      wide = next;
    }
  }
  while (tabs && wide + settings.tab_size - wide % settings.tab_size <= columns) {
    out += u'\t';
    wide += settings.tab_size - wide % settings.tab_size;
  }
  return out + std::u16string(static_cast<size_t>(std::max(columns - wide, 0)), u' ');
}

std::u16string unit(const cp_language *language, const TSTree *tree, const Document &doc, int32_t line, std::u16string_view own,
                    const Settings &settings, Limit *limit) {
  if (own.empty() ? tabs_around(tree, doc, line, settings) : own.back() == u'\t') return u"\t";
  int32_t tab = settings.tab_size;
  int32_t indent = width(own, tab);
  int32_t step = 0;
  if (language && tree) {
    Context cx{doc, ts_tree_root_node(tree)};
    step = step_to(cx, line, indent, compute(*language, tree, doc, line, tab, tab, limit), tab);
  } else {
    int32_t outer = less_deep(doc, line, indent, tab);
    step = outer < 0 ? tab : indent - measure(doc, outer, tab);
    if (step >= tab) step = usual_step(doc, std::max(line - kSampledLines, 0), std::min(line + kSampledLines, doc.line_count() - 1), tab);
  }
  return std::u16string(static_cast<size_t>(step), u' ');
}

Result compute(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
               int32_t unit_columns, int32_t tab_size, Limit *limit) {
  const CompiledQuery *query = language.indents.get();
  if (!query || !tree || (limit && limit->over)) return {};
  Context cx{doc, ts_tree_root_node(tree)};
  int32_t reference = previous_text_line(doc, line);

  // A minified line holds too much for a key to read.
  if (doc.line_length(line) > kLongestLine || (reference >= 0 && doc.line_length(reference) > kLongestLine)) return {};
  // No code is this deep, and the query would read every node on the way.
  if (path_to(cx.root, cx.at(reference >= 0 ? reference : line, 0)).size() > kDeepest) return {};

  // One query pass over the reference line through the target line: every ancestor of the walk meets it.
  Captures q{*query, {}};
  int32_t indices[kCaptureCount];
  for (int k = 0; k < kCaptureCount; k++) indices[k] = query->capture_index(kCaptureNames[k]);
  uint32_t from = bytes(doc.line_start(reference >= 0 ? reference : line));
  uint32_t to = std::max(bytes(std::min(doc.line_end(line) + 1, doc.length())), from + bytes(1));
  Cursor cursor(ts_query_cursor_new());
  ts_query_cursor_set_byte_range(cursor.get(), from, to);
  // An unclosed bracket on each of a thousand lines makes one node with thousands of children, and a query reads them all.
  TSQueryCursorOptions options{limit, [](TSQueryCursorState *state) {
                                 auto *l = static_cast<Limit *>(state->payload);
                                 l->over = l->over || std::chrono::steady_clock::now() >= l->end;
                                 return l->over;
                               }};
  auto start = [&] { ts_query_cursor_exec_with_options(cursor.get(), query->query(), cx.root, limit ? &options : nullptr); };
  start();
  TextView view{doc.view().get(), 0};
  TSQueryMatch match;
  uint32_t which = 0;
  // Capture by capture, predicates read once at a match's first one, as Neovim's iter_captures: the queries rely on
  // captures of matches that never complete, such as an if without braces inside another in C.
  std::unordered_set<uint32_t> accepted;
  while (ts_query_cursor_next_capture(cursor.get(), &match, &which)) {
    if (accepted.count(match.id) == 0) {
      if (!query->matches(match, view)) {
        ts_query_cursor_remove_match(cursor.get(), match.id);
        continue;
      }
      accepted.insert(match.id);
    }
    const TSQueryCapture &capture = match.captures[which];
    for (int k = 0; k < kCaptureCount; k++) {
      if (static_cast<int32_t>(capture.index) == indices[k]) q.of[k][capture.node.id] = match.pattern_index;
    }
  }
  // That walk skips a capture outside the lines, and an error node takes its align settings from a bracket which may
  // sit far above them.
  if (indices[kAlign] >= 0 && ts_node_has_error(cx.root)) {
    start();
    while (ts_query_cursor_next_match(cursor.get(), &match)) {
      for (uint16_t i = 0; i < match.capture_count; i++) {
        const TSQueryCapture &capture = match.captures[i];
        bool outside = ts_node_end_byte(capture.node) <= from || ts_node_start_byte(capture.node) >= to;
        if (!outside || static_cast<int32_t>(capture.index) != indices[kAlign]) continue;
        if (query->matches(match, view)) q.of[kAlign][capture.node.id] = match.pattern_index;
      }
    }
  }
  if (limit && limit->over) return {};

  // The line comes after everything in the text.
  bool outside = false;
  // The start node, as nvim picks it.
  TSNode node{};
  std::u16string target = line_text(doc, line);
  if (trim(target).empty()) {
    if (reference >= 0) {
      std::u16string previous = line_text(doc, reference);
      uint32_t indent_cols = leading(previous);
      std::u16string trimmed = trim(previous);
      node = cx.at(reference, indent_cols + static_cast<uint32_t>(trimmed.size()) - 1);
      if (!is_null(node) && std::strstr(ts_node_type(node), "comment") != nullptr) {
        TSNode first = cx.at(reference, indent_cols);
        if (!is_null(first) && first.id != node.id) {
          auto scol = static_cast<uint32_t>(cx.col(ts_node_start_byte(node)));
          std::u16string before = trim(trimmed.substr(0, scol > indent_cols ? scol - indent_cols : 0));
          if (!before.empty()) node = cx.at(reference, indent_cols + static_cast<uint32_t>(before.size()) - 1);
        }
      }
      if (!is_null(node) && q.has(kEnd, node)) {
        node = cx.at(line, leading(target));
        outside = is_null(node) || node.id == cx.root.id;
      }
    }
  } else {
    node = cx.at(line, leading(target));
  }

  int32_t indent = 0;
  int32_t levels = 0;
  uint32_t root_start = ts_node_start_byte(cx.root);
  // An injected tree starts at the indent of its first row.
  if (root_start != 0) indent = measure(doc, cx.row(root_start), tab_size);

  if (!is_null(node) && q.has(kZero, node)) return {Result::Kind::Absolute, 0, 0};

  std::vector<TSNode> path = path_to(cx.root, node);
  // The type of the expression whose operator ends the line above, or null.
  const char *operator_of = nullptr;
  if (reference >= 0) {
    std::u16string above = line_text(doc, reference);
    size_t end = above.find_last_not_of(u" \t\r");
    std::vector<TSNode> tail = path_to(cx.root, end == std::u16string::npos ? TSNode{} : cx.at(reference, static_cast<uint32_t>(end)));
    // An operator that joins two operands. After an equals sign or an arrow comes a value, one level in.
    bool joins = end != std::u16string::npos && std::u16string_view(u"&|+-*/%?").find(above[end]) != std::u16string_view::npos;
    if (joins && tail.size() > 1 && !ts_node_is_named(tail.back()) && ts_node_child_count(tail.back()) == 0 &&
        ts_node_child_count(tail[tail.size() - 2]) > 0 && ts_node_is_named(ts_node_child(tail[tail.size() - 2], 0))) {
      operator_of = ts_node_type(tail[tail.size() - 2]);
    }
  }
  bool branch = false;
  bool ended = false;
  std::unordered_set<int32_t> processed_rows;
  for (size_t depth = path.size(); depth-- > 0;) {
    node = path[depth];
    int32_t srow = cx.row(ts_node_start_byte(node));
    int32_t erow = cx.row(ts_node_end_byte(node));
    bool begin = q.has(kBegin, node);
    // A Rust doc comment takes its line break, so it ends where the next line starts. That line is not inside it.
    bool inside = srow < line && line <= erow && cx.doc.line_start(line) < static_cast<uint32_t>(units(ts_node_end_byte(node)));
    if (!begin && !q.has(kAlign, node) && q.has(kAuto, node) && inside) return {};
    // Neovim puts a line inside a string or a comment at column 0. That is the author's text, so it stays as it is.
    if (!begin && q.has(kIgnore, node) && inside) return {};

    bool processed = false;
    bool row_done = processed_rows.count(srow) > 0;
    bool dedent = !row_done && q.has(kDedent, node) && srow != line;
    if (dedent) {
      // It takes back a level its own statement adds. An if on one line with its body adds none, and Neovim still takes
      // one, so the line after an early return would leave the function.
      for (size_t up = depth; up-- > 0 && cx.row(ts_node_start_byte(path[up])) == srow;) {
        if (!q.has(kBegin, path[up])) continue;
        processed_rows.insert(srow);
        dedent = false;
        row_done = true;
        break;
      }
    }
    bool on_line = q.has(kBranch, node) && srow == line;
    branch = branch || on_line;
    ended = ended || dedent;
    if (!row_done && (on_line || dedent)) {
      indent -= unit_columns;
      levels--;
      processed = true;
    }
    bool should_process = !row_done;
    bool in_error = false;
    if (should_process) {
      in_error = depth > 0 && ts_node_has_error(path[depth - 1]);
    }
    // a && on a line of its own, inside brackets that opened above: the next operand goes under it, not one level in.
    if (should_process && begin && depth > 0 && operator_of && std::strcmp(ts_node_type(node), operator_of) == 0 &&
        srow != line && starts_its_line(cx, node) &&
        goes_on_from_above(doc, static_cast<uint32_t>(units(ts_node_start_byte(node))))) {
      processed_rows.insert(srow);
      continue;
    }
    const Properties *begin_settings = q.settings(kBegin, node);
    if (should_process && begin_settings &&
        (srow != erow || in_error || begin_settings->count("indent.immediate")) &&
        (srow != line || begin_settings->count("indent.start_at_same_line"))) {
      indent += unit_columns;
      levels++;
      processed = true;
    }
    if (in_error && !q.has(kAlign, node)) {
      // A child's align settings move up to the error node, as nvim does.
      uint32_t count = ts_node_child_count(node);
      for (uint32_t i = 0; i < count; i++) {
        TSNode child = ts_node_child(node, i);
        auto found = q.of[kAlign].find(child.id);
        if (found != q.of[kAlign].end()) {
          q.of[kAlign][node.id] = found->second;
          break;
        }
      }
    }
    const Properties *align = q.settings(kAlign, node);
    if (should_process && align && (srow != erow || in_error) && srow != line) {
      auto value = [align](const char *key) -> const std::string * {
        auto it = align->find(key);
        return it == align->end() ? nullptr : &it->second;
      };
      std::pair<TSNode, bool> open{node, false};
      std::pair<TSNode, bool> close{node, false};
      if (const std::string *d = value("indent.open_delimiter")) open = find_delimiter(cx, node, *d);
      if (const std::string *d = value("indent.close_delimiter")) close = find_delimiter(cx, node, *d);
      bool absolute = false;
      if (!is_null(open.first)) {
        int32_t open_row = cx.row(ts_node_start_byte(open.first));
        auto open_unit = static_cast<size_t>(cx.col(ts_node_start_byte(open.first)));
        // Neovim counts a tab as one column here. The indent it returns is in screen columns.
        int32_t open_col = width(std::u16string_view(line_text(doc, open_row)).substr(0, open_unit), tab_size);
        bool has_close = !is_null(close.first);
        int32_t close_row = has_close ? cx.row(ts_node_start_byte(close.first)) : -1;
        if (open.second) {
          // A hanging indent: the line before ended with the opener.
          indent += unit_columns;
          levels++;
          if (close.second && has_close && close_row < line) {
            indent = std::max(indent - unit_columns, 0);
            levels--;
          }
        } else if (close.second && has_close && open_row != close_row && close_row < line) {
          indent = std::max(indent - unit_columns, 0);
          levels--;
        } else {
          const std::string *increment = value("indent.increment");
          indent = open_col + (increment ? std::atoi(increment->c_str()) : 1);
          absolute = true;
        }
        if (has_close && close_row != open_row && close_row == line && value("indent.avoid_last_matching_next")) {
          if (indent <= measure(doc, open_row, tab_size) + unit_columns) {
            indent += unit_columns;
            levels++;
          }
        }
        processed = true;
        if (absolute) return {Result::Kind::Absolute, indent, 0};
      }
    }
    if (processed) processed_rows.insert(srow);
  }
  return {Result::Kind::Relative, indent, levels, outside, branch, ended};
}

}  // namespace codepad::indent
