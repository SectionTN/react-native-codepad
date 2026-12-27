// The half of the C API in codepad.h that belongs to the stops of a snippet.

#include <algorithm>
#include <cstdint>
#include <string_view>
#include <vector>

#include "codepad.h"
#include "editor.hpp"
#include "snippet.hpp"

using codepad::SnippetState;

extern "C" {

void cp_snippet_state(const cp_editor *editor, cp_snippet *out) {
  *out = cp_snippet{};
  out->version = editor->snippets.version();
  if (!editor->snippets.active()) return;
  const SnippetState::Level &level = editor->snippets.top();
  const SnippetState::Stop &stop = level.stops[level.current];
  out->active = 1;
  out->has_previous = level.beside(false) != 0 ? 1 : 0;
  out->next_is_last = level.beside(true) == 0 ? 1 : 0;
  out->start = stop.start;
  out->end = stop.end;
}

int32_t cp_snippet_move(cp_editor *editor, int32_t forward) { return editor->snippets.move(forward != 0) ? 1 : 0; }

void cp_snippet_end(cp_editor *editor) { editor->snippets.end(); }

uint32_t cp_snippet_ranges(const cp_editor *editor, int32_t *out, uint32_t cap) {
  std::vector<int32_t> ranges = editor->snippets.ranges();
  if (out != nullptr && ranges.size() <= cap) std::copy(ranges.begin(), ranges.end(), out);
  return static_cast<uint32_t>(ranges.size());
}

#ifdef CODEPAD_TEST_HOOKS
uint32_t cp_test_snippet(const cp_unit *text, uint32_t length, int32_t *out, uint32_t cap, cp_unit *text_out,
                         uint32_t text_cap, uint32_t *text_len) {
  std::u16string_view source;
  if (text != nullptr) source = {reinterpret_cast<const char16_t *>(text), length};
  codepad::snippet::Read read = codepad::snippet::read(source, u"", u"\t");
  *text_len = static_cast<uint32_t>(read.text.size());
  size_t ints = read.stops.size() * 3;
  if (ints > cap || read.text.size() > text_cap) return static_cast<uint32_t>(ints);
  for (const codepad::snippet::Stop &stop : read.stops) {
    *out++ = stop.number;
    *out++ = stop.start;
    *out++ = stop.end;
  }
  std::copy(read.text.begin(), read.text.end(), reinterpret_cast<char16_t *>(text_out));
  return static_cast<uint32_t>(ints);
}
#endif

}  // extern "C"
