package codepad.example

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.SystemClock
import android.view.Choreographer
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import me.sectiontn.codepad.layout.Viewport
import me.sectiontn.codepad.view.CodeEditorView
import org.junit.Assert.assertTrue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

internal fun launch(): ActivityScenario<TestActivity> = ActivityScenario.launch(TestActivity::class.java)

internal fun ActivityScenario<TestActivity>.editor(): CodeEditorView {
  var view: CodeEditorView? = null
  onActivity { view = it.editor }
  return view ?: error("activity has no editor")
}

internal fun <T> onMain(block: () -> T): T {
  var result: T? = null
  InstrumentationRegistry.getInstrumentation().runOnMainSync { result = block() }
  @Suppress("UNCHECKED_CAST")
  return result as T
}

internal fun layout(view: View, width: Int = 600, height: Int = 400) {
  view.measure(
    View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
    View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY),
  )
  view.layout(0, 0, width, height)
}

internal fun draw(view: View): Bitmap {
  val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
  view.draw(Canvas(bitmap))
  // The app's check needs the debug switch, so the suite checks the draw's single layout calls here.
  if (view is CodeEditorView) {
    val calls = viewportOf(view).drawCalls
    assertTrue("$calls single layout calls in one draw", calls <= Viewport.DRAW_CALL_LIMIT)
  }
  return bitmap
}

internal fun viewportOf(editor: CodeEditorView): Viewport =
  CodeEditorView::class.java.getDeclaredField("viewport").apply { isAccessible = true }.get(editor) as Viewport

/** Pixels painted in a theme's pure red over the first [rows] pixel rows of the bitmap. */
internal fun redPixels(bitmap: Bitmap, rows: Int): Int {
  var n = 0
  for (y in 0 until minOf(rows, bitmap.height)) {
    for (x in 0 until bitmap.width) {
      val p = bitmap.getPixel(x, y)
      if ((p shr 16 and 0xff) > 200 && (p shr 8 and 0xff) < 80 && (p and 0xff) < 80) n++
    }
  }
  return n
}

// A device no machine has, so its keys count as hardware ones and take their letters from the virtual keyboard's map.
private const val HARDWARE = 1000

internal fun key(code: Int, action: Int = KeyEvent.ACTION_DOWN, device: Int = HARDWARE): KeyEvent {
  val now = SystemClock.uptimeMillis()
  return KeyEvent(now, now, action, code, 0, 0, device, 0)
}

internal fun press(editor: CodeEditorView, code: Int, device: Int = HARDWARE) {
  editor.dispatchKeyEvent(key(code, device = device))
  editor.dispatchKeyEvent(key(code, KeyEvent.ACTION_UP, device))
}

// Two frames of the window, so one whole frame passes after the call.
internal fun waitForFrames() {
  val passed = CountDownLatch(1)
  onMain {
    Choreographer.getInstance().postFrameCallback {
      Choreographer.getInstance().postFrameCallback { passed.countDown() }
    }
  }
  assertTrue("the window draws", passed.await(3, TimeUnit.SECONDS))
}

internal fun waitForWindowFocus(editor: CodeEditorView) {
  val deadline = SystemClock.uptimeMillis() + 5000
  while (!onMain { editor.hasWindowFocus() }) {
    assertTrue("the window never got the focus", SystemClock.uptimeMillis() < deadline)
    SystemClock.sleep(20)
  }
}

// True as soon as the keyboard is up, or gone for up false. False when that takes longer than millis.
internal fun waitForKeyboard(editor: CodeEditorView, up: Boolean, millis: Long): Boolean {
  val deadline = SystemClock.uptimeMillis() + millis
  while (true) {
    val visible = onMain { ViewCompat.getRootWindowInsets(editor)?.isVisible(WindowInsetsCompat.Type.ime()) } ?: false
    if (visible == up) return true
    if (SystemClock.uptimeMillis() >= deadline) return false
    SystemClock.sleep(50)
  }
}

// Puts the editor at the top of a page that scrolls.
internal fun page(s: ActivityScenario<TestActivity>, editor: CodeEditorView): ScrollView {
  var page: ScrollView? = null
  s.onActivity { a ->
    (editor.parent as ViewGroup).removeView(editor)
    val column = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
    column.addView(editor, LinearLayout.LayoutParams(600, 400))
    column.addView(View(a), LinearLayout.LayoutParams(600, 6000))
    page = ScrollView(a).apply { addView(column) }
    a.setContentView(page)
  }
  InstrumentationRegistry.getInstrumentation().waitForIdleSync()
  return page!!
}
