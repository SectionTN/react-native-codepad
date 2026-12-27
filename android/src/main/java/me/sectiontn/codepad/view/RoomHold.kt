package me.sectiontn.codepad.view

/** Holds the strip's room as it is while a press on the editor lasts, since the text would move under it. */
internal class RoomHold(private val host: Host) {
  interface Host {
    fun post(delayMillis: Long, task: Runnable)
    fun cancel(task: Runnable)

    /** The room can change again. */
    fun released()
  }

  var holds = false
    private set
  private var waits = false
  private val wait = Runnable { release() }

  /** Also after a press whose end got lost. */
  fun down() {
    clear()
    holds = true
  }

  /** After a mouse or a pen it waits for the second press of a double click, which would land on another line. */
  fun up(finger: Boolean) {
    if (!holds) return
    if (finger) {
      release()
    } else {
      waits = true
      host.post(DOUBLE_CLICK_MS, wait)
    }
  }

  /** A key or typed text, after which no second click comes. */
  fun typed() {
    if (waits) release()
  }

  /** The editor leaves its window. */
  fun clear() {
    if (waits) host.cancel(wait)
    waits = false
    holds = false
  }

  private fun release() {
    clear()
    host.released()
  }

  companion object {
    const val DOUBLE_CLICK_MS = 300L
  }
}
