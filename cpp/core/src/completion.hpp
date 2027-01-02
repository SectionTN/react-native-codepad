#pragma once

#include <compare>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "codepad.h"
#include "completion_match.hpp"
#include "completion_place.hpp"
#include "decorations.hpp"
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
  // 0 the provider's, 1 a name, 2 a word the grammar may take here, 3 one it has no token for, 4 one it refuses here.
  // 5 a name behind a sign that starts words of its own.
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
  // letters_of the filter, maybe with some bits more.
  uint64_t letters = 0;
  // How much of the label stands before the typed word already.
  int32_t lead = 0;
  // The signs that end the insert, left out when they stand behind the word already.
  int32_t behind = 0;
  // Its own range in the text of the request, -1 for the typed word.
  int32_t start = -1;
  int32_t end = -1;
  uint32_t first_extra = 0;
  uint32_t extra_count = 0;
  // The insert may hold placeholders, see snippet::read.
  bool snippet = false;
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

  // snapshot is the latest or nullptr, and is not kept.
  const cp_completion_state &sync(const cp_snapshot *snapshot, int32_t flags);
  const cp_completion_state &show(const cp_snapshot *snapshot, int32_t flags);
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
  std::vector<int32_t> matched(int32_t index) const;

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
  using Range = OffsetRange;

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
  // The signs a word can hold in the editor's language.
  std::u16string_view editor_signs() const;
  // None when the word goes on for more than kMaxSide units on a side of the caret.
  std::optional<Word> word_at(int32_t caret) const;
  // The word at the caret while the list still belongs to it.
  std::optional<Word> own_word() const;
  // It has min_length units, and one of them is no sign. The first of those is no digit.
  bool long_enough(const Word &word) const;
  void update(const cp_snapshot *snapshot, int32_t flags);
  void begin(int32_t reason, const Word &word);
  // Reads what surrounds the word once per word, from the first snapshot that has its start, then lets the list open.
  void arrive(const cp_snapshot *snapshot);
  // False while the snapshot lacks the word, and when it is no word in the language found there.
  bool read_place(const cp_snapshot *snapshot);
  std::optional<Place> place_in(const cp_snapshot &snapshot) const;
  // Fills own_, in order, with what the editor suggests itself. place is null when no snapshot has the word.
  void read_own(const Place *place);
  void add_words(const Place *place);
  // Puts the names in own_, in place of those there. The words in it stay.
  void add_names();
  // A # before the word starts a private name, and only such a name can stand there.
  bool behind_private_sign() const;
  // The names at hand were cut short and the typed word itself may be one that was left out.
  bool lacks_typed_name() const;
  // Reads the names again when the ones at hand may lack one for the typed letters that belongs near the top.
  // narrow: no other rows than the ones there can match. True when it did.
  bool renew(const cp_snapshot *snapshot, bool narrow);
  // One suggestion of the editor's own. The label lives as long as the word.
  completion::Item &add(completion::Source source, std::u16string_view label, int32_t near, uint8_t order,
                        uint64_t letters);
  // More is still to come.
  bool loading() const { return request_ != 0 || asks_ || (by_hand_ && !placed_); }
  void follow(const Word &word, bool typed, bool triggered, const cp_snapshot *snapshot);
  void ask(int32_t reason);
  // The answer at hand does not cover the typed letters.
  bool outdated() const;
  // True when the rows changed.
  bool filter(bool narrow);
  // Puts sent, in order, in place of the provider's items. Rows on screen keep their place, new ones come below.
  void join(std::vector<completion::Item> sent);
  // Puts own_ in place of the editor's own items. The rows have to be found again.
  void replace_own();
  // An id no other item of this word has.
  int32_t take_id();
  // Opens or closes the list to fit its rows. empty_too: one opened by hand may say that nothing was found.
  void settle(bool may_open, bool empty_too);
  // Ends the word: nothing is kept.
  void close();
  // The user moves the highlight, -1 to none.
  void pick(int32_t index);
  // The highlight a list has by itself: the first row, or none on a strip and with the on-screen keyboard.
  void highlight_first();
  // What accepting item puts in for the word: its insert, without the signs that stand behind the word already.
  std::u16string_view insert_of(const completion::Item &item, const Word &word) const;
  // The word is what item puts in, and nothing is left to fill in there.
  bool typed_in_full(const completion::Item &item) const;
  bool is_typed_word(const completion::Item &item) const;
  const completion::Item *find(int32_t id) const;

  Asked asked_now(const Word &word) const;
  // A range outside the word after the edits since the request, or none when one of them changed its text.
  std::optional<Range> moved(Range range) const;
  // Whether offsets of the last answer can be found in the text.
  bool knows_answer() const;
  // What accepting item replaces, the word when its own range is lost.
  Range replaced(const completion::Item &item, const Word &word) const;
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

  // What the word can hold besides name units. It points into a language, and those are never freed.
  std::u16string_view signs_;

  // The word the items belong to, for as long as the caret stays in it.
  bool live_ = false;
  Word word_;
  // The editor's, which closes the list when it changes.
  const cp_language *language_ = nullptr;
  // What surrounds the word is known. Until then the list has no rows and no request goes out.
  bool placed_ = false;
  const cp_language *language_at_ = nullptr;
  Inside inside_ = Inside::kCode;
  // A key typed the word as it is, so the list may open once it is placed.
  bool opens_ = false;
  // The provider is to be asked once the word is placed.
  bool asks_ = false;
  // Nothing of the editor's own shows: it is off, or a character opened the list and the word is still too short.
  bool provider_only_ = false;
  // Opened by hand or by a character, so min_length does not count.
  bool any_length_ = false;
  std::vector<completion::Item> items_;
  // The editor's own suggestions, the ones the provider has too included.
  std::vector<completion::Item> own_;
  // What the labels of the names in own_ point into.
  std::shared_ptr<const void> labels_;
  // Names that a letter took out of items_, with texts of their own. Their ids count until the word ends.
  std::vector<completion::Item> dropped_;
  std::deque<std::u16string> dropped_labels_;
  // The typed letters those names were read for, and whether they were all there are.
  std::u16string named_;
  bool all_named_ = true;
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
