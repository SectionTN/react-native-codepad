#pragma once

#include <cstdint>
#include <memory>
#include <string_view>
#include <vector>

#include "codepad.h"
#include "document.hpp"
#include "names.hpp"
#include "text.hpp"
#include "tree.hpp"

namespace codepad {

struct Engine;

// The engine behind a handle, shared with the editor attached to it.
std::shared_ptr<Engine> engine_of(cp_engine *engine);
// Main thread. The engine parses text from now on. Returns the attach's epoch, 0 once the engine is closed.
uint64_t engine_attach(Engine &engine, SharedText text, int32_t revision);
// Main thread, right after an edit committed: after is the text it produced. An old epoch is ignored.
void engine_edit(Engine &engine, uint64_t epoch, const Change &change, cp_point start, cp_point old_end,
                 cp_point new_end, SharedText after);

// The tree an indent query reads for one line of the current text. A null language means no answer.
struct IndentTree {
  const cp_language *language = nullptr;
  Tree tree;
  // The text the tree is of when it had to be finished first: the same lines down to the one asked for, then what closes
  // the blocks still open there.
  std::unique_ptr<Document> finished;
  // The lines finishing added after the one asked for. The lines below moved down by them.
  int32_t added = 0;
  // The code around the line is broken, and finishing it did not help.
  bool broken = false;
  // A bracket or a word is still open above the end of the line.
  bool open = false;
  // An error anywhere in what was parsed.
  bool errors = false;
  // The parts of the text it was parsed from, six ints each, empty for all of it.
  std::vector<int32_t> ranges;
  // A parse ran, for that long, and went over its cap.
  bool parsed = false;
  bool over = false;
  int64_t micros = 0;
};
// Main thread. The language last set, nullptr for none.
const cp_language *engine_language(Engine &engine);
// Main thread. The editor suggests words, so the worker reads those of each language it parses ahead of the first key.
// names: it keeps the names of the text too, from now on.
void engine_read_words(Engine &engine, bool names);
// Main thread. The names of the text that typed matches, near the word at the first of ranges. It is left out, and so
// are the names in the others. behind_sign: a # stands before the word, and only names that begin with one can.
Names::Matches engine_names(Engine &engine, const Document &doc, std::vector<OffsetRange> ranges,
                            std::u16string_view typed, bool behind_sign);
// Main thread. The text uses this very name, as far as the worker has read it.
bool engine_has_name(Engine &engine, std::u16string_view label);
// Main thread. The snapshot has every edit of doc up to the unit at offset.
bool engine_has(Engine &engine, const Document &doc, const cp_snapshot &snapshot, int32_t offset);
// Main thread. True when typing into columns [from, to) of line may close or continue a block in one of the languages
// of the latest snapshot. Costs no parse.
bool engine_may_dedent(Engine &engine, std::u16string_view line, uint32_t from, uint32_t to);
// Main thread. The smallest of the latest snapshot's trees that contains offset, brought up to the current text
// by replaying the edits since and one parse capped at cap_micros (0: no cap, -1: always over the cap).
// pending is an edit doc has and the engine has not heard of yet.
IndentTree engine_indent_tree(Engine &engine, const Document &doc, uint32_t offset, int64_t cap_micros,
                              const Document::Pending *pending = nullptr);
// Main thread. The tree from would be with line indented by indent. finished holds that text.
IndentTree engine_reindented_tree(Engine &engine, const IndentTree &from, const Document &doc, int32_t line,
                                  std::u16string_view indent, int64_t cap_micros);

}  // namespace codepad
