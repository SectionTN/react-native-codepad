package me.sectiontn.codepad.view

import android.view.WindowManager

/** The arithmetic behind KeyboardInsetTracker, kept pure so JUnit covers it. */
internal object KeyboardInset {
  /** The keyboard's top in window pixels, Int.MAX_VALUE with no keyboard up. */
  fun keyboardTop(windowHeight: Int, imeBottom: Int): Int = if (imeBottom <= 0) Int.MAX_VALUE else windowHeight - imeBottom

  /** Pixels of the view under a keyboard whose top is at keyboardTop, both in window coordinates. */
  fun overlap(viewBottomInWindow: Int, keyboardTop: Int): Int =
    if (keyboardTop == Int.MAX_VALUE) 0 else maxOf(0, viewBottomInWindow - keyboardTop)

  /** adjustPan moves the whole window instead, so an inset on top of it would double the avoidance. */
  fun applies(softInputMode: Int): Boolean =
    softInputMode and WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST != WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN
}
