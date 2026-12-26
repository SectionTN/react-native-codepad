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

// Where a language with braces takes a statement next: after the parenthesis of an if or a word such as else, after the
// colon of a case, or after a statement that ended or stands in a case.
enum class Head { kNone, kStatement, kCase, kNext };
Head head_of(const cp_language &language, TSNode root, const Document &doc, int32_t line);

// What closes the blocks and tags still open at the end of line, the innermost first, each on a line of its own.
std::u16string closers(const cp_language &language, TSNode root, const Document &doc, int32_t line);

}  // namespace codepad
