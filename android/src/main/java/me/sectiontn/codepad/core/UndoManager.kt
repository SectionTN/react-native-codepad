package me.sectiontn.codepad.core

import me.sectiontn.codepad.syntax.CoreNative

/** The core's undo history for one editor. The keyboard session groups its edits through it. */
class UndoManager internal constructor(private val core: EditorCore) {
  /** True when the selection moved for a reason other than an edit. The next typed unit starts a new group. */
  var selectionDirty: Boolean
    get() = CoreNative.editorSelectionDirty(core.handle())
    set(value) = CoreNative.editorSetSelectionDirty(core.handle(), value)

  /** Opens a group at the current selection. Groups nest. */
  fun beginGroup() = CoreNative.editorBeginGroup(core.handle())

  /** It can write the copies of a snippet's linked stops, so the listeners may run. */
  fun endGroup() = core.endGroup()
}
