#pragma once

#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "brackets.hpp"
#include "codepad.h"
#include "completion.hpp"
#include "decorations.hpp"
#include "document.hpp"
#include "engine.hpp"
#include "indenter.hpp"
#include "layout.hpp"
#include "search.hpp"
#include "snippet.hpp"
#include "undo.hpp"

namespace codepad {

// One of the replacements made together by Editor::apply.
struct TextEdit {
  uint32_t start = 0;
  uint32_t end = 0;
  std::u16string text;
  // The caret goes after this one.
  bool caret = false;
};

// The editing state behind one editor. Only the main thread writes. Other threads read the document under its
// shared lock, and the selection and the history flags from atomics, which an edit updates under that lock.
class Editor {
 public:
  Editor(const cp_editor_host *host, std::u16string_view text);

  Document doc;
  Settings settings;
  Decorations decorations;
  Completion completion{*this};
  Snippets snippets{*this};

  Selection selection() const;
  // Bit 0 can undo, bit 1 can redo.
  int32_t history() const { return history_.load(std::memory_order_acquire); }

  // The single mutation path. typing marks single key input that may coalesce in the history. caret_after puts
  // a collapsed caret after the inserted text instead of mapping the selection.
  Change replace(uint32_t start, uint32_t end, std::u16string_view text, int32_t origin, bool typing, bool caret_after);
  void set_text(std::u16string_view text, bool keep_history);
  void insert(std::u16string_view text, int32_t origin);
  // Input edits as one undo step. They are in order, do not overlap, and count offsets in the text before all of them.
  // read is what the text of the one the caret goes to was read from, when that is a snippet.
  void apply(std::vector<TextEdit> edits, const snippet::Read *read = nullptr);
  // The same for a text that stands there already.
  void start_snippet(int32_t at, const snippet::Read &read);
  // Part of the last undo step and nothing the user typed. A copy in front of the caret moves it along.
  void write_copy(uint32_t start, uint32_t end, std::u16string_view text, CopyAt place);
  // One code point at a time, through auto close and auto indent. A text with one line break indents the new line from
  // the grammar, one with several keeps the indents it comes with.
  void type(std::u16string_view text);
  // True when undo or redo did something.
  bool command(int32_t command);
  void set_selection(int32_t anchor, int32_t head);
  void move(int32_t unit, bool forward, bool extend);
  void select_word_at(uint32_t offset);
  bool deletes_pair(uint32_t caret) const;
  void begin_group();
  void end_group();
  // The host has a group open, as a keyboard does while it composes a word.
  bool composing() const { return host_groups_ > 0; }
  bool selection_dirty() const { return undo_.selection_dirty; }
  void set_selection_dirty(bool dirty) { undo_.selection_dirty = dirty; }
  BracketPair bracket_match(const cp_snapshot *snapshot, uint32_t caret) const;
  // The engine parses the current text and hears every later edit. nullptr detaches.
  void attach(std::shared_ptr<Engine> engine);
  Engine *engine() const { return engine_.get(); }
  // The attached engine's language, nullptr for none.
  const cp_language *language() const { return engine_ ? engine_language(*engine_) : nullptr; }
  // The layout takes this document's lines and gaps, then follows every edit before the change callback.
  void attach_layout(std::shared_ptr<Layout> layout);
  // False when the edits since revision are no longer known. A change moves the gaps and keeps the top line.
  bool set_decorations(const cp_decoration *items, uint32_t count, int32_t revision);

  // False with PCRE2's message in error when the regex does not compile, which also clears the search.
  bool set_search(std::u16string_view text, int32_t flags, std::string &error);
  void clear_search() { search_.reset(); }
  bool search_active() const { return search_.has_value(); }
  bool search_stale() const { return search_ && search_->revision != doc.revision(); }
  int32_t match_count() const { return search_ ? search_->count() : 0; }
  bool match_limited() const { return search_ && search_->limited; }
  // The matches, computed on the calling thread when stale.
  const std::vector<int32_t> &matches();
  // Selects the next match, or the previous one. False without a match.
  bool find(bool forward, int32_t &index, int32_t &total);
  bool replace_current(std::u16string_view text);
  int32_t replace_all(std::u16string_view text);
  bool accept_matches(int32_t revision, const int32_t *pairs, uint32_t count, bool limited);
  std::shared_ptr<const Search> search_query() const { return search_ ? search_->search : nullptr; }
  const cp_indent_stats &indent_stats() const { return indent_stats_; }
  // What one more level at line, which starts with own, adds to it.
  std::u16string one_level(int32_t line, std::u16string_view own);
  // The host's clock in milliseconds.
  int64_t now() const;

 private:
  void ensure_matches();
  void select_match(int32_t index);

  void type_unit(std::u16string_view unit);
  void newline(bool grammar);
  // The tree of text around line, with a new budget for this key. pending is the edit text has and doc has not.
  IndentTree indent_tree(const Document &text, int32_t line, const Document::Pending *pending);
  // That tree with line indented by indent, from what is left of the budget.
  IndentTree reindented_tree(const IndentTree &tree, const Document &text, int32_t line, std::u16string_view indent);
  void spend(const IndentTree &tree);
  // The grammar's indent for a line of text, which tree was parsed from.
  std::optional<int32_t> line_indent(const IndentTree &tree, const Document &text, int32_t line,
                                     std::optional<int32_t> above = std::nullopt);
  // Gives the line break nl, about to replace [start, end), the indents the grammar computes for the new line and for the
  // closer below it, and takes the spaces after the caret into the range. Returns the new indent of the line being left
  // when it moves back, a closer or a branch word that the line break ended.
  std::optional<int32_t> indent_from_grammar(uint32_t start, uint32_t &end, indenter::Newline &nl);
  // True when a key typed on the blank line that deep would belong there.
  bool holds_value_at(const IndentTree &tree, const Document &text, int32_t line, int32_t columns);
  // The depth of a line above, below now, at which line reads without an error and the grammar puts it.
  std::optional<int32_t> indent_that_parses(const IndentTree &tree, int32_t line, int32_t now);
  // Moves the caret's line back when the text typed into its columns [from, to) closed or continued a block.
  void dedent_typed(uint32_t from, uint32_t to);
  void set_line_indent(int32_t line, int32_t columns);
  void tab();
  void indent();
  void outdent();
  void backspace();
  void erase_forward();
  bool undo();
  bool redo();
  // Replays a history change: no recording, the selection maps silently until the group lands. landing, for the last
  // one, holds the snippets to go back to.
  void replay(uint32_t start, uint32_t end, const std::u16string &text, int32_t origin,
              const std::shared_ptr<const SnippetState> *landing);
  // An undo step of the editor's own, whose edits count on offsets. The copies of linked stops wait for its end.
  void begin_step(Selection before);
  void end_step();
  void follow_copies();
  void move_selection(Selection next, bool from_edit);
  void store(Selection s);
  Selection clamped(Selection s) const;
  void sync_history();
  void notify(const Change &change, int32_t origin);
  // Hands a committed edit to the attached engine, before any host callback can edit again.
  void forward(const Document::Pending &p);

  cp_editor_host host_{};
  UndoManager undo_;
  std::atomic<int64_t> selection_{0};
  std::atomic<int32_t> history_{0};
  // The selection the host last heard about.
  Selection reported_;
  std::optional<SearchSession> search_;
  std::shared_ptr<Engine> engine_;
  uint64_t epoch_ = 0;
  // Counts the times setText, undo or redo put another text in place.
  uint32_t replaced_ = 0;
  // The next change belongs to the undo group of the one before it.
  bool joins_last_ = false;
  // What the next change is: a part of an accept, and the text of its snippet.
  std::optional<EditBy> by_;
  const snippet::Read *read_ = nullptr;
  int32_t host_groups_ = 0;
  int32_t steps_ = 0;
  // Who the copies of the last change belong to, and how far the ones in front of the caret moved it.
  int32_t copy_origin_ = CP_ORIGIN_INPUT;
  int32_t ahead_ = 0;
  cp_indent_stats indent_stats_{};
  // Microseconds this key may still parse for.
  int64_t indent_left_ = 0;
  std::shared_ptr<Layout> layout_;
};

}  // namespace codepad

// The C handle is the editor itself.
struct cp_editor : codepad::Editor {
  using Editor::Editor;
};
