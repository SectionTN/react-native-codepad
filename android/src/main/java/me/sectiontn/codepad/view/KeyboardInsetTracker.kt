package me.sectiontn.codepad.view

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat

/** Listens to the window's IME insets on behalf of one view and reports the keyboard's top in window pixels. */
internal class KeyboardInsetTracker(private val view: View, private val apply: (keyboardTop: Int) -> Unit) {
  // The window applies the end state before an IME animation's first frame. Skipping it lets a page ride the frames.
  private var animating = false

  // Progress frames arrive on every view with a callback; androidx emulates them below API 30.
  private val callback = object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
    override fun onPrepare(animation: WindowInsetsAnimationCompat) {
      if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) animating = true
    }

    override fun onProgress(insets: WindowInsetsCompat, running: List<WindowInsetsAnimationCompat>): WindowInsetsCompat {
      if (running.any { it.typeMask and WindowInsetsCompat.Type.ime() != 0 }) update(insets)
      return insets
    }

    override fun onEnd(animation: WindowInsetsAnimationCompat) {
      if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) animating = false
      ViewCompat.getRootWindowInsets(view)?.let(::update)
    }
  }

  fun start() {
    ViewCompat.setWindowInsetsAnimationCallback(view, callback)
    ViewCompat.setOnApplyWindowInsetsListener(view) { _, insets ->
      if (!animating) update(insets)
      insets
    }
    ViewCompat.getRootWindowInsets(view)?.let(::update)
  }

  fun stop() {
    ViewCompat.setWindowInsetsAnimationCallback(view, null)
    ViewCompat.setOnApplyWindowInsetsListener(view, null)
    apply(Int.MAX_VALUE)
  }

  private fun update(insets: WindowInsetsCompat) {
    val mode = activity(view.context)?.window?.attributes?.softInputMode ?: 0
    if (!KeyboardInset.applies(mode)) {
      apply(Int.MAX_VALUE)
      return
    }
    val root = view.rootView ?: return
    val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
    apply(KeyboardInset.keyboardTop(root.height, ime))
  }

  private fun activity(context: Context): Activity? {
    var c: Context? = context
    while (c is ContextWrapper) {
      if (c is Activity) return c
      c = c.baseContext
    }
    return null
  }
}
