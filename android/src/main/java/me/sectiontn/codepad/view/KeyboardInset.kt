package me.sectiontn.codepad.view

import android.view.WindowManager
import kotlin.math.roundToInt

/** The keyboard on the screen, in px from the bottom of its window. The navigation bar under it counts too. */
data class Keyboard(
  /** What it takes in this frame, while it slides too. */
  val now: Int = 0,
  /** What it takes once it rests. */
  val rest: Int = 0,
  /** It is up, also one that floats and takes nothing. */
  val shown: Boolean = false,
  /** With adjustPan the window moves by itself, so nothing can stand on the keyboard. */
  val pans: Boolean = false,
)

/** The arithmetic behind KeyboardInsetTracker, kept pure so JUnit covers it. */
internal object KeyboardInset {
  // Less than any keyboard with keys takes. A bar for a hardware keyboard takes about 50.
  private const val LOWEST_DP = 120

  /** The keyboard's top in window pixels, Int.MAX_VALUE with no keyboard up. */
  fun keyboardTop(windowHeight: Int, imeBottom: Int): Int = if (imeBottom <= 0) Int.MAX_VALUE else windowHeight - imeBottom

  /** Pixels of the view under a keyboard whose top is at keyboardTop, both in window coordinates. */
  fun overlap(viewBottomInWindow: Int, keyboardTop: Int): Int =
    if (keyboardTop == Int.MAX_VALUE) 0 else maxOf(0, viewBottomInWindow - keyboardTop)

  /** adjustPan moves the whole window instead, so an inset on top of it would double the avoidance. */
  fun applies(softInputMode: Int): Boolean =
    softInputMode and WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST != WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN

  /** Whether a keyboard with keys rests at the bottom. [bar] is the navigation bar's height. */
  fun hasKeys(keyboard: Keyboard, bar: Int, density: Float): Boolean = keyboard.rest - bar > LOWEST_DP * density

  /** Whether it has a top to stand on, too. */
  fun docked(keyboard: Keyboard, bar: Int, density: Float): Boolean = !keyboard.pans && hasKeys(keyboard, bar, density)

  /** The part of [strip] a keyboard brings with it, which grows with the keyboard so that the text does not jump. */
  fun roomOnKeyboard(keyboard: Keyboard, bar: Int, strip: Int, density: Float): Int =
    if (keyboard.pans) 0 else (keyboard.now - bar - LOWEST_DP * density + strip).roundToInt().coerceIn(0, strip)

  /** The lowest window y for the caret's row, over the app's bar on the keyboard and a [strip] on that bar or on [floor]. */
  fun caretLimit(keyboardTop: Int, offset: Int, strip: Int, floor: Int): Int {
    val limit = if (keyboardTop == Int.MAX_VALUE) keyboardTop else keyboardTop - offset
    return if (strip == 0) limit else minOf(limit, floor - offset - strip)
  }
}
