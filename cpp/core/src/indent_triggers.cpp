#include "indent_triggers.hpp"

#include "regex.hpp"

namespace codepad::triggers {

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
