package codepad.example

import android.os.SystemClock
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.HorizontalScrollView
import android.widget.LinearLayout
import android.widget.ScrollView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.platform.app.InstrumentationRegistry
import me.sectiontn.codepad.view.CodeEditorView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** A page-mode editor under avoidKeyboard in a ScrollView, with keyboard tops injected through the tracker's path. */
@RunWith(AndroidJUnit4::class)
class PageKeyboardTest {
  private val text = List(60) { "line $it" }.joinToString("\n")

  // The editor 600 px wide and 3200 px tall between spacers of above and below px, in a ScrollView. Framed, the
  // ScrollView is 1600 px tall at the top of a FrameLayout, so a top margin moves it without resizing it.
  private fun page(
    s: ActivityScenario<TestActivity>,
    above: Int = 0,
    sideways: Boolean = false,
    below: Int = 4000,
    framed: Boolean = false,
    // innerHeight px tall and 600 px down an outer ScrollView, scrolled to show it at the top.
    nested: Boolean = false,
    innerHeight: Int = 1600,
    editorHeight: Int = 3200,
  ): ScrollView {
    var page: ScrollView? = null
    s.onActivity { a ->
      val editor = a.editor
      (editor.parent as ViewGroup).removeView(editor)
      val column = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
      if (above > 0) column.addView(View(a), LinearLayout.LayoutParams(600, above))
      if (sideways) {
        column.addView(HorizontalScrollView(a).apply {
            isFillViewport = true
            addView(editor, FrameLayout.LayoutParams(600, editorHeight))
          })
      } else {
        column.addView(editor, LinearLayout.LayoutParams(600, editorHeight))
      }
      if (below > 0) column.addView(View(a), LinearLayout.LayoutParams(600, below))
      page = ScrollView(a).apply { addView(column) }
      if (framed) {
        a.setContentView(FrameLayout(a).apply { addView(page, FrameLayout.LayoutParams(600, 1600)) })
      } else if (nested) {
        val outer = LinearLayout(a).apply { orientation = LinearLayout.VERTICAL }
        outer.addView(View(a), LinearLayout.LayoutParams(600, 600))
        outer.addView(page, LinearLayout.LayoutParams(600, innerHeight))
        outer.addView(View(a), LinearLayout.LayoutParams(600, 3000))
        a.setContentView(ScrollView(a).apply { addView(outer) })
      } else {
        a.setContentView(page)
      }
      editor.setScrollEnabled(false)
      editor.setAvoidKeyboard(true)
      editor.setInitialText(text)
    }
    InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    if (nested) {
      s.onActivity { (page!!.parent.parent as ScrollView).scrollTo(0, 600) }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    }
    return page!!
  }

  // Lets one frame draw, which runs the window's scroll listeners as a scroll by hand does.
  private fun awaitFrame() {
    val drawn = CountDownLatch(1)
    onMain { Choreographer.getInstance().postFrameCallback { drawn.countDown() } }
    drawn.await(2, TimeUnit.SECONDS)
    InstrumentationRegistry.getInstrumentation().waitForIdleSync()
  }

  private fun imeShown(view: View): Boolean =
    ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true

  private fun windowTop(view: View): Int = IntArray(2).also { view.getLocationInWindow(it) }[1]

  private fun density(editor: CodeEditorView): Float = editor.resources.displayMetrics.density

  // The caret row's window top and bottom in px, from the last published frame.
  private fun caretRow(editor: CodeEditorView): Pair<Float, Float> {
    val caret = editor.frame.caret ?: error("no caret in the frame")
    val top = windowTop(editor)
    return top + caret.top * density(editor) to top + caret.bottom * density(editor)
  }

  // Puts the caret on the line whose row ends about 250 px above the page's bottom, and draws.
  private fun caretLow(page: ScrollView, editor: CodeEditorView) {
    editor.core.setSelection(0, 0)
    draw(editor)
    val (rowTop, rowBottom) = caretRow(editor)
    val line = ((windowTop(page) + page.height - 250 - rowTop) / (rowBottom - rowTop)).toInt()
    editor.core.setSelection(text.indexOf("line $line\n"), text.indexOf("line $line\n"))
    draw(editor)
  }

  @Test
  fun aKeyboardOverTheCaretScrollsThePageUntilTheRowClearsIt() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        caretLow(page, editor)
        val (rowTop, rowBottom) = caretRow(editor)
        val keyboard = (rowBottom - 150).toInt()
        editor.applyKeyboardTop(keyboard)
        val (_, after) = caretRow(editor)
        assertTrue("row ends at $after over a keyboard at $keyboard", after <= keyboard && after > keyboard - (rowBottom - rowTop))
        assertTrue("the page scrolled", page.scrollY > 0)
      }
    }
  }

  @Test
  fun pageModeLeavesTheKeyboardOutOfTheEditorsInset() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        caretLow(page, editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        draw(editor)
        assertEquals(0f, editor.frame.scrollY, 0f)
        assertEquals(0, viewportOf(editor).insetBottom)
      }
    }
  }

  @Test
  fun keyboardOffsetKeepsTheRowThatFarAboveTheKeyboard() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        editor.setKeyboardOffset(52f)
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        val raised = keyboard - Math.round(52 * density(editor))
        val (_, after) = caretRow(editor)
        assertTrue("row ends at $after over a raised line at $raised", after <= raised)
      }
    }
  }

  @Test
  fun anUnfocusedEditorLeavesThePageAlone() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        caretLow(page, editor)
        val before = page.scrollY
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        assertEquals(before, page.scrollY)
      }
    }
  }

  @Test
  fun aHorizontalScrollerBetweenIsSkipped() {
    launch().use { s ->
      val page = page(s, sideways = true)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        assertTrue("the page scrolled", page.scrollY > 0)
        assertTrue(caretRow(editor).second <= keyboard)
      }
    }
  }

  @Test
  fun keyboardOffsetCoversAScrollingEditorThatEndsJustAboveTheKeyboard() {
    launch().use { s ->
      val editor = s.editor()
      onMain {
        editor.setAvoidKeyboard(true)
        editor.setInitialText(text)
        editor.setKeyboardOffset(52f)
        editor.requestFocus()
        draw(editor)
        val before = viewportOf(editor).insetBottom
        editor.applyKeyboardTop(windowTop(editor) + editor.height + 20)
        assertEquals(Math.round(52 * density(editor)) - 20, viewportOf(editor).insetBottom - before)
      }
    }
  }

  @Test
  fun theEditorsOwnFocusLeavesThePageWhereItWas() {
    launch().use { s ->
      // A ScrollView scrolls a focused child taller than itself to its top, here 300 px.
      val page = page(s, above = 300)
      val editor = s.editor()
      onMain {
        assertEquals(0, page.scrollY)
        editor.focus()
        val after = page.scrollY
        editor.blur()
        assertEquals(0, after)
      }
      // The keyboard focus() opened is closed before the next test reads the window's insets.
      val end = SystemClock.uptimeMillis() + 3000
      while (SystemClock.uptimeMillis() < end && onMain { imeShown(editor) }) Thread.sleep(50)
    }
  }

  @Test
  fun theScrollerShrinkingWhileTheKeyboardIsUpRevealsAgain() {
    launch().use { s ->
      // The editor ends the page and the page sits at its end, so only room from a smaller scroller lifts the row.
      val page = page(s, below = 0)
      val editor = s.editor()
      val keyboard = onMain {
        editor.requestFocus()
        page.scrollTo(0, (page.getChildAt(0).height - page.height).coerceAtLeast(0))
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        assertTrue("the row starts covered", caretRow(editor).second > keyboard)
        page.layoutParams = page.layoutParams.apply { height = page.height - 600 }
        keyboard
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertTrue("row ends at ${caretRow(editor).second} over $keyboard", caretRow(editor).second <= keyboard) }
    }
  }

  @Test
  fun theScrollerGrowingBackAsTheKeyboardClosesLeavesThePage() {
    launch().use { s ->
      // A 1200 px editor 800 px down a framed page, which an avoiding view has shortened to 1000 px for the keyboard.
      val page = page(s, above = 800, framed = true, editorHeight = 1200)
      val editor = s.editor()
      fun resize(height: Int) {
        page.layoutParams = (page.layoutParams as FrameLayout.LayoutParams).apply { this.height = height }
      }
      onMain {
        resize(1000)
        editor.requestFocus()
      }
      awaitFrame()
      onMain {
        editor.applyKeyboardTop(windowTop(page) + 1000)
        // A scroll by hand leaves the editor's top inside the page and its bottom below.
        page.scrollTo(0, 100)
      }
      awaitFrame()
      // The keyboard closes and the avoiding view gives the page its height back.
      onMain {
        editor.applyKeyboardTop(Int.MAX_VALUE)
        resize(1600)
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertEquals(100, page.scrollY) }
    }
  }

  @Test
  fun theScrollerGrowingBackLeavesACaretRowCutByThePageTop() {
    launch().use { s ->
      val page = page(s, above = 800, framed = true, editorHeight = 1200)
      val editor = s.editor()
      fun resize(height: Int) {
        page.layoutParams = (page.layoutParams as FrameLayout.LayoutParams).apply { this.height = height }
      }
      onMain {
        // React Native's views draw their own clip, so nothing clips the editor to the page, and a toolbar sits above.
        page.clipChildren = false
        (page.parent as ViewGroup).clipChildren = false
        page.layoutParams = (page.layoutParams as FrameLayout.LayoutParams).apply { topMargin = 300 }
        resize(1000)
        editor.requestFocus()
        editor.core.setSelection(0, 0)
      }
      // Lets the scroll the page animates for the focus end.
      awaitFrame()
      Thread.sleep(400)
      awaitFrame()
      onMain {
        editor.applyKeyboardTop(windowTop(page) + 1000)
        // A scroll by hand leaves the top half of the caret's row above the page.
        val (top, bottom) = caretRow(editor)
        page.scrollTo(0, page.scrollY + (top - windowTop(page)).toInt() + ((bottom - top) / 2).toInt())
      }
      awaitFrame()
      val scrolled = onMain { page.scrollY }
      onMain { editor.applyKeyboardTop(Int.MAX_VALUE) }
      // The avoiding view gives the page its height back over several frames, as the keyboard animation does.
      for (height in 1100..1600 step 100) {
        onMain { resize(height) }
        awaitFrame()
      }
      // Lets a scroll the page animated end.
      Thread.sleep(400)
      awaitFrame()
      onMain { assertEquals(scrolled, page.scrollY) }
    }
  }

  @Test
  fun anAppScrollAsTheScrollerGrowsStays() {
    launch().use { s ->
      val page = page(s, above = 800, framed = true, editorHeight = 1200)
      val editor = s.editor()
      fun resize(height: Int) {
        page.layoutParams = (page.layoutParams as FrameLayout.LayoutParams).apply { this.height = height }
      }
      onMain {
        resize(1000)
        editor.requestFocus()
      }
      awaitFrame()
      // The app scrolls the page and the page grows in the same frame, with the caret in view.
      onMain {
        page.scrollTo(0, 200)
        resize(1600)
      }
      awaitFrame()
      onMain { assertEquals(200, page.scrollY) }
    }
  }

  @Test
  fun anInnerScrollerThatShrinksIntoThePageShowsTheCaret() {
    launch().use { s ->
      // The inner ScrollView fits its editor, so the outer one is the page until the inner one gets shorter.
      val page = page(s, nested = true, below = 0, innerHeight = ViewGroup.LayoutParams.WRAP_CONTENT)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        editor.core.setSelection(0, 0)
        draw(editor)
        val (rowTop, rowBottom) = caretRow(editor)
        val line = ((windowTop(page) + 1000 - rowTop) / (rowBottom - rowTop)).toInt()
        editor.core.setSelection(text.indexOf("line $line\n"), text.indexOf("line $line\n"))
        draw(editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() + 100)
        page.layoutParams = page.layoutParams.apply { height = 600 }
      }
      awaitFrame()
      onMain {
        val bottom = windowTop(page) + page.height
        assertTrue("row ends at ${caretRow(editor).second} under a page ending at $bottom", caretRow(editor).second <= bottom + 0.5f)
      }
    }
  }

  @Test
  fun aShortRevealIsDroppedWhenAScrollerAboveMoves() {
    launch().use { s ->
      val page = page(s, nested = true, below = 0)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        page.scrollTo(0, page.getChildAt(0).height)
        editor.core.setSelection(text.length, text.length)
        draw(editor)
        // The page sits at its end, so the reveal comes up short.
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 100)
      }
      awaitFrame()
      val scrolled = onMain {
        (page.parent.parent as ScrollView).scrollBy(0, -300)
        page.scrollY
      }
      awaitFrame()
      // Content grows below the editor, which retries a short reveal while the page sits where the reveal left it.
      onMain {
        val column = page.getChildAt(0) as LinearLayout
        column.addView(View(page.context), LinearLayout.LayoutParams(600, 600))
      }
      awaitFrame()
      onMain { assertEquals(scrolled, page.scrollY) }
    }
  }

  @Test
  fun anOuterScrollerMovedByHandLeavesThePage() {
    launch().use { s ->
      val page = page(s, nested = true)
      val editor = s.editor()
      val scrolled = onMain {
        editor.requestFocus()
        caretLow(page, editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() + 100)
        // The outer scroller moved by hand takes the row under the keyboard, then a sibling grows by a pixel.
        (page.parent.parent as ScrollView).scrollBy(0, -300)
        val spacer = (page.getChildAt(0) as ViewGroup).getChildAt(1)
        spacer.layoutParams = spacer.layoutParams.apply { height += 1 }
        page.scrollY
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertEquals(scrolled, page.scrollY) }
    }
  }

  @Test
  fun aLayoutThatLeavesTheScrollerAloneKeepsAPageScrolledByHand() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      val scrolled = onMain {
        editor.requestFocus()
        caretLow(page, editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        page.scrollBy(0, -100)
        // A sibling grows by a pixel: the window lays out, the scroller keeps its size.
        val spacer = (page.getChildAt(0) as ViewGroup).getChildAt(1)
        spacer.layoutParams = spacer.layoutParams.apply { height += 1 }
        page.scrollY
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertEquals(scrolled, page.scrollY) }
    }
  }

  @Test
  fun anEditorResizeKeepsAPageScrolledByHand() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      val scrolled = onMain {
        editor.requestFocus()
        caretLow(page, editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        page.scrollBy(0, -100)
        // The app grows the editor, as a gap opening under a line does through onContentSizeChange.
        editor.layoutParams = editor.layoutParams.apply { height += 120 }
        page.scrollY
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertEquals(scrolled, page.scrollY) }
    }
  }

  @Test
  fun theEditorGrowingAfterAShortRevealShowsTheCaret() {
    launch().use { s ->
      // The editor ends the page at its end, so the reveal comes up short until the app grows the editor.
      val page = page(s, below = 0)
      val editor = s.editor()
      val keyboard = onMain {
        editor.requestFocus()
        page.scrollTo(0, (page.getChildAt(0).height - page.height).coerceAtLeast(0))
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        assertTrue("the row starts covered", caretRow(editor).second > keyboard)
        editor.layoutParams = editor.layoutParams.apply { height += 300 }
        keyboard
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertTrue("row ends at ${caretRow(editor).second} over $keyboard", caretRow(editor).second <= keyboard + 0.5f) }
    }
  }

  @Test
  fun aPageScrolledByHandAfterAShortRevealStaysWhenTheEditorGrows() {
    launch().use { s ->
      val page = page(s, below = 0)
      val editor = s.editor()
      val scrolled = onMain {
        editor.requestFocus()
        page.scrollTo(0, (page.getChildAt(0).height - page.height).coerceAtLeast(0))
        caretLow(page, editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        page.scrollBy(0, -300)
        editor.layoutParams = editor.layoutParams.apply { height += 300 }
        page.scrollY
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertEquals(scrolled, page.scrollY) }
    }
  }

  @Test
  fun theSameKeyboardTopAgainLeavesAPageScrolledByHand() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        page.scrollBy(0, -80)
        val scrolled = page.scrollY
        // The tracker applies the same top again on the next insets pass.
        editor.applyKeyboardTop(keyboard)
        assertEquals(scrolled, page.scrollY)
      }
    }
  }

  @Test
  fun closingTheKeyboardLeavesAPageScrolledByHand() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      onMain {
        editor.requestFocus()
        caretLow(page, editor)
        editor.applyKeyboardTop(caretRow(editor).second.toInt() - 150)
        // The caret scrolled out above the page by hand, then the keyboard closes with the focus kept.
        page.scrollBy(0, page.height)
        val scrolled = page.scrollY
        assertTrue("the row is above the page", caretRow(editor).second < windowTop(page))
        editor.applyKeyboardTop(windowTop(page) + page.height + 500)
        editor.applyKeyboardTop(Int.MAX_VALUE)
        assertEquals(scrolled, page.scrollY)
      }
    }
  }

  @Test
  fun aShortRevealTakesTheRoomOfContentGrowingBelow() {
    launch().use { s ->
      // A 100 px spacer ends the page and the page sits at its end, so the first reveal comes up short.
      val page = page(s, below = 100)
      val editor = s.editor()
      val keyboard = onMain {
        editor.requestFocus()
        page.scrollTo(0, (page.getChildAt(0).height - page.height).coerceAtLeast(0))
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() - 600
        editor.applyKeyboardTop(keyboard)
        assertTrue("the row starts covered", caretRow(editor).second > keyboard)
        // The spacer grows: the page gets more to scroll and the scroller keeps its size.
        val spacer = (page.getChildAt(0) as ViewGroup).getChildAt(1)
        spacer.layoutParams = spacer.layoutParams.apply { height += 800 }
        keyboard
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertTrue("row ends at ${caretRow(editor).second} over $keyboard", caretRow(editor).second <= keyboard + 0.5f) }
    }
  }

  @Test
  fun theScrollerMovingDownUnderTheKeyboardRevealsAgain() {
    launch().use { s ->
      val page = page(s, framed = true)
      val editor = s.editor()
      val keyboard = onMain {
        editor.requestFocus()
        caretLow(page, editor)
        val keyboard = caretRow(editor).second.toInt() + 100
        editor.applyKeyboardTop(keyboard)
        // A header above grows: the scroller keeps its size and moves down, taking the row under the keyboard.
        page.layoutParams = (page.layoutParams as FrameLayout.LayoutParams).apply { topMargin = 300 }
        keyboard
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertTrue("row ends at ${caretRow(editor).second} over $keyboard", caretRow(editor).second <= keyboard + 0.5f) }
    }
  }

  // A field above can leave the keyboard up when the editor takes the focus, so the top never changes.
  @Test
  fun focusWithTheKeyboardAlreadyUpShowsTheCaret() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      var keyboard = 0
      onMain {
        caretLow(page, editor)
        keyboard = caretRow(editor).second.toInt() - 150
        editor.applyKeyboardTop(keyboard)
        editor.requestFocus()
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain {
        val (_, after) = caretRow(editor)
        assertTrue("row ends at $after over a keyboard at $keyboard", after <= keyboard)
      }
    }
  }

  @Test
  fun enterOnTheLastLineShowsTheNewRowOnceTheEditorGrows() {
    launch().use { s ->
      // The page sits at its end, so the new row only rises once the app grows the editor.
      val page = page(s, below = 100)
      val editor = s.editor()
      // Sizes the editor to its text, as an app does from onContentSizeChange.
      fun fit() {
        val h = kotlin.math.ceil(editor.frame.contentHeight * density(editor)).toInt()
        editor.layoutParams = editor.layoutParams.apply { height = h }
      }
      onMain { fit() }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      val keyboard = onMain {
        editor.requestFocus()
        page.scrollTo(0, (page.getChildAt(0).height - page.height).coerceAtLeast(0))
        editor.core.setSelection(text.length, text.length)
        draw(editor)
        val (top, bottom) = caretRow(editor)
        val keyboard = (bottom + (bottom - top) / 2).toInt()
        editor.applyKeyboardTop(keyboard)
        editor.typeText("\n")
        keyboard
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { fit() }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertTrue("row ends at ${caretRow(editor).second} over $keyboard", caretRow(editor).second <= keyboard + 0.5f) }
    }
  }

  @Test
  fun aNarrowerEditorThatRewrapsItsTextShowsTheCaret() {
    launch().use { s ->
      val page = page(s)
      val editor = s.editor()
      val wrapped = List(60) { "word ".repeat(12) }.joinToString("\n")
      val keyboard = onMain {
        editor.setSoftWrap(true)
        editor.setInitialText(wrapped)
        editor.requestFocus()
        editor.core.setSelection(wrapped.indexOf("\n") * 10, wrapped.indexOf("\n") * 10)
        draw(editor)
        val keyboard = caretRow(editor).second.toInt() + 50
        editor.applyKeyboardTop(keyboard)
        // More rows above the caret move its row under the keyboard, and the scroller keeps its size.
        editor.layoutParams = editor.layoutParams.apply { width = 400 }
        keyboard
      }
      InstrumentationRegistry.getInstrumentation().waitForIdleSync()
      onMain { assertTrue("row ends at ${caretRow(editor).second} over $keyboard", caretRow(editor).second <= keyboard + 0.5f) }
    }
  }
}
