#include "nearby.hpp"

#include <algorithm>
#include <atomic>

#include "tree.hpp"

namespace codepad {
namespace {

// Reusing a sibling costs about a microsecond, so a shorter list stays whole.
constexpr int32_t kLongList = 256;
#ifdef CODEPAD_TEST_HOOKS
std::atomic<int32_t> long_list{kLongList};
#else
constexpr int32_t long_list = kLongList;
#endif
// Siblings sharing one line are stepped over up to this many, past it the list stays whole.
constexpr int32_t kSharedLineSteps = 256;

struct FarLines {
  const Document &doc;
  uint32_t from;
  uint32_t to;
  std::vector<LineRun> runs;

  int32_t row(uint32_t byte) const { return doc.line_at(std::min(static_cast<uint32_t>(units(byte)), doc.length())); }
  int32_t first_row(TSNode n) const { return row(ts_node_start_byte(n)); }
  // The line of the last unit, so a node that ends with its line break stays on its own line.
  int32_t last_row(TSNode n) const {
    uint32_t end = ts_node_end_byte(n);
    return row(end > ts_node_start_byte(n) ? end - bytes(1) : end);
  }

  // The first child for which past holds, by bisection. Tree-sitter's search by byte finds nothing when a hidden token,
  // such as Go's line end, reaches past the byte.
  template <typename Past>
  static int32_t first_child(TSNode list, int32_t count, Past past) {
    int32_t low = 0;
    int32_t high = count;
    while (low < high) {
      int32_t mid = low + (high - low) / 2;
      if (past(ts_node_child(list, static_cast<uint32_t>(mid)))) {
        high = mid;
      } else {
        low = mid + 1;
      }
    }
    return low;
  }

  // Children [k, m) are far. The run starts and ends between two children that share no line.
  void leave_out(TSNode list, int32_t k, int32_t m) {
    auto shares = [&](int32_t i) {
      return first_row(ts_node_child(list, static_cast<uint32_t>(i))) <=
             last_row(ts_node_child(list, static_cast<uint32_t>(i - 1)));
    };
    int32_t steps = 0;
    while (k < m && shares(k)) {
      if (++steps > kSharedLineSteps) return;
      k++;
    }
    while (k < m && shares(m)) {
      if (++steps > kSharedLineSteps) return;
      m--;
    }
    if (k >= m) return;
    LineRun run{first_row(ts_node_child(list, static_cast<uint32_t>(k))),
                first_row(ts_node_child(list, static_cast<uint32_t>(m)))};
    if (run.first < run.second) runs.push_back(run);
  }

  // The first child of [k, m) that may hold a bracket left open, whose lines are its siblings, or m.
  static int32_t first_broken(TSNode list, int32_t k, int32_t m) {
    if (!ts_node_has_error(list)) return m;
    bool loose = ts_node_is_error(list);
    TSTreeCursor cursor = ts_tree_cursor_new(list);
    int32_t i = 0;
    for (bool more = ts_tree_cursor_goto_first_child(&cursor); more && i < m; i++) {
      TSNode child = ts_tree_cursor_current_node(&cursor);
      if (i >= k && (ts_node_is_error(child) || (loose && !ts_node_is_named(child)))) break;
      more = ts_tree_cursor_goto_next_sibling(&cursor);
    }
    ts_tree_cursor_delete(&cursor);
    return std::min(i, m);
  }

  void visit(TSNode root) {
    std::vector<TSNode> stack{root};
    while (!stack.empty()) {
      TSNode node = stack.back();
      stack.pop_back();
      auto count = static_cast<int32_t>(ts_node_child_count(node));
      if (count == 0) continue;
      // Children [near, end) touch the lines.
      int32_t near = first_child(node, count, [this](TSNode n) { return ts_node_end_byte(n) >= from; });
      int32_t end = first_child(node, count, [this](TSNode n) { return ts_node_start_byte(n) > to; });
      // A child inside the lines is kept whole. One that reaches out of them, the first or the last, may be a long list.
      for (int32_t i = near; i < end; i += std::max(end - near - 1, 1)) {
        TSNode child = ts_node_child(node, static_cast<uint32_t>(i));
        if (ts_node_start_byte(child) < from || ts_node_end_byte(child) > to) stack.push_back(child);
      }
      if (count <= long_list) continue;
      // One neighbor on each side stays, so the parser sees what follows the lines.
      leave_out(node, 2, first_broken(node, 2, std::max(near - 1, 2)));
      leave_out(node, std::min(end + 1, count - 2), count - 2);
    }
  }
};

}  // namespace

std::vector<LineRun> far_lines(TSNode root, const Document &doc, int32_t first, int32_t last) {
  FarLines far{doc, bytes(doc.line_start(first)), bytes(doc.line_end(last)), {}};
  far.visit(root);
  std::sort(far.runs.begin(), far.runs.end());
  return far.runs;
}

std::vector<int32_t> without_lines(const std::vector<int32_t> &ranges6, const std::vector<LineRun> &runs,
                                   const Document &doc) {
  std::vector<int32_t> out;
  for (size_t i = 0; i + 5 < ranges6.size(); i += 6) {
    int32_t start = ranges6[i];
    int32_t end = ranges6[i + 1];
    cp_point point{ranges6[i + 2], ranges6[i + 3]};
    for (const LineRun &run : runs) {
      auto a = static_cast<int32_t>(doc.line_start(run.first));
      auto b = static_cast<int32_t>(doc.line_start(run.second));
      if (b <= start || a >= end) continue;
      if (a > start) out.insert(out.end(), {start, a, point.line, point.column, run.first, 0});
      start = b;
      point = {run.second, 0};
    }
    if (start < end) out.insert(out.end(), {start, end, point.line, point.column, ranges6[i + 4], ranges6[i + 5]});
  }
  return out;
}

}  // namespace codepad

#ifdef CODEPAD_TEST_HOOKS
extern "C" void cp_test_set_long_list(int32_t children) {
  codepad::long_list = children > 0 ? children : codepad::kLongList;
}
#endif
