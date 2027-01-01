package me.sectiontn.codepad.view

/** Puts together what a view hears of the keyboard and what its window has, kept pure so JUnit covers it. */
internal class KeyboardWatch(private val window: Window, private val apply: (keyboardTop: Int, keyboard: Keyboard) -> Unit) {
  interface Window {
    val height: Int

    /** The keyboard at rest, or where it will rest. A window has it also when a parent keeps the insets from the view. */
    fun keyboard(): Keyboard
  }

  private var top = Int.MAX_VALUE
  private var keyboard = Keyboard()
  private var moving = false

  /** The keyboard starts to move. The window is at the end of that move before its first frame. */
  fun starts() {
    moving = true
  }

  /** A frame of the move, in which the keyboard takes [ime] px. */
  fun moves(ime: Int) = hear(ime)

  fun ends() {
    moving = false
    look()
  }

  /** The view got its insets. During a move they are at its end already, and a page would not ride the frames. */
  fun insets(ime: Int) = if (moving) report(top, now()) else hear(ime)

  /** Reads the window when the view may have heard nothing. Without a top so far it made room by itself, and gets none. */
  fun check() {
    val now = now()
    if (now == keyboard) return
    report(if (top == Int.MAX_VALUE || now.pans) Int.MAX_VALUE else KeyboardInset.keyboardTop(window.height, now.now), now)
  }

  /** Takes the window's word for all of it. */
  fun look() = hear(window.keyboard().rest)

  fun stop() {
    moving = false
    report(Int.MAX_VALUE, Keyboard())
  }

  private fun hear(ime: Int) {
    val end = window.keyboard()
    report(if (end.pans) Int.MAX_VALUE else KeyboardInset.keyboardTop(window.height, ime), if (moving) end.copy(now = ime) else end)
  }

  private fun now(): Keyboard = window.keyboard().let { if (moving) it.copy(now = keyboard.now) else it }

  private fun report(top: Int, keyboard: Keyboard) {
    this.top = top
    this.keyboard = keyboard
    apply(top, keyboard)
  }
}
