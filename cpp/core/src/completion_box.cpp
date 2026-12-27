#include "completion_box.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace codepad::completion {
namespace {

// Between the line and the box.
constexpr double kGap = 4;
// Between the box and the edges of the free area. A row that does not fit with it can go up to the top or bottom.
constexpr double kMargin = 8;
constexpr double kMinWidth = 180;
constexpr double kMaxWidth = 420;
// Where they fit, also when they are more than the share of the free height.
constexpr double kMinRows = 2;
constexpr double kMaxRows = 8;
// The rows below that are enough for the list, however much more room there is above.
constexpr double kEnoughRows = 4;
// What a row may lack in room, so that rows that fit exactly still do with fractions.
constexpr double kSlack = 0.001;

// One side of the line: where the box starts below and ends above, and the rows that fit.
struct Room {
  double edge;
  double rows;
};

}  // namespace

cp_completion_box fit_box(const cp_completion_box_in &in) {
  bool placed = in.side == CP_COMPLETION_BELOW || in.side == CP_COMPLETION_ABOVE;
  int32_t side = placed ? in.side : CP_COMPLETION_UNPLACED;
  const cp_completion_box none{0, 0, 0, 0, side, 0};
  // One number that is not finite makes the sum so too.
  double sum = in.word_x + in.line_top + in.line_bottom + in.left + in.top + in.right + in.bottom + in.row_height +
               in.width + in.label_inset + in.last_width;
  double left = in.left + kMargin;
  double right = in.right - kMargin;
  if (!std::isfinite(sum) || right <= left || in.row_height <= 0) return none;

  auto fitting = [&](double room) { return std::floor((room + kSlack) / in.row_height); };
  // For a line outside the free area the box is at the edge next to it.
  auto below = [&](double margin) {
    double edge = std::max(std::max(in.line_top, in.line_bottom) + kGap, in.top + margin);
    return Room{edge, fitting(in.bottom - margin - edge)};
  };
  auto above = [&](double margin) {
    double edge = std::min(std::min(in.line_top, in.line_bottom) - kGap, in.bottom - margin);
    return Room{edge, fitting(edge - margin - in.top)};
  };

  // The most rows the list can ever show, from 40 percent of the free height.
  double most = std::min(kMaxRows, std::max(fitting((in.bottom - in.top) * 2 / 5), kMinRows));
  // The rows there are have no say, so a line always has its list on the same side.
  if (!placed) {
    double margin = below(kMargin).rows > 0 || above(kMargin).rows > 0 ? kMargin : 0;
    double fit_below = below(margin).rows;
    bool enough = fit_below >= std::min(kEnoughRows, most) || fit_below >= above(margin).rows;
    side = enough ? CP_COMPLETION_BELOW : CP_COMPLETION_ABOVE;
  }
  auto at_side = [&](double margin) { return side == CP_COMPLETION_BELOW ? below(margin) : above(margin); };
  Room room = at_side(kMargin);
  if (room.rows <= 0) room = at_side(0);
  double rows = std::min({static_cast<double>(in.rows), most, room.rows});
  if (rows <= 0) return none;

  // An open list never gets narrower, and gets wider only up to the right edge, so that a letter does not move it.
  double free_width = right - left;
  double wanted = std::min(std::clamp(in.width, kMinWidth, kMaxWidth), free_width);
  double least = in.last_width > 0 ? std::min({in.last_width, kMaxWidth, free_width}) : wanted;
  double x = std::max(std::min(in.word_x - in.label_inset, right - least), left);
  double width = std::max(least, std::min(wanted, right - x));
  double height = rows * in.row_height;
  double y = side == CP_COMPLETION_BELOW ? room.edge : room.edge - height;
  // Finite numbers can still give one that is not.
  if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(width) || !std::isfinite(height)) return none;
  return {x, y, width, height, side, static_cast<int32_t>(rows)};
}

}  // namespace codepad::completion
