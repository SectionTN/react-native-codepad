#pragma once

#include <tree_sitter/api.h>

#include <chrono>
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
  // Relative only: the line starts with what closes or continues a block, as a } or an else does.
  bool branch = false;
  // Relative only: the query says that a statement above ended, as the body of an if without braces.
  bool ended = false;
};

// When the queries of one key have to end. Past it the grammar has no answer.
struct Limit {
  std::chrono::steady_clock::time_point end;
  bool over = false;
};

// nvim-treesitter get_indent for one line on a current tree, in columns. Relative counts from the root, or from
// the injection base. Absolute is an align column, ignore or zero. Keep is indent.auto.
Result compute(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
               int32_t unit_columns, int32_t tab_size, Limit *limit = nullptr);
// The leading whitespace of a line in columns, a tab reaching the next multiple of tab_size.
int32_t measure(const Document &doc, int32_t line, int32_t tab_size);
// The new indent of line in columns, or nullopt when the grammar has no answer. It counts from a line that is there: the
// one that opens the block a closer ends, the one where the statement above starts, or the last line above that is not
// blank. A file indented by another unit than tab_size keeps its own. above_indent stands for the indent of the line
// above when it is about to change.
std::optional<int32_t> line_indent(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line,
                                   const Settings &settings, std::optional<int32_t> above_indent = std::nullopt, Limit *limit = nullptr);
// True when the word or sign line starts with stands on its own, not inside a string or a comment.
bool starts_with_token(const TSTree *tree, const Document &doc, int32_t line, uint32_t length);
// True when line is inside a block that a bracket, a word or a tag below it closes. Without one, Python's for example,
// where a block ends is the author's to say.
bool enclosed(const cp_language &language, const TSTree *tree, const Document &doc, int32_t line);
// The smaller indent of the lines with text above and below line, 0 when a side has none.
int32_t shallower_side(const Document &doc, int32_t line, int32_t tab_size);
// Leading whitespace columns wide for line: what the line above has, as far as it goes, then the tabs or the spaces the
// lines around it use, whatever insert_spaces says. With tree, lines inside strings and comments do not count.
std::u16string whitespace(const TSTree *tree, const Document &doc, int32_t line, int32_t columns, const Settings &settings);

// One more level at line, which starts with own: a tab, or the spaces Enter adds there. Without a tree the lines around tell.
std::u16string unit(const cp_language *language, const TSTree *tree, const Document &doc, int32_t line, std::u16string_view own,
                    const Settings &settings, Limit *limit = nullptr);

}  // namespace codepad::indent
