// A C++ port of lua/nvim-treesitter/indent.lua at e289100, Apache-2.0, in LICENSE-nvim-treesitter.
#include "indent_query.hpp"

#include <algorithm>
#include <cstdlib>
#include <cstring>
#include <string>
#include <unordered_map>
#include <unordered_set>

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

// How far up a line looks for the ones it depends on, so a key never reads a whole file.
constexpr int32_t kLinesUp = 1000;

// -1 when every line above is blank.
int32_t previous_text_line(const Document &doc, int32_t line) {
  for (int32_t above = line - 1; above >= std::max(line - kLinesUp, 0); above--) {
    if (!trim(line_text(doc, above)).empty()) return above;
  }
  return -1;
}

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

std::optional<int32_t> line_indent(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
                                   const Settings &settings, std::optional<int32_t> above_indent) {
  int32_t tab = settings.tab_size;
  Result target = compute(language, tree, doc, line, tab, tab);
  if (target.kind == Result::Kind::Keep) return std::nullopt;
  if (target.kind == Result::Kind::Absolute) return std::max(target.columns, 0);
  int32_t above = previous_text_line(doc, line);
  Result reference = above < 0 ? Result{} : compute(language, tree, doc, above, tab, tab);
  if (reference.kind != Result::Kind::Relative) {
    // Vim keeps the line for a negative answer.
    return target.columns < 0 ? std::nullopt : std::optional(target.columns);
  }
  // After a return, the last line of the text, Neovim goes back to column 0 however deep the return was. It ends one
  // block, and each closer after it on its line one more.
  if (target.outside && reference.levels > 1) {
    int32_t closed = closed_on(Context{doc, ts_tree_root_node(tree)}, above);
    target.levels = std::max(target.levels, reference.levels - 1 - closed);
  }
  int32_t indent = above_indent ? *above_indent : measure(doc, above, tab);
  // The step from the nearest line above that is less deep, when it is this file's unit: smaller than tab_size, or the
  // one every level of the reference line has. A line someone put elsewhere is no unit.
  int32_t unit = tab;
  int32_t outer = above;
  while (outer >= 0 && measure(doc, outer, tab) >= measure(doc, above, tab)) {
    outer = above - outer < kLinesUp ? previous_text_line(doc, outer) : -1;
  }
  if (outer >= 0 && reference.levels > 0) {
    int32_t step = measure(doc, above, tab) - measure(doc, outer, tab);
    int32_t inside = measure(doc, above, tab) - (reference.columns - reference.levels * tab);
    if (step < tab || step * reference.levels == inside) unit = step;
  }
  return std::max(indent + (target.levels - reference.levels) * unit, 0);
}

bool enclosed(const TSTree *tree, const Document &doc, int32_t line) {
  Context cx{doc, ts_tree_root_node(tree)};
  TSNode node = cx.at(line, 0);
  return !is_null(node) && node.id != cx.root.id;
}

std::u16string whitespace(int32_t columns, const Settings &settings) {
  if (settings.insert_spaces) return std::u16string(static_cast<size_t>(columns), u' ');
  return std::u16string(static_cast<size_t>(columns / settings.tab_size), u'\t') +
         std::u16string(static_cast<size_t>(columns % settings.tab_size), u' ');
}

Result compute(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
               int32_t unit_columns, int32_t tab_size) {
  const CompiledQuery *query = language.indents.get();
  if (!query || !tree) return {};
  Context cx{doc, ts_tree_root_node(tree)};
  int32_t reference = previous_text_line(doc, line);

  // One query pass over the reference line through the target line: every ancestor of the walk meets it.
  Captures q{*query, {}};
  int32_t indices[kCaptureCount];
  for (int k = 0; k < kCaptureCount; k++) indices[k] = query->capture_index(kCaptureNames[k]);
  uint32_t from = bytes(doc.line_start(reference >= 0 ? reference : line));
  uint32_t to = std::max(bytes(std::min(doc.line_end(line) + 1, doc.length())), from + bytes(1));
  Cursor cursor(ts_query_cursor_new());
  ts_query_cursor_set_byte_range(cursor.get(), from, to);
  ts_query_cursor_exec(cursor.get(), query->query(), cx.root);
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
    ts_query_cursor_exec(cursor.get(), query->query(), cx.root);
    while (ts_query_cursor_next_match(cursor.get(), &match)) {
      for (uint16_t i = 0; i < match.capture_count; i++) {
        const TSQueryCapture &capture = match.captures[i];
        bool outside = ts_node_end_byte(capture.node) <= from || ts_node_start_byte(capture.node) >= to;
        if (!outside || static_cast<int32_t>(capture.index) != indices[kAlign]) continue;
        if (query->matches(match, view)) q.of[kAlign][capture.node.id] = match.pattern_index;
      }
    }
  }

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

  std::unordered_set<int32_t> processed_rows;
  while (!is_null(node)) {
    int32_t srow = cx.row(ts_node_start_byte(node));
    int32_t erow = cx.row(ts_node_end_byte(node));
    bool begin = q.has(kBegin, node);
    if (!begin && !q.has(kAlign, node) && q.has(kAuto, node) && srow < line && line <= erow) return {};
    if (!begin && q.has(kIgnore, node) && srow < line && line <= erow) return {Result::Kind::Absolute, 0, 0};

    bool processed = false;
    bool row_done = processed_rows.count(srow) > 0;
    if (!row_done && ((q.has(kBranch, node) && srow == line) || (q.has(kDedent, node) && srow != line))) {
      indent -= unit_columns;
      levels--;
      processed = true;
    }
    bool should_process = !row_done;
    bool in_error = false;
    if (should_process) {
      TSNode parent = ts_node_parent(node);
      in_error = !is_null(parent) && ts_node_has_error(parent);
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
    node = ts_node_parent(node);
  }
  return {Result::Kind::Relative, indent, levels, outside};
}

}  // namespace codepad::indent
