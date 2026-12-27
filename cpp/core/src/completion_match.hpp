#pragma once

#include <cstdint>
#include <string_view>
#include <vector>

namespace codepad::completion {

// How a typed word matches a label, best first.
// A word starts at 0, after a sign or _, at a digit after a letter, at the I of getId and at the H of XMLHttp.
enum class Rank : uint8_t {
  // The label itself.
  kExact,
  // The start of the label. An empty typed word is the start of every label.
  kPrefix,
  // The start of the label in another case.
  kPrefixAnyCase,
  // Runs of letters in any case that each begin at a word start, in order.
  kWordStarts,
  // Three letters or more in any case, in order, the first at a word start.
  kLetters,
  // No match. A label longer than 256 units matches by its start only.
  kNone,
};

// A bit per folded letter. A label that lacks a bit of the typed word cannot match it.
uint64_t letters_of(std::u16string_view text);
// The same bits for the letters that start a word. No typed word matches a label where its first letter starts none.
uint64_t starts_of(std::u16string_view label);

Rank match(std::u16string_view typed, std::u16string_view label);
// The same answer when label starts with typed in any case, else kNone. Much cheaper.
Rank match_start(std::u16string_view typed, std::u16string_view label);
// True when every label that matches typed matches before too, so the labels found for before are enough to look at.
bool narrows(std::u16string_view before, std::u16string_view typed);
// The unit offsets of the matched letters in label, in order. Empty for kNone and for an empty typed word.
std::vector<int32_t> matched(std::u16string_view typed, std::u16string_view label);

}  // namespace codepad::completion
