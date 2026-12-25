#pragma once

#include <tree_sitter/api.h>

#include <cstdint>
#include <utility>
#include <vector>

#include "document.hpp"

namespace codepad {

// Lines [first, second).
using LineRun = std::pair<int32_t, int32_t>;

// The line runs a parse can leave out and still see lines [first, last] in their place: inside every long list around
// them, the whole lines that hold only far siblings. A list keeps its two first and two last children, which hold its
// brackets and separators.
std::vector<LineRun> far_lines(TSNode root, const Document &doc, int32_t first, int32_t last);

// Six-int ranges with the line runs taken out.
std::vector<int32_t> without_lines(const std::vector<int32_t> &ranges6, const std::vector<LineRun> &runs,
                                   const Document &doc);

}  // namespace codepad
