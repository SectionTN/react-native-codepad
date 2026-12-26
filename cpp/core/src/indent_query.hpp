#pragma once

#include <tree_sitter/api.h>

#include <cstdint>
#include <optional>
#include <string>

#include "document.hpp"
#include "indenter.hpp"
#include "language.hpp"

namespace codepad::indent {

struct Result {
  enum class Kind { Relative, Absolute, Keep };
  Kind kind = Kind::Keep;
  int32_t columns = 0;
  // Relative only: the net begin, branch and dedent steps, so columns is the injection base plus levels units.
  int32_t levels = 0;
  // Relative only: a blank line after the end of a block, with nothing around it but the text.
  bool outside = false;
};

// nvim-treesitter get_indent for one line on a current tree, in columns. Relative counts from the root, or from
// the injection base. Absolute is an align column, ignore or zero. Keep is indent.auto.
Result compute(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
               int32_t unit_columns, int32_t tab_size);
// The leading whitespace of a line in columns, a tab reaching the next multiple of tab_size.
int32_t measure(const Document &doc, int32_t line, int32_t tab_size);
// The new indent of line in columns, relative to the last line above it that is not blank, or nullopt when the grammar
// has no answer. A file indented by another unit than tab_size keeps its own. above_indent stands for that line's indent
// when it is about to change.
std::optional<int32_t> line_indent(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
                                   const Settings &settings, std::optional<int32_t> above_indent = std::nullopt);
// True when a node smaller than the whole text holds the start of line.
bool enclosed(const TSTree *tree, const Document &doc, int32_t line);
// Leading whitespace that wide: spaces, or tabs and the spaces left over.
std::u16string whitespace(int32_t columns, const Settings &settings);

}  // namespace codepad::indent
