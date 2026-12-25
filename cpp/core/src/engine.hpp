#pragma once

#include <cstdint>
#include <memory>

#include "codepad.h"
#include "document.hpp"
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
  // The code around the line is broken, and finishing it did not help.
  bool broken = false;
  // A parse ran, for that long, and went over its cap.
  bool parsed = false;
  bool over = false;
  int64_t micros = 0;
};
// Main thread. The smallest of the latest snapshot's trees that contains offset, brought up to the current text
// by replaying the edits since and one parse capped at cap_micros (0: no cap, -1: always over the cap).
IndentTree engine_indent_tree(Engine &engine, const Document &doc, uint32_t offset, int64_t cap_micros);

}  // namespace codepad
