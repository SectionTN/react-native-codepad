#include "completion_words.hpp"

#include <algorithm>
#include <unordered_map>

#include "completion_match.hpp"
#include "regex.hpp"
#include "tree.hpp"
#include "unicode.hpp"

namespace codepad {
namespace {

// The SQL grammar names its tokens this way.
constexpr std::string_view kKeyword = "keyword_";
// No language has this word, so what a grammar reads it as is what it reads any name as.
constexpr std::u16string_view kNoWord = u"zqxj";

int32_t as_int(size_t n) { return static_cast<int32_t>(n); }

// The token text is when nothing stands around it, 0 when it is none or not one.
TSSymbol read_alone(TSParser *parser, std::u16string_view text) {
  uint32_t size = bytes(as_int(text.size()));
  Tree tree(ts_parser_parse_string_encoding(parser, nullptr, reinterpret_cast<const char *>(text.data()), size,
                                            TSInputEncodingUTF16LE));
  if (!tree) return 0;
  TSNode node = ts_node_descendant_for_byte_range(ts_tree_root_node(tree.get()), 0, size);
  while (ts_node_child_count(node) == 1) node = ts_node_child(node, 0);
  bool whole = ts_node_start_byte(node) == 0 && ts_node_end_byte(node) == size;
  if (!whole || ts_node_child_count(node) > 0 || ts_node_is_error(node)) return 0;
  return ts_node_grammar_symbol(node);
}

// The columns of a line behind its first tab.
std::vector<std::string_view> columns(std::string_view line) {
  std::vector<std::string_view> out;
  for (size_t tab = line.find('\t'); tab != std::string_view::npos;) {
    size_t next = line.find('\t', tab + 1);
    out.push_back(line.substr(tab + 1, next == std::string_view::npos ? next : next - tab - 1));
    tab = next;
  }
  return out;
}

}  // namespace

bool Words::holds(char16_t unit) const {
  return unicode::is_name_unit(unit) || signs.find(unit) != std::u16string::npos;
}

std::optional<int32_t> Words::lead(const Word &word, std::u16string_view before) const {
  for (int32_t n = word.last_part; n >= word.front; n--) {
    auto size = static_cast<size_t>(n);
    // A part starts right behind a sign.
    if (n > word.front && (holds(word.text[size - 1]) || !holds(word.text[size]))) continue;
    if (size > before.size()) continue;
    std::u16string_view there = before.substr(before.size() - size);
    bool same = std::equal(there.begin(), there.end(), word.text.begin(),
                           [](char16_t a, char16_t b) { return unicode::fold(a) == unicode::fold(b); });
    // The start of a longer word is no part of this one.
    bool cut = n > 0 && holds(word.text[0]) && size < before.size() && holds(before[before.size() - size - 1]);
    if (same && !cut) return n;
  }
  return std::nullopt;
}

const Words::After *Words::access(std::u16string_view before) const {
  // Two dots are a range or a spread.
  if (before.ends_with(u"..")) return nullptr;
  auto ends_it = [&](const After &a) {
    if (!before.ends_with(a.token)) return false;
    std::u16string_view rest = before.substr(0, before.size() - a.token.size());
    if (!holds(a.token.front()) || rest.empty()) return true;
    // The import. of ximport. and foo.import. is only its dot.
    return !holds(rest.back()) && (rest.back() != u'.' || rest.ends_with(u".."));
  };
  auto found = std::find_if(after.begin(), after.end(), ends_it);
  return found == after.end() ? nullptr : &*found;
}

Words parse_words(std::string_view text, const TSLanguage *language) {
  Words out;
  // A package made before there was a word list.
  bool listed = !text.empty();
  std::vector<std::string_view> spelled;
  std::vector<std::string_view> names;
  std::vector<std::string_view> text_types;
  while (!text.empty()) {
    size_t end = std::min(text.find('\n'), text.size());
    std::string_view line = text.substr(0, end);
    text.remove_prefix(std::min(end + 1, text.size()));
    if (line.empty()) continue;
    if (line.find('\t') == std::string_view::npos) {
      spelled.push_back(line);
    } else if (line.starts_with("names\t")) {
      names = columns(line);
    } else if (line.starts_with("text\t")) {
      text_types = columns(line);
    } else if (line.starts_with("after\t")) {
      std::vector<std::string_view> parts = columns(line);
      if (parts.front().empty()) continue;
      Words::After &after = out.after.emplace_back(Words::After{utf8_to_utf16(parts.front()), {}});
      for (size_t i = 1; i < parts.size(); i++) after.words.push_back(utf8_to_utf16(parts[i]));
      // Two more units tell what stands before a token such as import.
      out.reach = std::max(out.reach, as_int(after.token.size()) + 2);
    } else if (line.starts_with("signs\t")) {
      out.signs = utf8_to_utf16(columns(line).front());
    }
  }
  std::stable_sort(out.after.begin(), out.after.end(),
                   [](const Words::After &a, const Words::After &b) { return a.token.size() > b.token.size(); });
  uint32_t symbols = ts_language_symbol_count(language);
  out.names.resize(symbols);
  out.text.resize(symbols);
  std::unordered_map<std::string_view, TSSymbol> tokens;
  for (uint32_t i = 0; i < symbols; i++) {
    auto symbol = static_cast<TSSymbol>(i);
    std::string_view name = ts_language_symbol_name(language, symbol);
    if (ts_language_symbol_type(language, symbol) == TSSymbolTypeAnonymous) {
      auto [first, added] = tokens.emplace(name, symbol);
      if (!added) out.twins.emplace_back(symbol, first->second);
    } else {
      out.names[i] = listed ? std::find(names.begin(), names.end(), name) != names.end()
                            : name.ends_with("name") || name.find("identifier") != std::string_view::npos;
      if (out.names[i] && name.starts_with("private")) out.private_names = true;
      out.text[i] = std::find(text_types.begin(), text_types.end(), name) != text_types.end();
      if (name.starts_with(kKeyword)) tokens.emplace(name.substr(kKeyword.size()), symbol);
    }
  }
  Parser parser;
  TSSymbol any_name = 0;
  // Only what the names do not tell is worth a parse.
  auto alone = [&](const std::u16string &word) -> TSSymbol {
    if (!parser) {
      parser.reset(ts_parser_new());
      ts_parser_set_language(parser.get(), language);
      any_name = read_alone(parser.get(), kNoWord);
    }
    TSSymbol symbol = read_alone(parser.get(), word);
    return symbol == any_name || out.names[symbol] ? 0 : symbol;
  };
  for (std::string_view line : spelled) {
    Words::Word word;
    word.text = utf8_to_utf16(line);
    int32_t size = as_int(word.text.size());
    auto holds = [&](int32_t i) { return out.holds(word.text[static_cast<size_t>(i)]); };
    while (word.front < size && !holds(word.front)) word.front++;
    if (word.front == size) continue;
    while (!holds(size - 1 - word.behind)) word.behind++;
    word.last_part = size - word.behind;
    while (word.last_part > word.front && holds(word.last_part - 1)) word.last_part--;
    word.letters = completion::letters_of(word.text);
    auto token = tokens.find(line);
    word.symbol = token != tokens.end() ? token->second : alone(word.text);
    // One more unit tells whether the part before the word starts a word of its own.
    out.reach = std::max(out.reach, word.last_part + 1);
    out.words.push_back(std::move(word));
  }
  return out;
}

const Words &LazyWords::get(const TSLanguage *language) {
  std::call_once(once_, [&] {
    words_ = parse_words(text_, language);
    text_ = std::string();
  });
  return words_;
}

}  // namespace codepad
