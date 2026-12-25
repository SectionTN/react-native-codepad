#pragma once

#include <tree_sitter/api.h>

#include <cstdint>

#include "document.hpp"
#include "language.hpp"

namespace codepad::indent {

struct Result {
  enum class Kind { Relative, Absolute, Keep };
  Kind kind = Kind::Keep;
  int32_t columns = 0;
  // Relative only: the net begin, branch and dedent steps, so columns is the injection base plus levels units.
  int32_t levels = 0;
};

// nvim-treesitter get_indent for one line on a current tree, in columns. Relative counts from the root, or from
// the injection base. Absolute is an align column, ignore or zero. Keep is indent.auto.
Result compute(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
               int32_t unit_columns, int32_t tab_size);
// The leading whitespace of a line in columns, a tab reaching the next multiple of tab_size.
int32_t measure(const Document &doc, int32_t line, int32_t tab_size);

}  // namespace codepad::indent
