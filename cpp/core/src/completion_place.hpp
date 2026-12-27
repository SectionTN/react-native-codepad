#pragma once

#include <tree_sitter/api.h>

#include <cstdint>
#include <vector>

#include "language.hpp"
#include "snapshot.hpp"
#include "styles.hpp"

namespace codepad {

// What surrounds an offset in the text of a snapshot, which it reads and does not keep alive.
class Place {
 public:
  // empty: nothing is typed there yet, so the offset is between two units.
  Place(const cp_snapshot &snapshot, int32_t offset, bool empty);

  // css inside a style tag of an html file.
  const cp_language *language() const { return injected_ ? injected_->language : snapshot_->language; }
  Inside inside() const;
  // The parse state in front of the token that starts back units before the offset, 0 when nothing tells.
  TSStateId state(int32_t back) const;

 private:
  const TSTree *tree() const { return injected_ ? injected_->tree.get() : snapshot_->tree.get(); }
  const Words &words() const { return language()->completions.get(language()->ts); }
  // The smallest node that holds the unit at offset, and where a node of the tree starts and ends in the text.
  TSNode node_at(int32_t offset) const;
  int32_t start_of(TSNode node) const;
  int32_t end_of(TSNode node) const;
  // The first token that starts at offset or behind the white space there, null when none does.
  TSNode next_token(int32_t offset) const;
  // Between two tags, or in a paragraph.
  bool in_text() const;
  // What the colors around the offset say.
  Inside colored() const;
  // What the unit at offset stands in, by its style. A comment is one in any color, as the first line of a script.
  Inside side(int32_t offset, int32_t style) const;
  // The comment in front of the offset ends there with its own closer.
  bool closed() const;
  // In a string the colors do not show, as a JSON key or what stands behind an interpolation.
  bool in_quotes() const;
  // The node starts with a quote and ends with the same one, or is a regular expression.
  bool quoted(TSNode node) const;
  // Such as " and f" and """.
  bool is_quote_token(TSNode token) const;
  // The comment or long string before the offset that nothing closes yet, which the parser reads as broken code.
  Inside unclosed() const;
  // The token at offset is only size units long, where one that is part of a longer token opens nothing.
  bool opens(int32_t offset, int32_t size) const;

  const cp_snapshot *snapshot_;
  int32_t offset_;
  bool empty_;
  // The smallest one that holds the offset, null for the host.
  const InjectedTree *injected_ = nullptr;
};

// By symbol id, what the grammar takes in a state. Empty when the state says nothing.
std::vector<bool> accepted_symbols(const TSLanguage *language, TSStateId state);

}  // namespace codepad
