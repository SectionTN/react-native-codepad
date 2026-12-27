#include "completion_match.hpp"

#include <bit>
#include <numeric>

#include "codepad.h"
#include "unicode.hpp"

namespace codepad::completion {
namespace {

// Two letters in order are found in too many labels.
constexpr size_t kMinLetters = 3;
// A longer label matches by its start only, since the other matches cost its length times the typed one.
constexpr size_t kMaxLabel = 256;

uint64_t bit_of(char16_t unit) {
  char16_t u = unicode::fold(unit);
  // By 37, each digit, underscore, dollar and hyphen gets a bit of its own. Other scripts share these bits.
  uint32_t bit = u >= 'a' && u <= 'z' ? u - 'a' : 26 + u % 37;
  return uint64_t{1} << bit;
}

bool same(char16_t a, char16_t b) { return unicode::fold(a) == unicode::fold(b); }
// An accent or another mark that belongs to the letter before it.
bool mark(char16_t u) { return unicode::grapheme_break(u) == unicode::kExtend; }
bool letter_or_digit(char16_t u) { return u != '_' && unicode::is_name_unit(u) && !mark(u); }
bool digit(char16_t u) { return u >= '0' && u <= '9'; }
// A letter of a script without case counts as lowercase.
bool lower(char16_t u) { return letter_or_digit(u) && !digit(u) && !unicode::is_uppercase(u); }

bool starts_word(std::u16string_view label, size_t i) {
  if (i == 0) return true;
  char16_t u = label[i];
  if (!letter_or_digit(u)) return false;
  size_t before = i - 1;
  while (before > 0 && mark(label[before])) before--;
  if (!letter_or_digit(label[before])) return true;
  if (digit(u)) return !digit(label[before]);
  if (!unicode::is_uppercase(u)) return false;
  size_t after = i + 1;
  while (after < label.size() && mark(label[after])) after++;
  return lower(label[before]) || (after < label.size() && lower(label[after]));
}

bool starts_with_any_case(std::u16string_view label, std::u16string_view typed) {
  for (size_t i = 0; i < typed.size(); i++) {
    if (!same(typed[i], label[i])) return false;
  }
  return true;
}

// The first letter at its first word start, each later one at its next place after that.
bool in_order(std::u16string_view typed, std::u16string_view label, std::vector<int32_t> *at) {
  size_t i = 0;
  for (size_t j = 0; j < label.size() && i < typed.size(); j++) {
    if (!same(typed[i], label[j]) || (i == 0 && !starts_word(label, j))) continue;
    if (at != nullptr) at->push_back(static_cast<int32_t>(j));
    i++;
  }
  return i == typed.size();
}

// Splits typed into runs that each begin at a word start. at receives the split that stays in a run whenever it can.
bool word_starts(std::u16string_view typed, std::u16string_view label, std::vector<int32_t> *at) {
  const auto m = static_cast<int32_t>(typed.size());
  const auto n = static_cast<int32_t>(label.size());
  // fits[i * row + j]: letter i can sit on unit j with every later letter placed. Without at, all rows share one.
  const int32_t row = at != nullptr ? n : 0;
  uint8_t shared[kMaxLabel];
  std::vector<uint8_t> table(static_cast<size_t>(row * m));
  uint8_t *fits = at != nullptr ? table.data() : shared;
  // The last word start that takes the current letter, -1 when none does.
  int32_t start = -1;
  for (int32_t i = m - 1; i >= 0; i--) {
    const int32_t next_start = start;
    start = -1;
    for (int32_t j = 0; j < n; j++) {
      bool rest = i == m - 1 || next_start > j || (j + 1 < n && fits[(i + 1) * row + j + 1]);
      bool fit = rest && same(typed[i], label[j]);
      fits[i * row + j] = fit;
      if (fit && starts_word(label, j)) start = j;
    }
  }
  if (start < 0) return false;
  if (at == nullptr) return true;
  for (int32_t i = 0, j = 0; i < m; i++, j++) {
    bool run = i > 0 && fits[i * row + j];
    while (!run && !(fits[i * row + j] && starts_word(label, j))) j++;
    at->push_back(j);
  }
  return true;
}

constexpr size_t kBits = 64;

// What in_order and word_starts find in a label of up to 64 units, with a bit for each. A letter asks it of hundreds.
Rank rank_inside(std::u16string_view typed, std::u16string_view label) {
  char16_t folded[kBits];
  for (size_t j = 0; j < label.size(); j++) folded[j] = unicode::fold(label[j]);
  // Where each typed letter is.
  uint64_t places[kBits];
  uint64_t behind = ~uint64_t{0};
  for (size_t i = 0; i < typed.size(); i++) {
    char16_t letter = unicode::fold(typed[i]);
    uint64_t bits = 0;
    for (size_t j = 0; j < label.size(); j++) bits |= uint64_t{folded[j] == letter} << j;
    places[i] = bits;
    // Each letter at its next place behind the one before, the first one at a word start.
    uint64_t next = bits & behind;
    while (i == 0 && next != 0 && !starts_word(label, static_cast<size_t>(std::countr_zero(next)))) next &= next - 1;
    if (next == 0) return Rank::kNone;
    behind = ~(next ^ (next - 1));
  }
  // From the last letter back: where it can sit with every later one placed, in a run or before a later word start.
  uint64_t fits = 0;
  uint64_t before = ~uint64_t{0};
  for (size_t i = typed.size(); i-- > 0;) {
    fits = places[i] & (fits >> 1 | before);
    uint64_t starts = fits;
    while (starts != 0 && !starts_word(label, static_cast<size_t>(std::bit_width(starts)) - 1)) {
      starts ^= std::bit_floor(starts);
    }
    if (i == 0 && starts != 0) return Rank::kWordStarts;
    if (fits == 0) break;
    before = starts == 0 ? 0 : std::bit_floor(starts) - 1;
  }
  return typed.size() < kMinLetters ? Rank::kNone : Rank::kLetters;
}

Rank rank_of(std::u16string_view typed, std::u16string_view label, std::vector<int32_t> *at) {
  if (typed.size() > label.size()) return Rank::kNone;
  Rank start = match_start(typed, label);
  if (start != Rank::kNone) {
    if (at != nullptr) {
      at->resize(typed.size());
      std::iota(at->begin(), at->end(), 0);
    }
    return start;
  }
  if (label.size() > kMaxLabel) return Rank::kNone;
  if (at == nullptr && label.size() <= kBits) return rank_inside(typed, label);
  // Every match below has its letters in order, and most labels stop here.
  if (!in_order(typed, label, nullptr)) return Rank::kNone;
  if (word_starts(typed, label, at)) return Rank::kWordStarts;
  if (typed.size() < kMinLetters) return Rank::kNone;
  if (at != nullptr) in_order(typed, label, at);
  return Rank::kLetters;
}

}  // namespace

uint64_t letters_of(std::u16string_view text) {
  uint64_t letters = 0;
  for (char16_t unit : text) letters |= bit_of(unit);
  return letters;
}

uint64_t starts_of(std::u16string_view label) {
  uint64_t letters = 0;
  for (size_t i = 0; i < label.size(); i++) {
    if (starts_word(label, i)) letters |= bit_of(label[i]);
  }
  return letters;
}

Rank match(std::u16string_view typed, std::u16string_view label) { return rank_of(typed, label, nullptr); }

Rank match_start(std::u16string_view typed, std::u16string_view label) {
  if (typed.empty()) return Rank::kPrefix;
  if (typed.size() > label.size() || !starts_with_any_case(label, typed)) return Rank::kNone;
  if (!label.starts_with(typed)) return Rank::kPrefixAnyCase;
  return typed.size() == label.size() ? Rank::kExact : Rank::kPrefix;
}

bool narrows(std::u16string_view before, std::u16string_view typed) {
  // Letters in order begin to count at kMinLetters, and find labels that fewer letters did not.
  return typed.starts_with(before) && (before.size() >= kMinLetters || typed.size() < kMinLetters);
}

std::vector<int32_t> matched(std::u16string_view typed, std::u16string_view label) {
  std::vector<int32_t> at;
  rank_of(typed, label, &at);
  return at;
}

}  // namespace codepad::completion

#ifdef CODEPAD_TEST_HOOKS
extern "C" int32_t cp_test_completion_match(const cp_unit *typed, uint32_t typed_len, const cp_unit *label,
                                            uint32_t label_len, int32_t *out, uint32_t cap, uint32_t *count) {
  using namespace codepad::completion;
  std::u16string_view word{reinterpret_cast<const char16_t *>(typed), typed_len};
  std::u16string_view text{reinterpret_cast<const char16_t *>(label), label_len};
  std::vector<int32_t> at = matched(word, text);
  *count = static_cast<uint32_t>(at.size());
  for (uint32_t i = 0; i < *count && i < cap; i++) out[i] = at[i];
  Rank rank = match(word, text);
  bool refused = (letters_of(word) & ~letters_of(text)) != 0;
  return refused && rank != Rank::kNone ? -1 : static_cast<int32_t>(rank);
}
#endif
