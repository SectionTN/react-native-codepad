#include "unfinished.hpp"

#include <algorithm>
#include <cstring>
#include <vector>

#include "tree.hpp"

namespace codepad {
namespace {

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
  return ts_node_is_missing(last) && ts_node_start_byte(last) <= end;
}

// The last token that starts before end, comments and missing tokens skipped, or a null node.
TSNode last_token(TSNode node, uint32_t end) {
  for (;;) {
    TSNode next{};
    for (auto i = static_cast<int32_t>(ts_node_child_count(node)) - 1; i >= 0; i--) {
      TSNode child = ts_node_child(node, static_cast<uint32_t>(i));
      uint32_t start = ts_node_start_byte(child);
      if (start >= end || ts_node_is_missing(child) || ts_node_end_byte(child) == start) continue;
      // An error can be an extra too.
      if (ts_node_is_extra(child) && !ts_node_is_error(child)) continue;
      next = child;
      break;
    }
    if (ts_node_is_null(next)) return {};
    if (ts_node_child_count(next) == 0) return next;
    node = next;
  }
}

struct Open {
  std::u16string close;
  // The tag's name, when it opened with "<".
  std::u16string tag;
  bool starts_tag = false;
};

struct Closers {
  const cp_language &language;
  const Document &doc;
  uint32_t end;
  std::vector<Open> open;

  // "/>" finishes a tag in one token, so it wins over ">".
  const std::u16string *closer(const char *type) const {
    const std::u16string *found = nullptr;
    for (const triggers::Pair &p : language.indent_tokens.pairs) {
      if (p.open == type && (!found || p.close.size() > found->size())) found = &p.close;
    }
    return found;
  }
  bool has_end_tags() const { return closer("</") != nullptr; }

  // A token right under a node nothing closed.
  void token(TSNode node, TSNode next) {
    std::u16string text = text_of(node, doc);
    if (!open.empty() && open.back().starts_tag && text == u">") {
      std::u16string name = std::move(open.back().tag);
      open.pop_back();
      open.push_back({u"</" + name + u">", {}, false});
      return;
    }
    if (!open.empty() && open.back().close == text) {
      open.pop_back();
      return;
    }
    if (const std::u16string *close = closer(ts_node_type(node))) {
      bool tag = text == u"<" && has_end_tags();
      open.push_back({*close, tag && !ts_node_is_null(next) && ts_node_is_named(next) ? text_of(next, doc) : u"", tag});
    }
  }

  void visit(TSNode node) {
    bool loose = open_ended(node, end);
    uint32_t count = ts_node_child_count(node);
    for (uint32_t i = 0; i < count; i++) {
      TSNode child = ts_node_child(node, i);
      if (ts_node_start_byte(child) >= end) return;
      if (ts_node_is_missing(child)) continue;
      if (loose && ts_node_child_count(child) == 0) {
        token(child, i + 1 < count ? ts_node_child(node, i + 1) : TSNode{});
      } else if (loose && (is(child, "start_tag") || is(child, "jsx_opening_element") || is(child, "STag"))) {
        TSNode name = ts_node_named_child(child, 0);
        bool named = !ts_node_is_null(name) && !is(name, "jsx_attribute");
        open.push_back({u"</" + (named ? text_of(name, doc) : u"") + u">", {}, false});
      } else if (ts_node_has_error(child)) {
        visit(child);
      }
    }
  }
};

}  // namespace

bool unfinished(TSNode root, const Document &doc, int32_t line) {
  if (!ts_node_has_error(root)) return false;
  uint32_t end = bytes(doc.line_end(line));
  for (TSNode n = last_token(root, end); !ts_node_is_null(n); n = ts_node_parent(n)) {
    if (open_ended(n, end)) return true;
  }
  return false;
}

std::u16string closers(const cp_language &language, TSNode root, const Document &doc, int32_t line) {
  Closers c{language, doc, bytes(doc.line_end(line)), {}};
  c.visit(root);
  std::u16string out;
  for (auto it = c.open.rbegin(); it != c.open.rend(); ++it) out += u"\n" + it->close;
  return out;
}

}  // namespace codepad
