#pragma once

#include <tree_sitter/api.h>

#include <algorithm>
#include <cstdint>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace codepad {

// The words of a language and what its names look like, as completions.txt lists them.
struct Words {
  struct Word {
    // As the file spells it, signs included.
    std::u16string text;
    // The signs in front of the word, in units, and the ones behind it.
    int32_t front = 0;
    int32_t behind = 0;
    // Where the part behind its last inner sign starts, front when it has none: sealed in non-sealed.
    int32_t last_part = 0;
    uint64_t letters = 0;
    // The token the grammar reads it as, 0 when it reads it like any other name.
    TSSymbol symbol = 0;
  };
  // What can follow a token that reaches into what stands before it, such as the dot of foo.bar.
  struct After {
    std::u16string token;
    std::vector<std::u16string> words;
    bool takes(const Word &word) const { return std::find(words.begin(), words.end(), word.text) != words.end(); }
  };
  std::vector<Word> words;
  // The longer tokens first.
  std::vector<After> after;
  // By symbol id, the nodes whose text is a name.
  std::vector<bool> names;
  // By symbol id, the nodes that hold prose, such as the text between two tags.
  std::vector<bool> text;
  // Some of those names begin with #, such as a private field.
  bool private_names = false;
  // What a word can hold besides letters, digits and underscore.
  std::u16string signs;
  // Ids of a token that has several, each with the one a word carries.
  std::vector<std::pair<TSSymbol, TSSymbol>> twins;
  // The units before a word that lead and access look at.
  int32_t reach = 0;

  bool holds(char16_t unit) const;
  // The units of word that before ends with, up to one of its signs. None when its signs in front are not there.
  std::optional<int32_t> lead(const Word &word, std::u16string_view before) const;
  // The member access before ends with, null when it ends with none.
  const After *access(std::u16string_view before) const;
};

Words parse_words(std::string_view text, const TSLanguage *language);

// The words of a language, read on first use since most editors suggest none. Any thread may ask.
class LazyWords {
 public:
  // Before the language is shared.
  void set(std::string_view text) { text_ = text; }
  const Words &get(const TSLanguage *language);

 private:
  std::string text_;
  std::once_flag once_;
  Words words_;
};

}  // namespace codepad
