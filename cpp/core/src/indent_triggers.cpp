#include "indent_triggers.hpp"

#include "regex.hpp"

namespace codepad::triggers {

std::vector<Trigger> parse(std::string_view text) {
  std::vector<Trigger> out;
  size_t start = 0;
  while (start < text.size()) {
    size_t end = text.find('\n', start);
    if (end == std::string_view::npos) end = text.size();
    std::string_view line = text.substr(start, end - start);
    start = end + 1;
    if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
    bool ignore_case = line.size() > 2 && line.substr(line.size() - 2) == "\ti";
    if (ignore_case) line.remove_suffix(2);
    if (line.empty()) continue;
    out.push_back({utf8_to_utf16(line), ignore_case});
  }
  return out;
}

}  // namespace codepad::triggers
