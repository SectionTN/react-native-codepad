#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "decorations.hpp"
#include "document.hpp"
#include "undo.hpp"

namespace codepad {

class Editor;

namespace snippet {

struct Stop {
  // 0 is where the caret goes at the end.
  int32_t number = 0;
  int32_t start = 0;
  int32_t end = 0;
  // The index of the one it lies in, -1 for none.
  int32_t parent = -1;
};

// A suggestion's text with its stops, in the order of the text, one that holds others before them.
struct Read {
  std::u16string text;
  std::vector<Stop> stops;

  // Nothing is left to fill in: no stop, or one at the end.
  bool plain() const {
    return stops.empty() || (stops.size() == 1 && stops[0].start == static_cast<int32_t>(text.size()));
  }
};

// indent goes behind each line break, unit in place of each tab at the start of a line. What does not fit stays plain.
Read read(std::u16string_view source, std::u16string_view indent, std::u16string_view unit);

}  // namespace snippet

// Who made an edit.
enum class EditBy : uint8_t {
  kKeyboard,
  // By the keyboard too. Its indent can end like the spaces it takes along, and is still new to the end.
  kEnter,
  kApp,
  // The text of a suggestion, in place of the word at the caret.
  kAccept,
  // What a suggestion changes away from the word, an import above it for one.
  kExtra,
  // One step of an undo or a redo.
  kHistory,
  // With the origin of an undo or a redo through the edit calls, which is in no undo step.
  kUnrecorded,
};

// Where the copy of a linked stop stands, seen from the caret.
enum class CopyAt : uint8_t { kBehind, kAhead, kAround };

// The snippets in progress at one moment.
struct SnippetState {
  struct Stop {
    // What happened to its text since the linked ones were equal.
    enum class Text : uint8_t {
      kSame,
      // The others take it over.
      kLeads,
      // The app changed it.
      kOther,
      // An edit crossed its edge.
      kCut,
      // It has the new text, and some of the others do not yet.
      kWaits,
    };

    int32_t number = 0;
    int32_t start = 0;
    int32_t end = 0;
    int32_t parent = -1;
    Text text = Text::kSame;
  };

  // One accepted suggestion. The first stop is the whole insert, and its end is the last stop when the text has no $0.
  struct Level {
    uint32_t id = 0;
    size_t current = 0;
    std::vector<Stop> stops;

    bool within(size_t stop, size_t outer) const;
    // The current stop and those it lies in, whose text the user is changing.
    bool live(size_t stop) const { return within(current, stop); }
    // A copy of one of those.
    bool follows(size_t stop) const;
    // A linked stop has a text the others do not have yet.
    bool link_changed() const;
    // The changed stop to look at next, 0 for none. all counts those that wait too.
    size_t changed(bool all) const;
    // Its text goes into the others. One that only the app changed takes over theirs or leaves the link.
    bool leads(size_t stop) const;
    // The stop its text is compared with: one the user is changing, else one nobody touched, else any. 0 for none.
    size_t linked_to(size_t stop) const;
    // The first stop of the next number, or of the one before. 0 for none.
    size_t beside(bool forward) const;
    Selection last() const;
    // From the first stop to the end, which is what the current stop of the snippet around it has to hold.
    Selection span() const { return {stops[1].start, stops[0].end}; }
  };

  std::vector<Level> levels;
  // The length of the text the offsets belong to.
  uint32_t length = 0;
};

// The stops of the accepted suggestions of one editor, the innermost last. Main thread only.
class Snippets {
 public:
  explicit Snippets(Editor &editor) : editor_(editor) {}

  bool active() const { return !levels_.empty(); }
  int32_t version() const { return version_; }
  // The innermost one, with active only.
  const SnippetState::Level &top() const { return levels_.back(); }
  // Start, end and CP_SNIPPET flags of every stop.
  std::vector<int32_t> ranges() const;
  // Where the current stop ends when the caret is in it.
  std::optional<int32_t> end_at(int32_t caret) const;

  // The copies of every stop the caret is in, those of the snippets around it included.
  std::vector<OffsetRange> copies() const;

  // A read text went in at an offset. Returns what is selected now. Without a numbered stop nothing starts.
  Selection begin(int32_t at, const snippet::Read &read);
  // True when the key was used up.
  bool move(bool forward);
  void end();
  // Forgets all without a last look at the copies, for a text that is about to be replaced.
  void clear();

  // Every change of the document but a copy, once it is in and before the host hears of it.
  void edited(const Change &change, EditBy by);
  // The selection moved, by hand or with an edit whose copies are written. Ends the snippets it left.
  void selected(Selection selection, bool by_hand);
  // Brings the copies in line, then looks where the caret is. Those in front of it wait for the end of a host's group.
  void follow();
  // The change that follow asked for is in.
  void wrote(const Change &change);
  // A selection that leaves the current stop, once all the copies are written.
  Selection leave(Selection next);

  // Null without a snippet.
  std::shared_ptr<const SnippetState> saved() const;
  // Undo or redo is done. It brings back stops, never a snippet that ended. Null ends all.
  void restore(const SnippetState *state);

 private:
  using Stop = SnippetState::Stop;
  using Level = SnippetState::Level;

  // A change, and the part of it between what its two texts begin and end with alike.
  struct Edit;

  // False when nothing of the insert is left.
  bool map(Level &level, const Edit &edit, EditBy by);
  // Moves the start of the current stop back to where the word of an accept starts, which can be in front of it.
  static void reach(Level &level, int32_t start);
  // The edit is in the stop owner, its edges included.
  void map_in(Level &level, const Edit &edit, size_t owner);
  bool map_around(Level &level, const Edit &edit, EditBy by);
  // Keeps every stop inside its parent and behind the one before it.
  void tidy(Level &level);
  // The stops under it stay when keep_inner is set.
  static void remove(Level &level, size_t stop, bool keep_inner);
  // Finds the stop the selection is in. False without one.
  static bool choose(Level &level, Selection selection, bool by_hand);
  // When the copies are too long, none is written and the snippet ends. all takes those that wait along.
  void write_copies(bool all);
  // False when the copies still to write are too long, those that wait and those of a stop around a copy included.
  bool fits() const;
  std::u16string text_of(const Stop &stop) const;
  // Copies one changed stop. False when nothing in the level changed.
  bool write_next(size_t level, bool all);

  Editor &editor_;
  std::vector<Level> levels_;
  std::vector<int32_t> behind_;
  uint32_t next_id_ = 0;
  int32_t version_ = 0;
  // Counts what follow did not do itself, so it notices the edits of a listener.
  uint32_t outside_ = 0;
  bool writing_ = false;
  // The stop that is being written.
  size_t level_ = 0;
  size_t stop_ = 0;
  CopyAt place_ = CopyAt::kBehind;
  // The selections leave moves along, more than one when a listener moves the caret in the middle of a move.
  std::vector<Selection *> leaving_;
};

}  // namespace codepad
