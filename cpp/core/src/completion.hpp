#pragma once

#include <compare>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "codepad.h"
#include "completion_match.hpp"
#include "document.hpp"
#include "undo.hpp"

namespace codepad {

class Editor;

namespace completion {

enum class Source : uint8_t { kProvider, kName, kWord };

// One suggestion. Its texts point into whatever holds them for as long as the list lives.
struct Item {
  // The same for one label and detail as long as the word lives, and never given to another item.
  int32_t id = 0;
  Source source = Source::kProvider;
  uint8_t kind = 0;
  // 0 the provider's, 1 a name, 2 a word the grammar accepts here, 3 another word.
  uint8_t order = 0;
  // How far its nearest use is from the caret.
  int32_t near = INT32_MAX;
  // Its place in the provider's answer, -1 for another source.
  int32_t index = -1;
  std::u16string_view label;
  std::u16string_view insert;
  std::u16string_view detail;
  std::u16string_view filter;
  std::u16string_view sort;
  // letters_of the filter.
  uint64_t letters = 0;
  // Its own range in the text of the request, -1 for the typed word.
  int32_t start = -1;
  int32_t end = -1;
  uint32_t first_extra = 0;
  uint32_t extra_count = 0;
};

// An edit an item makes elsewhere, in the text of the request.
struct Extra {
  int32_t start = 0;
  int32_t end = 0;
  std::u16string_view text;
};

// What the provider sent. The items and the extra edits point into text.
struct Answer {
  std::u16string text;
  std::vector<Item> items;
  std::vector<Extra> extras;
};

}  // namespace completion

// The suggestions for the word at the caret of one editor. Main thread only.
class Completion {
 public:
  explicit Completion(Editor &editor) : editor_(editor) {}

  void configure(const cp_completion_config &config, std::u16string_view triggers);
  // Every change of the document, once it is in and before the host hears of it. before is the selection it found.
  void edited(const Change &change, int32_t origin, Selection before);
  // The last edit counts as nothing typed: an indent from Tab, or a space at the end of a longer text.
  void forget_typed() { inserted_ = {}; }
  // Undo, redo or setText put another text in place.
  void replaced();

  const cp_completion_state &sync(int32_t flags);
  const cp_completion_state &show(int32_t flags);
  void hide();
  void select(int32_t index);
  int32_t key(int32_t key, int32_t flags);
  bool accept(int32_t id);

  // 0 while closed.
  int32_t count() const { return open_ ? static_cast<int32_t>(rows_.size()) : 0; }
  const completion::Item &row(int32_t index) const {
    return items_[static_cast<size_t>(rows_[static_cast<size_t>(index)].item)];
  }
  // The unit offsets in the row's label that the typed letters matched.
  std::vector<int32_t> matched(int32_t index) const { return completion::matched(word_.typed(), row(index).label); }

  // True while the word at the caret waits for the answer to this request.
  bool wants(int32_t id) const;
  bool request(int32_t id, int32_t out[7], const cp_language **language);
  bool answer(int32_t id, std::unique_ptr<completion::Answer> answer, bool incomplete);

 private:
  struct Word {
    int32_t start = 0;
    int32_t caret = 0;
    std::u16string text;

    int32_t end() const { return start + static_cast<int32_t>(text.size()); }
    std::u16string_view typed() const {
      return std::u16string_view(text).substr(0, static_cast<size_t>(caret - start));
    }
  };
  // Sorted, rows come best match first. Items are kept in the order they have inside a rank.
  struct Row {
    completion::Rank rank;
    int32_t item;
    auto operator<=>(const Row &) const = default;
  };
  // The word and the text a request was made on.
  struct Asked {
    Word word;
    int32_t revision = 0;
    int32_t length = 0;
  };
  struct Range {
    int32_t start;
    int32_t end;
  };

  // What a keyboard typed. Over a selection only its last unit, since only a caret behind that one counts.
  struct Typed {
    int32_t start = 0;
    int32_t end = 0;
    // It was one unit and nothing else.
    bool alone = false;
  };

  // What is new in an edit from a keyboard, empty when it only takes away. before is the selection it found.
  static Typed new_text(const Change &change, Selection before);
  // The app named it, and it was typed: Enter and Tab put in whitespace too.
  bool is_trigger(char16_t unit, bool alone) const;
  // None when the word goes on for more than kMaxSide units on a side of the caret.
  std::optional<Word> word_at(int32_t caret) const;
  // The word at the caret while the list still belongs to it.
  std::optional<Word> own_word() const;
  bool long_enough(const Word &word) const;
  void update(int32_t flags);
  void begin(int32_t reason, const Word &word);
  void follow(const Word &word, bool typed, bool triggered);
  void ask(int32_t reason);
  // The answer at hand does not cover the typed letters.
  bool outdated() const;
  // True when the rows changed.
  bool filter(bool narrow);
  // Puts the answer's items in place of the old ones. Rows on screen keep their place, new ones come below.
  void join(std::unique_ptr<completion::Answer> answer);
  // Opens or closes the list to fit its rows. empty_too: one opened by hand may say that nothing was found.
  void settle(bool may_open, bool empty_too);
  // Ends the word: nothing is kept.
  void close();
  // The user moves the highlight, -1 to none.
  void pick(int32_t index);
  // The highlight a list has by itself: the first row, or none on a strip and with the on-screen keyboard.
  void highlight_first();
  bool is_typed_word(const completion::Item &item) const;
  const completion::Item *find(int32_t id) const;

  Asked asked_now(const Word &word) const;
  // A range outside the word after the edits since the request, or none when one of them changed its text.
  std::optional<Range> moved(Range range) const;
  // What accepting item replaces now that the word is this.
  Range target(const completion::Item &item, const Word &word) const;
  const cp_completion_state &publish();

  Editor &editor_;
  cp_completion_config config_{0, 0, 0, 2};
  std::u16string triggers_;

  // What the last edit from a keyboard typed, empty when there was none or a later edit cut into it.
  Typed inserted_;
  // The start of the word that hide closed, -1 for none.
  int32_t hidden_ = -1;
  bool hidden_had_letters_ = false;
  int32_t flags_ = 0;

  // The word the items belong to, for as long as the caret stays in it.
  bool live_ = false;
  Word word_;
  const cp_language *language_ = nullptr;
  // Opened by hand or by a character, so min_length does not count.
  bool any_length_ = false;
  std::vector<completion::Item> items_;
  std::unique_ptr<completion::Answer> answer_;
  Asked answered_;
  bool incomplete_ = false;
  bool nothing_sent_ = false;
  // The items that match the typed letters, closed or not.
  std::vector<Row> rows_;

  bool open_ = false;
  bool by_hand_ = false;
  bool strip_ = false;
  int32_t selected_ = -1;
  // The user moved the highlight to where it is.
  bool picked_ = false;
  // When the list opened or an answer joined it.
  int64_t changed_at_ = 0;

  // The request nothing has answered, 0 for none.
  int32_t request_ = 0;
  int32_t reason_ = 0;
  Asked asked_;

  int32_t last_request_ = 0;
  int32_t next_id_ = 0;
  bool rows_changed_ = false;
  cp_completion_state state_{.selected = -1};
};

}  // namespace codepad
