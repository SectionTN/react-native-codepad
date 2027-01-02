package me.sectiontn.codepad.view

import kotlin.math.hypot

/** One finger or mouse button on the list or the bar. It takes the item that was under it when it went down. */
internal class SuggestionPress(private val slop: Float, private val host: Host) {
  interface Host {
    fun post(delayMillis: Long, task: Runnable)
    fun cancel(task: Runnable)

    /** The item with this id looks pressed, and no other one. -1 for none. */
    fun showPressed(id: Int)
    fun accept(id: Int)
  }

  private var pointer = NONE
  private var id = NONE
  private var x = 0f
  private var y = 0f
  private val show = Runnable { host.showPressed(id) }

  /** [id] is the item under the pointer, -1 beside them. A press before it whose end got lost is over. */
  fun down(pointer: Int, id: Int, x: Float, y: Float, atOnce: Boolean) {
    cancel()
    if (id < 0) return
    this.pointer = pointer
    this.id = id
    this.x = x
    this.y = y
    // A finger that scrolls the list shows nothing.
    if (atOnce) host.showPressed(id) else host.post(SHOWS_AFTER_MS, show)
  }

  fun move(pointer: Int, x: Float, y: Float) {
    if (pointer == this.pointer && hypot(x - this.x, y - this.y) > slop) cancel()
  }

  fun up(pointer: Int) {
    if (pointer != this.pointer) return
    val taken = id
    cancel()
    host.accept(taken)
  }

  /** The press goes on and takes nothing any more. */
  fun cancel() {
    if (pointer == NONE) return
    pointer = NONE
    id = NONE
    host.cancel(show)
    host.showPressed(NONE)
  }

  companion object {
    private const val NONE = -1
    const val SHOWS_AFTER_MS = 60L
  }
}
