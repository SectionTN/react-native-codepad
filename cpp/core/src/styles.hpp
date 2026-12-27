#pragma once

#include <cstdint>
#include <string>
#include <string_view>

#include "codepad.h"

namespace codepad {

// Capture names interned into ids shared by every language, so span buffers stay plain ints.
int32_t style_id(std::string_view name);
std::string style_name(int32_t id);

enum class Inside : int32_t {
  kCode = CP_INSIDE_CODE,
  kString = CP_INSIDE_STRING,
  kComment = CP_INSIDE_COMMENT,
  kText = CP_INSIDE_TEXT
};
// What a style says about the text that has it.
Inside style_quotes(int32_t style);

}  // namespace codepad
