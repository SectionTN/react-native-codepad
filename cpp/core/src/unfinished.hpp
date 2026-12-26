#pragma once

#include <tree_sitter/api.h>

#include <cstdint>
#include <string>

#include "document.hpp"
#include "language.hpp"

namespace codepad {

// Code being typed has blocks nothing closes yet. They parse as errors, which an indents query knows little about.

// True when a node around the last token on or above line has an error, or its end is missing there.
bool unfinished(TSNode root, const Document &doc, int32_t line);

// True when line stops where a language with braces takes a statement or a block next: after the parenthesis of an if, or
// after a word such as else.
bool ends_at_head(const cp_language &language, TSNode root, const Document &doc, int32_t line);

// What closes the blocks and tags still open at the end of line, the innermost first, each on a line of its own.
std::u16string closers(const cp_language &language, TSNode root, const Document &doc, int32_t line);

}  // namespace codepad
