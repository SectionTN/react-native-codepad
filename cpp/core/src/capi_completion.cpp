// The suggestion list's half of the C API in codepad.h.

#include <algorithm>
#include <cstddef>
#include <memory>
#include <optional>
#include <string_view>
#include <vector>

#include "codepad.h"
#include "completion.hpp"
#include "completion_box.hpp"
#include "editor.hpp"

using codepad::Completion;
using codepad::completion::Answer;
using codepad::completion::Extra;
using codepad::completion::Item;

namespace {

constexpr size_t kRowInts = 7;
constexpr size_t kItemInts = 10;
constexpr size_t kExtraInts = 3;

// Takes the texts of an answer one after the other.
class Texts {
 public:
  explicit Texts(std::u16string_view left) : left_(left) {}

  // -1 is no text. False when the length is not in what is left.
  bool take(int32_t length, std::optional<std::u16string_view> &out) {
    out.reset();
    if (length == -1) return true;
    if (length < 0 || static_cast<size_t>(length) > left_.size()) return false;
    out = left_.substr(0, static_cast<size_t>(length));
    left_.remove_prefix(static_cast<size_t>(length));
    return true;
  }

 private:
  std::u16string_view left_;
};

// nullptr for a malformed buffer.
std::unique_ptr<Answer> read_answer(const int32_t *ints, size_t count, std::u16string_view text) {
  auto answer = std::make_unique<Answer>();
  answer->text = text;
  Texts texts(answer->text);
  answer->items.reserve(count / kItemInts);
  int32_t index = 0;
  for (size_t at = 0; at < count; index++) {
    if (count - at < kItemInts) return nullptr;
    const int32_t *in = ints + at;
    at += kItemInts;
    std::optional<std::u16string_view> fields[5];
    for (int i = 0; i < 5; i++) {
      if (!texts.take(in[i], fields[i])) return nullptr;
    }
    int32_t extras = in[9];
    if (extras < 0 || static_cast<size_t>(extras) > (count - at) / kExtraInts) return nullptr;
    Item item;
    item.index = index;
    item.kind = static_cast<uint8_t>(in[5] < 0 || in[5] > CP_COMPLETION_TEXT ? CP_COMPLETION_TEXT : in[5]);
    item.snippet = in[6] != 0;
    item.start = in[7];
    item.end = in[8];
    item.first_extra = static_cast<uint32_t>(answer->extras.size());
    item.extra_count = static_cast<uint32_t>(extras);
    for (int32_t i = 0; i < extras; i++, at += kExtraInts) {
      std::optional<std::u16string_view> inserted;
      if (!texts.take(ints[at + 2], inserted)) return nullptr;
      answer->extras.push_back(Extra{ints[at], ints[at + 1], inserted.value_or(std::u16string_view())});
    }
    item.label = fields[0].value_or(std::u16string_view());
    if (item.label.empty()) continue;
    item.insert = fields[1].value_or(item.label);
    item.detail = fields[2].value_or(std::u16string_view());
    item.filter = fields[3].value_or(item.label);
    item.sort = fields[4].value_or(item.label);
    answer->items.push_back(item);
  }
  return answer;
}

}  // namespace

extern "C" {

void cp_completion_configure(cp_editor *editor, const cp_completion_config *config, const cp_unit *signs,
                             uint32_t length) {
  std::u16string_view triggers;
  if (signs != nullptr) triggers = {reinterpret_cast<const char16_t *>(signs), length};
  editor->completion.configure(*config, triggers);
}

void cp_completion_sync(cp_editor *editor, const cp_snapshot *snapshot, int32_t flags, cp_completion_state *out) {
  *out = editor->completion.sync(snapshot, flags);
}

void cp_completion_show(cp_editor *editor, const cp_snapshot *snapshot, int32_t flags, cp_completion_state *out) {
  *out = editor->completion.show(snapshot, flags);
}

void cp_completion_hide(cp_editor *editor) { editor->completion.hide(); }

void cp_completion_select(cp_editor *editor, int32_t index) { editor->completion.select(index); }

int32_t cp_completion_key(cp_editor *editor, int32_t key, int32_t flags) { return editor->completion.key(key, flags); }

int32_t cp_completion_accept(cp_editor *editor, int32_t id) { return editor->completion.accept(id) ? 1 : 0; }

uint32_t cp_completion_rows(const cp_editor *editor, int32_t first, int32_t count, int32_t *out, uint32_t cap,
                            cp_unit *text_out, uint32_t text_cap, uint32_t *text_len) {
  const Completion &list = editor->completion;
  int32_t from = std::clamp(first, 0, list.count());
  int32_t to = from + std::clamp(count, 0, list.count() - from);
  std::vector<std::vector<int32_t>> matched;
  size_t ints = 0;
  size_t units = 0;
  for (int32_t i = from; i < to; i++) {
    matched.push_back(list.matched(i));
    ints += kRowInts + matched.back().size();
    units += list.row(i).label.size() + list.row(i).detail.size();
  }
  *text_len = static_cast<uint32_t>(units);
  if (ints > cap || units > text_cap) return static_cast<uint32_t>(ints);
  auto *text = reinterpret_cast<char16_t *>(text_out);
  for (int32_t i = from; i < to; i++) {
    const Item &item = list.row(i);
    const std::vector<int32_t> &at = matched[static_cast<size_t>(i - from)];
    const int32_t head[kRowInts] = {item.id,
                                    static_cast<int32_t>(item.source),
                                    item.kind,
                                    item.index,
                                    static_cast<int32_t>(item.label.size()),
                                    static_cast<int32_t>(item.detail.size()),
                                    static_cast<int32_t>(at.size())};
    out = std::copy(std::begin(head), std::end(head), out);
    out = std::copy(at.begin(), at.end(), out);
    text = std::copy(item.label.begin(), item.label.end(), text);
    text = std::copy(item.detail.begin(), item.detail.end(), text);
  }
  return static_cast<uint32_t>(ints);
}

int32_t cp_completion_request(cp_editor *editor, int32_t id, int32_t out[7], const cp_language **language) {
  return editor->completion.request(id, out, language) ? 1 : 0;
}

int32_t cp_completion_answer(cp_editor *editor, int32_t id, const int32_t *items, uint32_t count, const cp_unit *text,
                             uint32_t length, int32_t incomplete) {
  if (!editor->completion.wants(id)) return 0;
  std::u16string_view units;
  if (text != nullptr) units = {reinterpret_cast<const char16_t *>(text), length};
  std::unique_ptr<Answer> answer = read_answer(items, count, units);
  return answer && editor->completion.answer(id, std::move(answer), incomplete != 0) ? 1 : 0;
}

void cp_completion_fit_box(const cp_completion_box_in *in, cp_completion_box *out) {
  *out = codepad::completion::fit_box(*in);
}

}  // extern "C"
