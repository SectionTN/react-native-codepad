package me.sectiontn.codepad.view

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import android.view.WindowManager
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat

/** What the system bars and a cutout take from the view's window, also where a parent took it already. */
internal fun View.windowBars(): Insets =
  ViewCompat.getRootWindowInsets(this)?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()) ?: Insets.NONE

/** Listens to the window's IME insets on behalf of one view and reports the keyboard's top in window pixels. */
internal class KeyboardInsetTracker(private val view: View, apply: (keyboardTop: Int, keyboard: Keyboard) -> Unit) : KeyboardWatch.Window {
  private val watch = KeyboardWatch(this, apply)

  // Progress frames arrive on every view with a callback, androidx emulates them below API 30.
  private val callback = object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
    override fun onPrepare(animation: WindowInsetsAnimationCompat) {
      if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) watch.starts()
    }

    override fun onProgress(insets: WindowInsetsCompat, running: List<WindowInsetsAnimationCompat>): WindowInsetsCompat {
      if (running.any { it.typeMask and WindowInsetsCompat.Type.ime() != 0 }) watch.moves(ime(insets))
      return insets
    }

    override fun onEnd(animation: WindowInsetsAnimationCompat) {
      if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) watch.ends() else watch.look()
    }
  }

  fun start() {
    ViewCompat.setWindowInsetsAnimationCallback(view, callback)
    ViewCompat.setOnApplyWindowInsetsListener(view) { _, insets ->
      watch.insets(ime(insets))
      insets
    }
    watch.look()
  }

  /** For a window that is not edge to edge: its content root takes the insets, and the listeners hear nothing. */
  fun check() = watch.check()

  fun stop() {
    ViewCompat.setWindowInsetsAnimationCallback(view, null)
    ViewCompat.setOnApplyWindowInsetsListener(view, null)
    watch.stop()
  }

  override val height: Int get() = view.rootView.height

  override fun keyboard(): Keyboard {
    val insets = ViewCompat.getRootWindowInsets(view) ?: return Keyboard()
    val ime = ime(insets)
    return Keyboard(ime, ime, insets.isVisible(WindowInsetsCompat.Type.ime()), pans = !KeyboardInset.applies(softInputMode()))
  }

  private fun ime(insets: WindowInsetsCompat): Int = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom

  // Of the view's own window, which is a dialog's inside a React Native Modal.
  private fun softInputMode(): Int = (view.rootView.layoutParams as? WindowManager.LayoutParams)?.softInputMode
    ?: activity(view.context)?.window?.attributes?.softInputMode ?: 0

  private fun activity(context: Context): Activity? {
    var c: Context? = context
    while (c is ContextWrapper) {
      if (c is Activity) return c
      c = c.baseContext
    }
    return null
  }
}
