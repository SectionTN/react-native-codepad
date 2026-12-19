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

// A token, by its node type, that opens code close has to end.
struct Pair {
  std::string open;
  std::u16string close;
  bool ignore_case = false;
};

struct Set {
  std::vector<Trigger> triggers;
  std::vector<Pair> pairs;
};

// One entry per line of the UTF-8 text, its columns split by tabs: a trigger token, then "i" when it ignores case,
// or the opener of a pair, "o" or "oi" when the closer ignores it, and what closes it. Empty lines and unknown flags are skipped.
Set parse(std::string_view text);

}  // namespace codepad::triggers
