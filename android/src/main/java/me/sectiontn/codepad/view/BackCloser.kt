package me.sectiontn.codepad.view

import android.os.Build
import android.view.View
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.annotation.RequiresApi

/** Takes Back while it listens, on the systems that send no key for it. Elsewhere the editor gets the key. */
internal class BackCloser(private val view: View, private val close: () -> Unit) {
  private var stop: (() -> Unit)? = null

  /** Off again as soon as nothing is left to close, so the system can show where Back leads. */
  fun listen(on: Boolean) {
    if (on == (stop != null) || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
    if (on) stop = Callback.register(view, close) else stop?.invoke().also { stop = null }
  }

  @RequiresApi(Build.VERSION_CODES.TIRAMISU)
  private object Callback {
    fun register(view: View, close: () -> Unit): (() -> Unit)? {
      val dispatcher = view.findOnBackInvokedDispatcher() ?: return null
      val callback = OnBackInvokedCallback { close() }
      dispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_OVERLAY, callback)
      return { dispatcher.unregisterOnBackInvokedCallback(callback) }
    }
  }
}
