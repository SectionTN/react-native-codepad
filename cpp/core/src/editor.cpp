#include "editor.hpp"

#include <algorithm>
#include <chrono>
#include <mutex>
#include <utility>
#include <vector>

#include "autoclose.hpp"
#include "brackets.hpp"
#include "indent_query.hpp"
#include "language.hpp"
#include "movement.hpp"
#include "unicode.hpp"

namespace codepad {
namespace {

int32_t map_offset(int32_t offset, const Change &c) {
  auto start = static_cast<int32_t>(c.start);
  if (offset < start) return offset;
  if (offset == start) return c.removed.empty() ? static_cast<int32_t>(c.new_end()) : offset;
  if (offset >= static_cast<int32_t>(c.end())) return static_cast<int32_t>(offset + c.delta());
  return static_cast<int32_t>(c.new_end());
}

// What one key may spend on parses. Past it a line keeps the copied indent, so a key never holds a frame.
constexpr int64_t kIndentParseCapMicros = 4000;
#ifdef CODEPAD_TEST_HOOKS
std::atomic<int64_t> indent_cap{kIndentParseCapMicros};
#else
constexpr int64_t indent_cap = kIndentParseCapMicros;
#endif

// Depths a line is tried at when the code does not read at its own.
constexpr int32_t kDepthsTried = 4;
constexpr int32_t kLinesTried = 1000;

bool ends_with_colon(const Document &doc, int32_t line) {
  uint32_t end = doc.line_end(line);
  while (end > doc.line_start(line) && unicode::is_white_space(doc.unit_at(end - 1))) end--;
  return end > doc.line_start(line) && doc.unit_at(end - 1) == u':';
}

bool blank(const Document &doc, int32_t line) {
  uint32_t end = doc.line_end(line);
  for (uint32_t i = doc.line_start(line); i < end; i++) {
    if (!unicode::is_white_space(doc.unit_at(i))) return false;
  }
  return true;
}

Selection mapped(Selection s, const Change &c) { return {map_offset(s.anchor, c), map_offset(s.head, c)}; }

int64_t pack(Selection s) {
  return static_cast<int64_t>((static_cast<uint64_t>(static_cast<uint32_t>(s.anchor)) << 32) |
                              static_cast<uint32_t>(s.head));
}

Selection unpack(int64_t v) {
  auto bits = static_cast<uint64_t>(v);
  return {static_cast<int32_t>(static_cast<uint32_t>(bits >> 32)), static_cast<int32_t>(static_cast<uint32_t>(bits))};
}

}  // namespace

Editor::Editor(const cp_editor_host *host, std::u16string_view text)
    : doc(text), undo_([this] { return now(); }) {
  if (host != nullptr) host_ = *host;
}

int64_t Editor::now() const {
  if (host_.now_millis != nullptr) return host_.now_millis(host_.ctx);
  using namespace std::chrono;
  return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

Selection Editor::selection() const { return unpack(selection_.load(std::memory_order_acquire)); }

void Editor::store(Selection s) { selection_.store(pack(s), std::memory_order_release); }

Selection Editor::clamped(Selection s) const {
  auto limit = static_cast<int32_t>(doc.length());
  return {std::clamp(s.anchor, 0, limit), std::clamp(s.head, 0, limit)};
}

void Editor::sync_history() {
  history_.store((undo_.can_undo() ? 1 : 0) | (undo_.can_redo() ? 2 : 0), std::memory_order_release);
}

void Editor::notify(const Change &change, int32_t origin) {
  if (host_.on_change == nullptr) return;
  cp_change c{static_cast<int32_t>(change.start), static_cast<int32_t>(change.removed.size()),
              static_cast<int32_t>(change.inserted.size()), change.revision};
  host_.on_change(host_.ctx, &c, reinterpret_cast<const cp_unit *>(change.removed.data()),
                  reinterpret_cast<const cp_unit *>(change.inserted.data()), origin);
}

void Editor::attach(std::shared_ptr<Engine> engine) {
  engine_ = std::move(engine);
  epoch_ = engine_ ? engine_attach(*engine_, doc.view(), doc.revision()) : 0;
}

void Editor::attach_layout(std::shared_ptr<Layout> layout) {
  layout_ = std::move(layout);
  if (!layout_) return;
  layout_->reset(doc.line_count());
  layout_->set_gaps(decorations.items());
  layout_->clamp();
}

bool Editor::set_decorations(const cp_decoration *items, uint32_t count, int32_t revision) {
  if (!decorations.set(items, count, revision, doc)) return false;
  if (layout_) {
    Layout::Anchor a = layout_->anchor();
    layout_->set_gaps(decorations.items());
    layout_->restore(a);
  }
  return true;
}

void Editor::forward(const Document::Pending &p) {
  if (engine_) engine_edit(*engine_, epoch_, p.change, p.start_point, p.old_end_point, p.new_end_point, doc.view());
}

void Editor::move_selection(Selection next, bool from_edit) {
  bool by_hand = !from_edit && snippets.active();
  if (by_hand) next = snippets.leave(next);
  // A listener can have made the text shorter since next was found.
  next = clamped(next);
  bool moved = next != selection();
  if (moved) store(next);
  if (by_hand) snippets.selected(next, moved);
  if (next == reported_) return;
  if (!from_edit) undo_.selection_dirty = true;
  reported_ = next;
  if (host_.on_selection != nullptr) host_.on_selection(host_.ctx, next.anchor, next.head);
}

Change Editor::replace(uint32_t start, uint32_t end, std::u16string_view text, int32_t origin, bool typing,
                       bool caret_after) {
  Selection before = selection();
  std::shared_ptr<const SnippetState> stops;
  if (snippets.active()) stops = snippets.saved();
  const snippet::Read *read = std::exchange(read_, nullptr);
  bool recorded = origin == CP_ORIGIN_INPUT || origin == CP_ORIGIN_API;
  EditBy made_by = origin == CP_ORIGIN_INPUT ? EditBy::kKeyboard : recorded ? EditBy::kApp : EditBy::kUnrecorded;
  EditBy by = std::exchange(by_, std::nullopt).value_or(made_by);
  Document::Pending p = doc.prepare(start, end, text);
  Selection after = caret_after ? Selection::caret(static_cast<int32_t>(p.change.new_end())) : mapped(before, p.change);
  {
    std::unique_lock lock(doc.mutex());
    doc.commit(p);
    store(after);
  }
  forward(p);
  decorations.edited(p.change, doc);
  completion.edited(p.change, origin, before);
  if (snippets.active()) snippets.edited(p.change, by);
  if (read != nullptr) after = snippets.begin(static_cast<int32_t>(p.change.start), *read);
  if (layout_) {
    layout_->edited(p.change, doc, decorations.items());
    layout_->set_newline_typed(origin == CP_ORIGIN_INPUT && p.change.inserted.find(u'\n') != std::u16string::npos);
  }
  move_selection(after, true);
  if (recorded) {
    if (joins_last_) {
      undo_.join_last(p.change, after);
    } else {
      undo_.record(p.change, before, after, typing, stops ? &stops : nullptr);
    }
    sync_history();
  }
  copy_origin_ = origin;
  notify(p.change, origin);
  if (snippets.active()) follow_copies();
  return std::move(p.change);
}

void Editor::write_copy(uint32_t start, uint32_t end, std::u16string_view text, CopyAt place) {
  Selection before = selection();
  Document::Pending p = doc.prepare(start, end, text);
  auto by = static_cast<int32_t>(p.change.delta());
  // The place decides where the caret touches the copy. A listener can have put it anywhere else.
  auto map = [&](int32_t offset) {
    if (place == CopyAt::kAhead && offset >= static_cast<int32_t>(p.change.end())) return offset + by;
    if (place == CopyAt::kBehind && offset <= static_cast<int32_t>(p.change.start)) return offset;
    return map_offset(offset, p.change);
  };
  Selection after{map(before.anchor), map(before.head)};
  if (place == CopyAt::kAhead) ahead_ += by;
  {
    std::unique_lock lock(doc.mutex());
    doc.commit(p);
    store(after);
  }
  forward(p);
  decorations.edited(p.change, doc);
  completion.edited(p.change, CP_ORIGIN_API, before);
  snippets.wrote(p.change);
  if (layout_) layout_->edited(p.change, doc, decorations.items());
  undo_.join_copy(p.change, after);
  if (after != before) move_selection(after, true);
  notify(p.change, copy_origin_);
}

void Editor::follow_copies() {
  if (steps_ == 0 && snippets.active()) snippets.follow();
}

void Editor::begin_step(Selection before) {
  steps_++;
  undo_.begin_group(before, snippets.saved());
}

void Editor::end_step() {
  steps_--;
  follow_copies();
  undo_.end_group(selection());
  sync_history();
}

void Editor::replay(uint32_t start, uint32_t end, const std::u16string &text, int32_t origin,
                    const std::shared_ptr<const SnippetState> *landing) {
  Selection before = selection();
  Document::Pending p = doc.prepare(start, end, text);
  {
    std::unique_lock lock(doc.mutex());
    doc.commit(p);
    store(mapped(before, p.change));
  }
  forward(p);
  decorations.edited(p.change, doc);
  completion.edited(p.change, origin, before);
  if (landing != nullptr) {
    snippets.restore(landing->get());
  } else if (snippets.active()) {
    snippets.edited(p.change, EditBy::kHistory);
  }
  completion.replaced();
  replaced_++;
  if (layout_) {
    layout_->edited(p.change, doc, decorations.items());
    layout_->set_newline_typed(false);
  }
  notify(p.change, origin);
}

void Editor::set_text(std::u16string_view text, bool keep_history) {
  snippets.clear();
  replace(0, doc.length(), text, CP_ORIGIN_API, false, false);
  move_selection({0, 0}, true);
  if (!keep_history) {
    undo_.clear();
    host_groups_ = 0;
    sync_history();
  }
  decorations.reset(doc.revision());
  if (layout_) layout_->set_gaps(decorations.items());
  completion.replaced();
  replaced_++;
}

void Editor::start_snippet(int32_t at, const snippet::Read &read) {
  // A copy can have to take over letters that stood in front of its stop.
  begin_step(selection());
  move_selection(snippets.begin(at, read), false);
  end_step();
}

void Editor::apply(std::vector<TextEdit> edits, const snippet::Read *read) {
  begin_step(selection());
  bool newline = false;
  uint32_t replaced = replaced_;
  while (!edits.empty()) {
    TextEdit edit = std::move(edits.back());
    edits.pop_back();
    read_ = edit.caret ? read : nullptr;
    by_ = edit.caret ? EditBy::kAccept : EditBy::kExtra;
    int32_t revision = replace(edit.start, edit.end, edit.text, CP_ORIGIN_INPUT, false, edit.caret).revision;
    if (edit.caret) newline = edit.text.find(u'\n') != std::u16string::npos;
    if (doc.revision() == revision) continue;
    // Later edits came from a listener. The ones still to do lie above this one, so only those later edits move them.
    if (replaced_ != replaced || !decorations.knows(revision)) break;
    std::vector<TextEdit> left;
    for (TextEdit &next : edits) {
      std::optional<OffsetRange> now =
          decorations.moved({static_cast<int32_t>(next.start), static_cast<int32_t>(next.end)}, revision);
      if (!now) continue;
      next.start = static_cast<uint32_t>(now->start);
      next.end = static_cast<uint32_t>(now->end);
      left.push_back(std::move(next));
    }
    edits = std::move(left);
  }
  // A line added above the caret is no reason to scroll to the start of its line.
  if (layout_) layout_->set_newline_typed(newline);
  end_step();
}

void Editor::insert(std::u16string_view text, int32_t origin) {
  Selection s = selection();
  replace(static_cast<uint32_t>(s.min()), static_cast<uint32_t>(s.max()), text, origin, false, true);
}

void Editor::type(std::u16string_view text) {
  auto breaks = std::count(text.begin(), text.end(), u'\n');
  uint32_t caret = static_cast<uint32_t>(selection().min());
  ahead_ = 0;
  int32_t revision = doc.revision();
  size_t i = 0;
  while (i < text.size()) {
    size_t n = 1;
    if (text[i] >= 0xD800 && text[i] <= 0xDBFF && i + 1 < text.size() && text[i + 1] >= 0xDC00 && text[i + 1] <= 0xDFFF) {
      n = 2;
    }
    if (text[i] == u'\n') {
      newline(breaks == 1);
    } else {
      type_unit(text.substr(i, n));
    }
    i += n;
  }
  // A space at the end of a longer text was not typed alone.
  if (text.size() > 1 && unicode::is_white_space(text.back())) completion.forget_typed();
  if (breaks > 0 || doc.revision() == revision || !settings.auto_indent) return;
  caret = static_cast<uint32_t>(static_cast<int32_t>(caret) + ahead_);
  uint32_t start = doc.line_start(doc.line_at(caret));
  auto end = static_cast<uint32_t>(selection().head);
  if (end > caret) dedent_typed(caret - start, end - start);
}

void Editor::type_unit(std::u16string_view unit) {
  Selection s = selection();
  auto lo = static_cast<uint32_t>(s.min());
  auto hi = static_cast<uint32_t>(s.max());
  if (unit.size() == 1) {
    autoclose::Action a = autoclose::action_for(doc, lo, hi, s.head, unit[0], settings);
    switch (a.kind) {
      case autoclose::Kind::kSkipCloser:
        move_selection(Selection::caret(s.head + 1), false);
        return;
      case autoclose::Kind::kInsertPair: {
        const char16_t pair[] = {a.open, a.close};
        steps_++;
        replace(lo, hi, std::u16string_view(pair, 2), CP_ORIGIN_INPUT, false, false);
        move_selection(Selection::caret(static_cast<int32_t>(lo) + 1), true);
        undo_.amend_selection_after(selection());
        steps_--;
        follow_copies();
        return;
      }
      case autoclose::Kind::kWrap:
        begin_step(s);
        replace(hi, hi, std::u16string_view(&a.close, 1), CP_ORIGIN_INPUT, false, false);
        replace(lo, lo, std::u16string_view(&a.open, 1), CP_ORIGIN_INPUT, false, false);
        move_selection({static_cast<int32_t>(lo) + 1, static_cast<int32_t>(hi) + 1}, true);
        end_step();
        return;
      case autoclose::Kind::kNone:
        break;
    }
  }
  replace(lo, hi, unit, CP_ORIGIN_INPUT, true, true);
}

void Editor::newline(bool grammar) {
  Selection s = selection();
  auto start = static_cast<uint32_t>(s.min());
  auto end = static_cast<uint32_t>(s.max());
  indenter::Newline nl = indenter::newline(doc, start, end, settings);
  std::optional<int32_t> left;
  if (grammar && settings.auto_indent && engine_) left = indent_from_grammar(start, end, nl);
  begin_step(s);
  by_ = EditBy::kEnter;
  replace(start, end, nl.text, CP_ORIGIN_INPUT, false, false);
  move_selection(Selection::caret(static_cast<int32_t>(start + nl.caret_offset)), true);
  if (left) set_line_indent(doc.line_at(start), *left);
  // The indent of the line above is an edit of its own.
  if (layout_) layout_->set_newline_typed(true);
  end_step();
}

IndentTree Editor::indent_tree(const Document &text, int32_t line, const Document::Pending *pending) {
  if (!engine_) return {};
  indent_left_ = indent_cap;
  IndentTree tree = engine_indent_tree(*engine_, text, text.line_start(line), indent_left_, pending);
  indent_stats_.parses += tree.parsed ? 1 : 0;
  spend(tree);
  return tree;
}

IndentTree Editor::reindented_tree(const IndentTree &tree, const Document &text, int32_t line,
                                   std::u16string_view indent) {
  IndentTree moved = engine_reindented_tree(*engine_, tree, text, line, indent, indent_left_);
  spend(moved);
  return moved;
}

std::optional<int32_t> Editor::line_indent(const IndentTree &tree, const Document &text, int32_t line,
                                           std::optional<int32_t> above) {
  // The queries get a budget of their own. A parse that used up its share leaves none, so there is nothing to ask.
  indent::Limit limit{std::chrono::steady_clock::now() + std::chrono::microseconds(int64_t(indent_cap))};
  std::optional<int32_t> columns = indent::line_indent(*tree.language, tree.tree.get(), text, line, settings, above,
                                                       indent_cap > 0 ? &limit : nullptr);
  indent_stats_.overruns += limit.over ? 1 : 0;
  return limit.over ? std::nullopt : columns;
}

std::u16string Editor::one_level(int32_t line, std::u16string_view own) {
  IndentTree tree = indent_tree(doc, line, nullptr);
  const Document &read = tree.finished ? *tree.finished : doc;
  indent::Limit limit{std::chrono::steady_clock::now() + std::chrono::microseconds(int64_t(indent_cap))};
  return indent::unit(tree.language, tree.tree.get(), read, line, own, settings, indent_cap > 0 ? &limit : nullptr);
}

void Editor::spend(const IndentTree &tree) {
  indent_stats_.overruns += tree.over ? 1 : 0;
  indent_stats_.micros += tree.micros;
  // 0 is no limit, below it nothing is left.
  if (indent_left_ > 0) indent_left_ = indent_left_ > tree.micros ? indent_left_ - tree.micros : -1;
}

std::optional<int32_t> Editor::indent_from_grammar(uint32_t start, uint32_t &end, indenter::Newline &nl) {
  // The line break goes into a copy first, so the document changes once, to the text the grammar settled on.
  Document edited(doc);
  // After a comma the next item comes before the closer behind the caret, so it is asked about on a line of its own.
  bool item = start > 0 && doc.unit_at(start - 1) == u',' && end < doc.length() &&
              std::u16string_view(u")]}").find(doc.unit_at(end)) != std::u16string_view::npos;
  Document::Pending p = edited.prepare(start, end, item ? std::u16string(u"\n\n") : nl.text);
  edited.commit(p);
  int32_t line = edited.line_at(start) + 1;
  // A second line break moved the closer of a bracket pair to a line of its own.
  bool pair = std::count(nl.text.begin(), nl.text.end(), u'\n') > 1;
  IndentTree tree = indent_tree(edited, line, &p);
  const Document &text = tree.finished ? *tree.finished : edited;
  // The caret left a blank line at an indent of its own, a Python block closed by hand for one.
  if (tree.language && blank(edited, line - 1) && !indent::enclosed(*tree.language, tree.tree.get(), text, line)) {
    // An empty line with deeper code on both sides ends no block.
    int32_t around = pair ? 0 : indent::shallower_side(edited, line, settings.tab_size);
    if (around > indent::measure(edited, line - 1, settings.tab_size)) {
      indent_stats_.answers++;
      std::u16string first = u"\n" + indent::whitespace(tree.tree.get(), edited, line, around, settings);
      nl.text = first;
      nl.caret_offset = static_cast<uint32_t>(first.size());
      while (end < doc.length() && (doc.unit_at(end) == u' ' || doc.unit_at(end) == u'\t')) end++;
      return std::nullopt;
    }
    tree.language = nullptr;
  }
  // Code the grammar cannot read, right after a bracket: the bracket says enough.
  if (tree.broken && nl.opened) tree.language = nullptr;
  std::optional<int32_t> own;
  std::optional<int32_t> closer;
  std::optional<int32_t> left;
  if (tree.language) {
    auto compute = [&](int32_t l, std::optional<int32_t> above) {
      return line_indent(tree, text, l, above);
    };
    std::u16string above = edited.text(edited.line_start(line - 1), edited.line_end(line - 1));
    std::optional<triggers::First> token = triggers::first_token(tree.language->indent_tokens, above);
    // Closed by anything else, it was checked as it was typed.
    if (token && token->closed_at == above.size() &&
        indent::starts_with_token(tree.tree.get(), text, line - 1, token->end - token->start)) {
      left = compute(line - 1, std::nullopt);
    }
    if (left && *left >= indent::measure(edited, line - 1, settings.tab_size)) left.reset();
    own = compute(line, left);
    if (pair) closer = compute(line + 1 + tree.added, std::nullopt);
    // A key with no value yet reads well, so the tree says nothing about what goes under it. A value there does.
    // Python's match is an error until it has a case, but its colon opens a block like any other there.
    if (!tree.finished && !tree.open && ends_with_colon(edited, line - 1) && blank(edited, line)) {
      int32_t inner = indent::measure(edited, line - 1, settings.tab_size) + settings.tab_size;
      bool deeper = !own || *own < inner;
      if (deeper && (tree.broken || holds_value_at(tree, edited, line, inner))) own = inner;
    }
  }
  (own ? indent_stats_.answers : indent_stats_.fallbacks)++;
  if (!own) return std::nullopt;
  std::u16string first = u"\n" + indent::whitespace(tree.tree.get(), edited, line, *own, settings);
  std::u16string rest = pair ? nl.text.substr(nl.text.rfind(u'\n')) : u"";
  if (closer) rest = u"\n" + indent::whitespace(tree.tree.get(), edited, line + 1, *closer, settings);
  nl.text = first + rest;
  nl.caret_offset = static_cast<uint32_t>(first.size());
  // The spaces the moved text had in front of it go.
  while (!pair && end < doc.length() && (doc.unit_at(end) == u' ' || doc.unit_at(end) == u'\t')) end++;
  return left;
}

bool Editor::holds_value_at(const IndentTree &tree, const Document &text, int32_t line, int32_t columns) {
  IndentTree with = reindented_tree(tree, text, line, indent::whitespace(tree.tree.get(), text, line, columns, settings) + u"x: x");
  if (!with.language || with.broken) return false;
  return line_indent(with, *with.finished, line) == columns;
}

std::optional<int32_t> Editor::indent_that_parses(const IndentTree &tree, int32_t line, int32_t now) {
  // Python's else: is an error at the depth of the body above it. It belongs where a block above starts, at the depth
  // where the code reads well and the grammar agrees.
  int32_t below = now;
  int32_t top = std::max(line - kLinesTried, 0);
  for (int32_t above = line - 1, tries = 0; above >= top && below > 0 && tries < kDepthsTried; above--) {
    if (blank(doc, above)) continue;
    int32_t depth = indent::measure(doc, above, settings.tab_size);
    if (depth >= below) continue;
    below = depth;
    tries++;
    IndentTree moved = reindented_tree(tree, doc, line, indent::whitespace(tree.tree.get(), doc, line, depth, settings));
    if (!moved.language || moved.broken || moved.errors) continue;
    std::optional<int32_t> columns =
        line_indent(moved, *moved.finished, line);
    if (columns == depth) return depth;
  }
  return std::nullopt;
}

void Editor::dedent_typed(uint32_t from, uint32_t to) {
  if (!engine_) return;
  int32_t line = doc.line_at(static_cast<uint32_t>(selection().head));
  std::u16string text = doc.text(doc.line_start(line), doc.line_end(line));
  // Any language in the text may hold the line. The one that does is only known with its tree.
  if (!engine_may_dedent(*engine_, text, from, to)) return;
  IndentTree tree = indent_tree(doc, line, nullptr);
  if (!tree.language || !triggers::should_check(tree.language->indent_tokens, text, from, to)) return;
  // The same letters inside a string or a comment close nothing.
  std::optional<triggers::First> token = triggers::first_token(tree.language->indent_tokens, text);
  const Document &read = tree.finished ? *tree.finished : doc;
  if (!token || !indent::starts_with_token(tree.tree.get(), read, line, token->end - token->start)) return;
  int32_t now = indent::measure(doc, line, settings.tab_size);
  std::optional<int32_t> columns;
  if (tree.broken) {
    columns = indent_that_parses(tree, line, now);
  } else {
    columns = line_indent(tree, tree.finished ? *tree.finished : doc, line);
  }
  if (!columns && std::u16string_view(u")]}").find(text[token->start]) != std::u16string_view::npos) {
    // An import has no source yet and a struct no name, so the grammar cannot read them. The bracket can find its own.
    BracketPair pair = match_bracket(doc, doc.line_start(line) + token->start, nullptr);
    int32_t opened = pair.found() ? doc.line_at(static_cast<uint32_t>(pair.partner)) : line;
    if (opened < line) columns = indent::measure(doc, opened, settings.tab_size);
  }
  if (!columns || *columns >= now) return;
  joins_last_ = true;
  set_line_indent(line, *columns);
  joins_last_ = false;
}

void Editor::set_line_indent(int32_t line, int32_t columns) {
  uint32_t start = doc.line_start(line);
  uint32_t end = start;
  while (doc.unit_at(end) == u' ' || doc.unit_at(end) == u'\t') end++;
  std::u16string indent = indent::whitespace(nullptr, doc, line, columns, settings);
  if (doc.text(start, end) != indent) replace(start, end, indent, CP_ORIGIN_INPUT, false, false);
}

void Editor::tab() {
  Selection s = selection();
  if (doc.line_at(static_cast<uint32_t>(s.min())) != doc.line_at(static_cast<uint32_t>(s.max()))) {
    indent();
  } else {
    replace(static_cast<uint32_t>(s.min()), static_cast<uint32_t>(s.max()), indenter::unit(settings),
            CP_ORIGIN_INPUT, false, true);
    completion.forget_typed();
  }
}

void Editor::indent() {
  std::u16string unit = indenter::unit(settings);
  Selection s = selection();
  int32_t first = 0;
  int32_t last = 0;
  indenter::selected_lines(doc, static_cast<uint32_t>(s.min()), static_cast<uint32_t>(s.max()), first, last);
  begin_step(s);
  for (int32_t line = first; line <= last; line++) {
    uint32_t start = doc.line_start(line);
    replace(start, start, unit, CP_ORIGIN_INPUT, false, false);
  }
  end_step();
}

void Editor::outdent() {
  Selection s = selection();
  int32_t first = 0;
  int32_t last = 0;
  indenter::selected_lines(doc, static_cast<uint32_t>(s.min()), static_cast<uint32_t>(s.max()), first, last);
  begin_step(s);
  for (int32_t line = first; line <= last; line++) {
    uint32_t start = doc.line_start(line);
    uint32_t n = indenter::outdent_count(doc.text(start, start + doc.line_length(line)), settings);
    if (n > 0) replace(start, start + n, u"", CP_ORIGIN_INPUT, false, false);
  }
  end_step();
}

void Editor::backspace() {
  Selection s = selection();
  if (!s.empty()) {
    replace(static_cast<uint32_t>(s.min()), static_cast<uint32_t>(s.max()), u"", CP_ORIGIN_INPUT, false, true);
    return;
  }
  auto caret = static_cast<uint32_t>(s.head);
  if (caret == 0) return;
  if (settings.auto_close && autoclose::deletes_pair(doc, caret)) {
    replace(caret - 1, caret + 1, u"", CP_ORIGIN_INPUT, false, true);
    return;
  }
  uint32_t from = movement::prev_grapheme(doc, caret);
  replace(from, caret, u"", CP_ORIGIN_INPUT, caret - from == 1, true);
}

void Editor::erase_forward() {
  Selection s = selection();
  if (!s.empty()) {
    replace(static_cast<uint32_t>(s.min()), static_cast<uint32_t>(s.max()), u"", CP_ORIGIN_INPUT, false, true);
    return;
  }
  auto caret = static_cast<uint32_t>(s.head);
  if (caret >= doc.length()) return;
  replace(caret, movement::next_grapheme(doc, caret), u"", CP_ORIGIN_INPUT, false, true);
}

bool Editor::undo() {
  UndoManager::Group *group = undo_.pop_undo();
  sync_history();
  if (group == nullptr) return false;
  std::vector<Change> changes = group->changes;
  Selection before = group->before;
  std::shared_ptr<const SnippetState> landing = std::exchange(group->snippets, snippets.saved());
  int32_t last = doc.revision() + static_cast<int32_t>(changes.size()) - 1;
  for (size_t i = changes.size(); i-- > 0;) {
    // After an edit of a listener on the way the stops belong to no text there is.
    if (i == 0 && doc.revision() != last) landing.reset();
    replay(changes[i].start, changes[i].new_end(), changes[i].removed, CP_ORIGIN_UNDO, i == 0 ? &landing : nullptr);
  }
  move_selection(before, true);
  snippets.selected(selection(), false);
  return true;
}

bool Editor::redo() {
  UndoManager::Group *group = undo_.pop_redo();
  sync_history();
  if (group == nullptr) return false;
  std::vector<Change> changes = group->changes;
  Selection after = group->after;
  std::shared_ptr<const SnippetState> landing = std::exchange(group->snippets, snippets.saved());
  int32_t last = doc.revision() + static_cast<int32_t>(changes.size()) - 1;
  for (const Change &c : changes) {
    bool lands = &c == &changes.back();
    if (lands && doc.revision() != last) landing.reset();
    replay(c.start, c.end(), c.inserted, CP_ORIGIN_REDO, lands ? &landing : nullptr);
  }
  move_selection(after, true);
  snippets.selected(selection(), false);
  return true;
}

bool Editor::command(int32_t command) {
  switch (command) {
    case CP_CMD_NEWLINE:
      newline(true);
      return false;
    case CP_CMD_TAB:
      tab();
      return false;
    case CP_CMD_SHIFT_TAB:
    case CP_CMD_OUTDENT:
      outdent();
      return false;
    case CP_CMD_INDENT:
      indent();
      return false;
    case CP_CMD_BACKSPACE:
      backspace();
      return false;
    case CP_CMD_DELETE:
      erase_forward();
      return false;
    case CP_CMD_UNDO:
      return undo();
    case CP_CMD_REDO:
      return redo();
    case CP_CMD_SELECT_ALL:
      move_selection({0, static_cast<int32_t>(doc.length())}, false);
      return false;
    default:
      return false;
  }
}

void Editor::set_selection(int32_t anchor, int32_t head) { move_selection(clamped({anchor, head}), false); }

void Editor::move(int32_t unit, bool forward, bool extend) {
  Selection s = selection();
  bool collapsing = !extend && !s.empty() && unit == movement::kChar;
  auto from = static_cast<uint32_t>(collapsing ? (forward ? s.max() : s.min()) : s.head);
  uint32_t target = from;
  switch (unit) {
    case movement::kChar:
      if (!collapsing) target = forward ? movement::next_grapheme(doc, from) : movement::prev_grapheme(doc, from);
      break;
    case movement::kWord:
      target = forward ? movement::next_word_end(doc, from) : movement::prev_word_start(doc, from);
      break;
    case movement::kLineStart:
      target = doc.line_start(doc.line_at(from));
      break;
    case movement::kLineEnd:
      target = doc.line_end(doc.line_at(from));
      break;
    case movement::kDocStart:
      target = 0;
      break;
    case movement::kDocEnd:
      target = doc.length();
      break;
    default:
      break;
  }
  auto t = static_cast<int32_t>(target);
  move_selection(extend ? Selection{s.anchor, t} : Selection::caret(t), false);
}

void Editor::select_word_at(uint32_t offset) {
  movement::Range r = movement::word_range_at(doc, offset);
  move_selection({static_cast<int32_t>(r.start), static_cast<int32_t>(r.end)}, false);
}

bool Editor::deletes_pair(uint32_t caret) const { return autoclose::deletes_pair(doc, caret); }

void Editor::begin_group() {
  host_groups_++;
  undo_.begin_group(selection(), snippets.saved());
}

void Editor::end_group() {
  if (host_groups_ > 0) host_groups_--;
  follow_copies();
  undo_.end_group(selection());
  sync_history();
}

BracketPair Editor::bracket_match(const cp_snapshot *snapshot, uint32_t caret) const {
  return match_bracket(doc, caret, snapshot);
}

bool Editor::set_search(std::u16string_view text, int32_t flags, std::string &error) {
  std::shared_ptr<const Search> compiled = Search::compile(text, flags, error);
  if (!compiled) {
    search_.reset();
    return false;
  }
  search_ = SearchSession{std::move(compiled), {}, -1};
  return true;
}

void Editor::ensure_matches() {
  if (!search_ || search_->revision == doc.revision()) return;
  bool limited = false;
  search_->matches = search_->search->find_all(doc.text(0, doc.length()), limited);
  search_->limited = limited;
  search_->revision = doc.revision();
}

const std::vector<int32_t> &Editor::matches() {
  static const std::vector<int32_t> none;
  ensure_matches();
  return search_ ? search_->matches : none;
}

void Editor::select_match(int32_t index) {
  const std::vector<int32_t> &m = search_->matches;
  move_selection({m[static_cast<size_t>(index) * 2], m[static_cast<size_t>(index) * 2 + 1]}, false);
}

bool Editor::find(bool forward, int32_t &index, int32_t &total) {
  ensure_matches();
  if (!search_) return false;
  Selection s = selection();
  int32_t i = forward ? search_->next_index(s.min(), s.max()) : search_->previous_index(s.min());
  if (i < 0) return false;
  select_match(i);
  index = i;
  total = search_->count();
  return true;
}

bool Editor::replace_current(std::u16string_view text) {
  ensure_matches();
  if (!search_) return false;
  Selection s = selection();
  int32_t current = search_->index_of(s.min(), s.max());
  if (current < 0) return false;
  const std::vector<int32_t> &m = search_->matches;
  replace(static_cast<uint32_t>(m[static_cast<size_t>(current) * 2]), static_cast<uint32_t>(m[static_cast<size_t>(current) * 2 + 1]),
          text, CP_ORIGIN_API, false, true);
  ensure_matches();
  if (search_->count() > 0) {
    int32_t i = search_->index_at_or_after(selection().min());
    select_match(i >= search_->count() ? 0 : i);
  }
  return true;
}

int32_t Editor::replace_all(std::u16string_view text) {
  ensure_matches();
  if (!search_ || search_->matches.empty()) return 0;
  std::vector<int32_t> targets = search_->matches;
  begin_step(selection());
  for (size_t i = targets.size(); i >= 2; i -= 2) {
    replace(static_cast<uint32_t>(targets[i - 2]), static_cast<uint32_t>(targets[i - 1]), text, CP_ORIGIN_API, false, false);
  }
  end_step();
  ensure_matches();
  return static_cast<int32_t>(targets.size() / 2);
}

bool Editor::accept_matches(int32_t revision, const int32_t *pairs, uint32_t count, bool limited) {
  if (!search_ || revision != doc.revision()) return false;
  search_->matches.assign(pairs, pairs + count);
  search_->limited = limited;
  search_->revision = revision;
  return true;
}

}  // namespace codepad

#ifdef CODEPAD_TEST_HOOKS
extern "C" void cp_test_set_indent_cap(int64_t micros) {
  codepad::indent_cap = micros == INT64_MIN ? codepad::kIndentParseCapMicros : micros;
}
#endif
