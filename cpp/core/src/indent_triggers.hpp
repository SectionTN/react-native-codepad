#pragma once

#include <string>
#include <string_view>
#include <vector>

namespace codepad::triggers {

// A token whose typing can close or continue a block: a branch, dedent or end token of the indents query.
struct Trigger {
  std::u16string text;
  bool ignore_case = false;
};

// One token per line of the UTF-8 text. A line ending in a tab and "i" ignores ASCII case. Empty lines are skipped.
std::vector<Trigger> parse(std::string_view text);

}  // namespace codepad::triggers
