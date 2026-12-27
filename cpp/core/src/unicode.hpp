#pragma once

#include <cstdint>

#include "codepad.h"

namespace codepad::unicode {

enum Gcb : uint8_t { kOther, kCR, kLF, kControl, kExtend, kZWJ, kRegional, kPrepend, kSpacingMark, kL, kV, kT, kLV, kLVT };
enum Incb : uint8_t { kIncbNone, kIncbLinker, kIncbConsonant, kIncbExtend };

struct Range {
  uint32_t first;
  uint32_t last;
  uint16_t value;
};

extern const Range kGraphemeBreak[];
extern const uint32_t kGraphemeBreakCount;
extern const Range kExtendedPictographic[];
extern const uint32_t kExtendedPictographicCount;
extern const Range kIndicConjunctBreak[];
extern const uint32_t kIndicConjunctBreakCount;
extern const Range kWhiteSpace[];
extern const uint32_t kWhiteSpaceCount;
extern const Range kNameUnit[];
extern const uint32_t kNameUnitCount;
// The value is what to add to a unit, modulo 0x10000.
extern const Range kFold[];
extern const uint32_t kFoldCount;
extern const Range kUppercase[];
extern const uint32_t kUppercaseCount;

Gcb grapheme_break(uint32_t code_point);
bool is_white_space(uint32_t code_point);
// ASCII letters, digits and underscore.
inline bool is_word_unit(cp_unit unit) {
  return (unit >= 'a' && unit <= 'z') || (unit >= 'A' && unit <= 'Z') || (unit >= '0' && unit <= '9') || unit == '_';
}
// The next three for a unit past ASCII, which needs a table.
bool is_name_unit_past_ascii(char16_t unit);
char16_t fold_past_ascii(char16_t unit);
bool is_uppercase_past_ascii(char16_t unit);
// Letters and digits of every script, the marks they carry, and underscore. Never a surrogate.
inline bool is_name_unit(char16_t unit) { return unit < 0x80 ? is_word_unit(unit) : is_name_unit_past_ascii(unit); }
// The unit with its case folded, one unit to one, or the unit itself.
inline char16_t fold(char16_t unit) {
  if (unit < 0x80) return unit >= 'A' && unit <= 'Z' ? unit + 0x20 : unit;
  return fold_past_ascii(unit);
}
inline bool is_uppercase(char16_t unit) {
  return unit < 0x80 ? unit >= 'A' && unit <= 'Z' : is_uppercase_past_ascii(unit);
}

// Grapheme cluster boundaries (UAX 29) within text. offset must sit on a boundary for next_grapheme.
uint32_t next_grapheme(const cp_unit *text, uint32_t length, uint32_t offset);
uint32_t prev_grapheme(const cp_unit *text, uint32_t length, uint32_t offset);

}  // namespace codepad::unicode
