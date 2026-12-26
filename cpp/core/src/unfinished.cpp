#include "unfinished.hpp"

#include <algorithm>
#include <cstring>
#include <vector>

#include "tree.hpp"
#include "unicode.hpp"

namespace codepad {
namespace {

// What one key reads of a broken tree at most. Past it the line keeps the copied indent.
constexpr uint32_t kChildrenRead = 1000;
constexpr int32_t kNodesRead = 20000;

bool is(TSNode node, const char *type) { return std::strcmp(ts_node_type(node), type) == 0; }

std::u16string text_of(TSNode node, const Document &doc) {
  return doc.text(static_cast<uint32_t>(units(ts_node_start_byte(node))),
                  static_cast<uint32_t>(units(ts_node_end_byte(node))));
}

// An error, or a node whose last child the parser made up at or before end.
bool open_ended(TSNode node, uint32_t end) {
  if (ts_node_is_error(node)) return true;
  uint32_t count = ts_node_child_count(node);
  if (count == 0 || !ts_node_has_error(node)) return false;
  TSNode last = ts_node_child(node, count - 1);
  if (ts_node_is_missing(last)) return ts_node_start_byte(last) <= end;
  if (ts_node_end_byte(node) > end) return false;
  if (count > kChildrenRead) return false;
  // A made up token the grammar hides, HTML's end of an element for one, only shows as an error no child has.
  for (uint32_t i = 0; i < count; i++) {
    if (ts_node_has_error(ts_node_child(node, i))) return false;
  }
  return true;
}

// The nodes from the root down to the last token that starts before end, comments and missing tokens skipped.
std::vector<TSNode> last_token(TSNode root, uint32_t end) {
  std::vector<TSNode> path{root};
  for (;;) {
    TSNode node = path.back();
    TSNode next{};
    // Broken code can put every token of a file under one error, so the first child past end comes from a bisection.
    uint32_t past = 0;
    for (uint32_t high = ts_node_child_count(node); past < high;) {
      uint32_t mid = past + (high - past) / 2;
      if (ts_node_start_byte(ts_node_child(node, mid)) < end) {
        past = mid + 1;
      } else {
        high = mid;
      }
    }
    for (uint32_t i = past, tries = 0; i > 0 && tries < kChildrenRead; i--, tries++) {
      TSNode child = ts_node_child(node, i - 1);
      if (ts_node_is_missing(child) || ts_node_end_byte(child) == ts_node_start_byte(child)) continue;
      // An error can be an extra too.
      if (ts_node_is_extra(child) && !ts_node_is_error(child)) continue;
      next = child;
      break;
    }
    if (ts_node_is_null(next)) return path;
    path.push_back(next);
  }
}

struct Open {
  std::u16string close;
  // The tag's name, when it opened with "<".
  std::u16string tag;
  bool starts_tag = false;
  bool ignore_case = false;
};

struct Closers {
  const cp_language &language;
  const Document &doc;
  uint32_t end;
  std::vector<Open> open;
  // The next node names the tag that just opened.
  bool names_tag = false;

  // "/>" finishes a tag in one token, so it wins over ">".
  const triggers::Pair *closer(const char *type) const {
    const triggers::Pair *found = nullptr;
    for (const triggers::Pair &p : language.indent_tokens.pairs) {
      if (p.open == type && (!found || p.close.size() > found->close.size())) found = &p;
    }
    return found;
  }
  bool has_end_tags() const { return closer("</") != nullptr; }

  // A token right under a node nothing closed.
  void token(TSNode node) {
    std::u16string text = text_of(node, doc);
    if (!open.empty() && open.back().starts_tag && text == u">") {
      std::u16string name = std::move(open.back().tag);
      open.pop_back();
      open.push_back({u"</" + name + u">", {}, false});
      return;
    }
    // A closer of two words, such as end loop, counts from its first one. The second opens nothing.
    if (!open.empty() && triggers::same(text, std::u16string_view(open.back().close).substr(0, open.back().close.find(u' ')),
                                        open.back().ignore_case)) {
      open.pop_back();
      return;
    }
    if (const triggers::Pair *pair = closer(ts_node_type(node))) {
      bool tag = text == u"<" && has_end_tags();
      open.push_back({pair->close, {}, tag, pair->ignore_case});
      names_tag = tag;
    }
  }

  // In document order without recursion, since code can nest as deep as its author likes.
  // False when the tree is too large to read.
  bool walk(TSNode root) {
    TSTreeCursor cursor = ts_tree_cursor_new(root);
    std::vector<bool> loose{open_ended(root, end)};
    bool more = ts_tree_cursor_goto_first_child(&cursor);
    int32_t left = kNodesRead;
    while (more && left-- > 0) {
      TSNode node = ts_tree_cursor_current_node(&cursor);
      if (ts_node_start_byte(node) >= end) break;
      if (!visit(node, loose.back()) || !ts_tree_cursor_goto_first_child(&cursor)) {
        while (!(more = ts_tree_cursor_goto_next_sibling(&cursor)) && ts_tree_cursor_goto_parent(&cursor)) loose.pop_back();
        continue;
      }
      loose.push_back(open_ended(node, end));
    }
    ts_tree_cursor_delete(&cursor);
    return left > 0;
  }

  // True when something under node may still be open.
  bool visit(TSNode node, bool loose) {
    if (ts_node_is_missing(node)) return false;
    if (names_tag) {
      names_tag = false;
      if (ts_node_is_named(node)) open.back().tag = text_of(node, doc);
    }
    if (!loose) return ts_node_has_error(node);
    if (ts_node_child_count(node) == 0) {
      token(node);
      return false;
    }
    if (is(node, "start_tag") || is(node, "jsx_opening_element") || is(node, "STag")) {
      TSNode name = ts_node_named_child(node, 0);
      bool named = !ts_node_is_null(name) && !is(name, "jsx_attribute");
      open.push_back({u"</" + (named ? text_of(name, doc) : u"") + u">", {}, false});
      return false;
    }
    return ts_node_has_error(node);
  }
};

}  // namespace

bool unfinished(TSNode root, const Document &doc, int32_t line) {
  if (!ts_node_has_error(root)) return false;
  uint32_t end = bytes(doc.line_end(line));
  std::vector<TSNode> path = last_token(root, end);
  return std::any_of(path.begin(), path.end(), [end](TSNode n) { return open_ended(n, end); });
}

// True when one of the nodes starts with a word such as case and has a colon of its own.
bool in_case(const triggers::Set &set, const std::vector<TSNode> &path, const Document &doc) {
  return std::any_of(path.begin(), path.end(), [&](TSNode node) {
    uint32_t count = ts_node_child_count(node);
    if (count < 2 || ts_node_is_error(node) || ts_node_child_count(ts_node_child(node, 0)) > 0) return false;
    std::u16string first = text_of(ts_node_child(node, 0), doc);
    if (std::none_of(set.triggers.begin(), set.triggers.end(), [&](const triggers::Trigger &t) { return t.text == first; })) {
      return false;
    }
    for (uint32_t i = 1; i < std::min(count, 8u); i++) {
      if (is(ts_node_child(node, i), ":")) return true;
    }
    return false;
  });
}

Head head_of(const cp_language &language, TSNode root, const Document &doc, int32_t line) {
  const triggers::Set &set = language.indent_tokens;
  if (std::none_of(set.pairs.begin(), set.pairs.end(), [](const triggers::Pair &p) { return p.open == "{"; })) {
    return Head::kNone;
  }
  std::vector<TSNode> path = last_token(root, bytes(doc.line_end(line)));
  TSNode token = path.back();
  std::u16string text = ts_node_child_count(token) == 0 ? text_of(token, doc) : u"";
  if (text.empty()) return Head::kNone;
  if (text == u":") return Head::kCase;
  if (text == u";") return Head::kNext;
  if (in_case(set, path, doc)) return Head::kNext;
  if (text == u")") return Head::kStatement;
  bool word = unicode::is_word_unit(text.back()) &&
              std::any_of(set.triggers.begin(), set.triggers.end(), [&](const triggers::Trigger &t) { return t.text == text; });
  return word ? Head::kStatement : Head::kNone;
}

std::u16string closers(const cp_language &language, TSNode root, const Document &doc, int32_t line) {
  Closers c{language, doc, bytes(doc.line_end(line)), {}};
  if (!c.walk(root)) return {};
  std::u16string out;
  for (auto it = c.open.rbegin(); it != c.open.rend(); ++it) out += u"\n" + it->close;
  return out;
}

}  // namespace codepad
