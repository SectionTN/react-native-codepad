#pragma once

#include <cstdint>
#include <optional>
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

// a and b read the same, or ignoring the case of ASCII and Latin letters, É included.
bool same(std::u16string_view a, std::u16string_view b, bool ignore_case);

// The trigger a line starts with, in columns. It is closed once something shows the word is over, so else is not a
// trigger while it may still become elsewhere.
struct First {
  uint32_t start = 0;
  uint32_t end = 0;
  // The column whose text closed it, or the line's length while nothing did.
  uint32_t closed_at = 0;
};
std::optional<First> first_token(const Set &set, std::u16string_view line);
// True when the text typed into columns [from, to) of line may have closed or continued a block: it closed the trigger
// the line starts with, or it ended a line that starts with one, as the colon of else: does.
bool should_check(const Set &set, std::u16string_view line, uint32_t from, uint32_t to);

}  // namespace codepad::triggers
