package me.sectiontn.codepad.view

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import kotlin.math.roundToInt

/** The strip with one chip, which goes to the next stop of a snippet while a keyboard is on the screen. */
internal class SnippetBar(context: Context, private val host: Host) : OverlayPanel(context), OnKeyboard {
  interface Host {
    fun pointerDown(mouse: Boolean)

    /** Whether a press at this place of the bar's parent is the second half of a double tap that took an item of the list. */
    fun tapRepeats(x: Float, y: Float): Boolean

    /** Goes to the next stop. False when there was none to go to. */
    fun next(): Boolean

    /** The snippet has more stops. */
    val goesOn: Boolean

    /** A tap at this place of the bar's parent ended the snippet. */
    fun tapTaken(x: Float, y: Float)
  }

  private val density = resources.displayMetrics.density
  private val chip = Chip(context)
  private val content = FrameLayout(context).apply { addView(chip, LayoutParams(LayoutParams.WRAP_CONTENT, 0, Gravity.TOP or Gravity.LEFT)) }
  override val slider = StripSlider(context, content)
  private val cover = SuggestionCover(context)
  private var colors: PopupColors? = null
  private var stripHeight = 0
  private var pressed = false
  private var upX = 0f
  private var upY = 0f

  private val press = SuggestionPress(
    ViewConfiguration.get(context).scaledTouchSlop.toFloat(),
    object : SuggestionPress.Host {
      override fun post(delayMillis: Long, task: Runnable) {
        postDelayed(task, delayMillis)
      }

      override fun cancel(task: Runnable) {
        removeCallbacks(task)
      }

      override fun showPressed(id: Int) {
        pressed = id >= 0
        paint()
      }

      override fun accept(id: Int) {
        if (!next() || host.goesOn) return
        // The bar slides out from under the finger, and a second tap there is meant for nothing behind it.
        val root = parent as? ViewGroup ?: return
        host.tapTaken(x + upX, y + upY)
        cover.show(root, x + upX, y + upY, above = z)
      }
    },
  )

  init {
    outlineProvider = null
    elevation = density * StripSlider.ELEVATION
    addView(slider, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
  }

  /** Draws the chip on a strip over [width] px, of which a cutout takes [cutLeft] and [cutRight]. */
  fun show(text: String, colors: PopupColors, style: SuggestionStyle, width: Int, cutLeft: Int, cutRight: Int) {
    if (colors !== this.colors) {
      this.colors = colors
      slider.paint(colors)
      paint()
    }
    stripHeight = style.stripHeight
    chip.show(text, style.labelSize, width - cutLeft - cutRight - 2 * dp(StripSlider.EDGE))
    val params = chip.layoutParams as LayoutParams
    val left = dp(StripSlider.EDGE) + cutLeft
    if (params.leftMargin != left || params.height != style.chipHeight) {
      params.leftMargin = left
      params.topMargin = dp(StripSlider.CHIP_TOP)
      params.height = style.chipHeight
      chip.layoutParams = params
    }
    size(width)
  }

  override fun size(width: Int) = lay(width, stripHeight)

  private fun next(): Boolean {
    // Not while it moves out, when there is nothing left to go to.
    if (!shows || leaves || !host.next()) return false
    performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP)
    return true
  }

  private fun paint() = colors?.let { chip.paint(it, pressed) }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    val index = event.actionIndex
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> {
        parent?.requestDisallowInterceptTouchEvent(true)
        host.pointerDown(event.isFromSource(InputDevice.SOURCE_MOUSE))
        // The space above and below the chip counts for it.
        val takes = !leaves && event.x >= chip.left && event.x <= chip.right && event.buttonState and OTHER_BUTTONS == 0 &&
          !host.tapRepeats(x + event.x, y + event.y)
        press.down(event.getPointerId(0), if (takes) 0 else -1, event.x, event.y, atOnce = true)
      }
      MotionEvent.ACTION_MOVE -> for (i in 0 until event.pointerCount) press.move(event.getPointerId(i), event.getX(i), event.getY(i))
      MotionEvent.ACTION_CANCEL -> press.cancel()
      MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP -> {
        upX = event.getX(index)
        upY = event.getY(index)
        press.up(event.getPointerId(index))
      }
    }
    return true
  }

  // A screen reader finds the chip by the hover of a finger. The wheel scrolls nothing under the bar.
  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean =
    super.dispatchGenericMotionEvent(event) || event.isFromSource(InputDevice.SOURCE_CLASS_POINTER)

  override fun dropPress() = press.cancel()

  override val leaveMillis: Long get() = StripSlider.SLIDE_MS

  override fun moveIn(fromHere: Boolean) = slider.moveIn(fromHere)

  override fun moveOut(end: Runnable) = slider.moveOut(end)

  override fun hide() = slider.hide()

  override fun rest() = slider.rest()

  private fun dp(value: Int): Int = (value * density).roundToInt()

  private inner class Chip(context: Context) : TextView(context) {
    private val ground = GradientDrawable()

    init {
      background = ground
      ground.cornerRadius = dp(ROUND).toFloat()
      gravity = Gravity.CENTER
      includeFontPadding = false
      isSingleLine = true
      ellipsize = TextUtils.TruncateAt.END
      minWidth = dp(MIN)
      setPadding(dp(SPACE), 0, dp(SPACE), 0)
    }

    fun show(text: String, size: Float, most: Int) {
      if (text != this.text.toString()) this.text = text
      if (size != textSize) setTextSize(TypedValue.COMPLEX_UNIT_PX, size)
      if (most != maxWidth) maxWidth = most
    }

    fun paint(colors: PopupColors, pressed: Boolean) {
      ground.setStroke(maxOf(1, dp(1)), colors.border)
      ground.setColor(if (pressed) colors.selected else 0)
      setTextColor(if (pressed) colors.selectedForeground else colors.foreground)
    }

    override fun getAccessibilityClassName(): CharSequence = Button::class.java.name

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
      super.onInitializeAccessibilityNodeInfo(info)
      info.isClickable = true
      info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
    }

    // Not a clickable view, which would take the touches of the bar.
    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean =
      if (action == AccessibilityNodeInfo.ACTION_CLICK) next() else super.performAccessibilityAction(action, arguments)
  }

  private companion object {
    // In dp, with the edge of 1.
    const val MIN = 44
    const val SPACE = 15
    const val ROUND = 9
  }
}
