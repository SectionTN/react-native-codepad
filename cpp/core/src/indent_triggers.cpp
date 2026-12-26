#include "indent_triggers.hpp"

#include <algorithm>

#include "regex.hpp"
#include "unicode.hpp"

namespace codepad::triggers {
namespace {

char16_t lower(char16_t c) {
  bool upper = (c >= u'A' && c <= u'Z') || (c >= u'\u00C0' && c <= u'\u00DE' && c != u'\u00D7');
  return upper ? static_cast<char16_t>(c + 32) : c;
}

bool matches(const Trigger &t, std::u16string_view line, size_t at) {
  return at + t.text.size() <= line.size() && same(line.substr(at, t.text.size()), t.text, t.ignore_case);
}

bool space(char16_t c) { return c == u' ' || c == u'\t'; }

}  // namespace

bool same(std::u16string_view a, std::u16string_view b, bool ignore_case) {
  return std::equal(a.begin(), a.end(), b.begin(), b.end(),
                    [ignore_case](char16_t x, char16_t y) { return ignore_case ? lower(x) == lower(y) : x == y; });
}

std::optional<First> first_token(const Set &set, std::u16string_view line) {
  size_t start = 0;
  while (start < line.size() && space(line[start])) start++;
  std::optional<First> found;
  for (const Trigger &t : set.triggers) {
    if (!matches(t, line, start)) continue;
    size_t end = start + t.text.size();
    bool word = unicode::is_word_unit(t.text.back());
    if (word && end < line.size() && unicode::is_word_unit(line[end])) continue;
    if (found && found->end >= end) continue;
    found = First{static_cast<uint32_t>(start), static_cast<uint32_t>(end), static_cast<uint32_t>(word ? end : end - 1)};
  }
  return found;
}

bool should_check(const Set &set, std::u16string_view line, uint32_t from, uint32_t to) {
  std::optional<First> first = first_token(set, line);
  if (!first || first->closed_at >= line.size()) return false;
  if (first->closed_at >= from && first->closed_at < to) return true;
  size_t end = line.size();
  while (end > first->end && space(line[end - 1])) end--;
  if (end <= first->end || end - 1 < from || end - 1 >= to) return false;
  if (line[end - 1] == u':') return true;
  for (const Trigger &t : set.triggers) {
    if (unicode::is_word_unit(t.text.back()) || t.text.size() > end - first->end) continue;
    if (matches(t, line.substr(0, end), end - t.text.size())) return true;
  }
  return false;
}

Set parse(std::string_view text) {
  Set out;
  size_t start = 0;
  while (start < text.size()) {
    size_t end = text.find('\n', start);
    if (end == std::string_view::npos) end = text.size();
    std::string_view line = text.substr(start, end - start);
    start = end + 1;
    if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
    std::string_view columns[3];
    for (std::string_view &column : columns) {
      size_t tab = line.find('\t');
      column = line.substr(0, tab);
      line = tab == std::string_view::npos ? std::string_view() : line.substr(tab + 1);
    }
    auto [token, flag, close] = columns;
    if (token.empty()) continue;
    if (flag.empty() || flag == "i") {
      out.triggers.push_back({utf8_to_utf16(token), flag == "i"});
    } else if ((flag == "o" || flag == "oi") && !close.empty()) {
      out.pairs.push_back({std::string(token), utf8_to_utf16(close), flag == "oi"});
    }
  }
  return out;
}

}  // namespace codepad::triggers
