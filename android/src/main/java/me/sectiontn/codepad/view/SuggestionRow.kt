package me.sectiontn.codepad.view

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Bundle
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.MetricAffectingSpan
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.Button
import android.widget.TextView
import me.sectiontn.codepad.core.CompletionLabels
import me.sectiontn.codepad.core.CompletionRow
import kotlin.math.ceil
import kotlin.math.roundToInt

/** The fonts of the list, shared by its rows. */
internal class SuggestionInk(val style: SuggestionStyle, val typeface: Typeface, val density: Float) {
  val label = paint(typeface, style.labelSize)
  val small = paint(Typeface.DEFAULT, style.smallSize)
  val badge = paint(Typeface.create("sans-serif-medium", Typeface.NORMAL), style.smallSize).apply { textAlign = Paint.Align.CENTER }
  val bold: Typeface = Typeface.create(typeface, Typeface.BOLD)
  val fill = Paint(Paint.ANTI_ALIAS_FLAG)
  val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = maxOf(1, dp(1)).toFloat()
  }

  // Measured once per text, since every letter brings back most of the same ones.
  private val labels = HashMap<String, Int>()
  private val details = HashMap<String, Int>()
  private val measuring = paint(bold, style.labelSize)

  fun dp(value: Int): Int = (value * density).roundToInt()

  /** In bold, which the matched letters have and which is never narrower. */
  fun labelWidth(text: String): Int = width(labels, measuring, text)

  fun smallWidth(text: String): Int = width(details, small, text)

  private fun width(known: HashMap<String, Int>, paint: TextPaint, text: String): Int {
    if (known.size >= MOST_WIDTHS) known.clear()
    return known.getOrPut(text) { ceil(paint.measureText(text)).toInt() }
  }

  private fun paint(typeface: Typeface, size: Float) = TextPaint(FLAGS).also {
    it.typeface = typeface
    it.textSize = size
  }

  private companion object {
    const val MOST_WIDTHS = 20_000
    const val FLAGS = Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG
  }
}

/** One item as drawn: a row of the popup, or a chip of the strip. */
internal class SuggestionRow(context: Context, private val ink: SuggestionInk, private val chip: Boolean, private val take: (id: Int) -> Boolean) :
  View(context) {
  /** The item's id in the core, -1 for a message, which nobody can take. */
  var item = -1
    private set

  /** The widest a chip gets. */
  var mostWidth = Int.MAX_VALUE
    set(value) {
      if (field != value) requestLayout()
      field = value
    }

  private var row: CompletionRow? = null
  private var message = ""
  private var look: SuggestionLook? = null
  private var selected = false
  private var pressed = false
  private var label: Layout? = null
  private var labelFor = -1
  private var detail: CharSequence = ""
  private var detailWidth = 0
  private var matchColor = 0

  // Colors change with the highlight, and a layout reads them when it draws.
  private inner class Matched : MetricAffectingSpan() {
    override fun updateMeasureState(paint: TextPaint) {
      paint.typeface = ink.bold
      if (!ink.bold.isBold) paint.isFakeBoldText = true
    }

    override fun updateDrawState(paint: TextPaint) {
      updateMeasureState(paint)
      paint.color = matchColor
    }
  }

  fun show(row: CompletionRow, look: SuggestionLook, selected: Boolean, pressed: Boolean) {
    item = row.id
    val spoken = SuggestionText.name(row, look.labels)
    if (contentDescription != spoken) contentDescription = spoken
    if (row != this.row) {
      this.row = row
      rewrite()
    }
    paint(look, selected, pressed)
  }

  fun showMessage(text: String, look: SuggestionLook) {
    item = -1
    row = null
    message = text
    contentDescription = text
    rewrite()
    paint(look, selected = false, pressed = false)
  }

  fun paint(look: SuggestionLook, selected: Boolean, pressed: Boolean) {
    if (look === this.look && selected == this.selected && pressed == this.pressed) return
    // Other colors can give a kind a badge, which moves the label of a chip.
    if (look !== this.look) rewrite()
    this.look = look
    this.selected = selected
    this.pressed = pressed
    invalidate()
  }

  private fun rewrite() {
    label = null
    requestLayout()
    invalidate()
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    val row = row
    val width = when {
      !chip -> MeasureSpec.getSize(widthMeasureSpec)
      row == null -> ink.smallWidth(message)
      else -> (textStart(row) + ink.labelWidth(row.label) + ink.dp(CHIP_END)).coerceIn(ink.dp(MIN_CHIP), maxOf(ink.dp(MIN_CHIP), mostWidth))
    }
    val height = if (chip) ink.style.chipHeight else ink.style.rowHeight
    if (row != null && (label == null || labelFor != width)) write(row, width)
    setMeasuredDimension(width, height)
  }

  // A chip of a plain name has no dot, which only keeps the labels of a column in line.
  private fun hasBadge(row: CompletionRow) = !chip || look?.colors?.badge(row.kind)?.letter?.isNotEmpty() == true

  private fun badgeStart() = ink.dp(if (chip) CHIP_BADGE else ROW_BADGE)

  private fun textStart(row: CompletionRow): Int = when {
    !hasBadge(row) -> ink.dp(CHIP_START)
    chip -> ink.dp(CHIP_BADGE) + ink.style.badge + ink.dp(CHIP_GAP)
    else -> labelInset(ink)
  }

  // The label takes what it needs, and the detail what is left.
  private fun write(row: CompletionRow, width: Int) {
    val room = maxOf(1, width - textStart(row) - ink.dp(if (chip) CHIP_END else ROW_END))
    val text = SpannableString(row.label.replace('\n', ' '))
    for (run in SuggestionText.matchedRuns(row.label, row.matched)) {
      text.setSpan(Matched(), run.start, run.end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    val taken = minOf(room, ceil(Layout.getDesiredWidth(text, ink.label)).toInt())
    label = StaticLayout.Builder.obtain(text, 0, text.length, ink.label, taken)
      .setMaxLines(1)
      .setEllipsize(TextUtils.TruncateAt.END)
      .setTextDirection(TextDirectionHeuristics.FIRSTSTRONG_LTR)
      .setIncludePad(false)
      .build()
    labelFor = width
    val left = room - taken - ink.dp(DETAIL_GAP)
    detail = if (chip || row.detail.isEmpty() || left <= 0) "" else {
      TextUtils.ellipsize(row.detail.replace('\n', ' '), ink.small, left.toFloat(), TextUtils.TruncateAt.END)
    }
    detailWidth = if (detail.isEmpty()) 0 else ceil(ink.small.measureText(detail, 0, detail.length)).toInt()
  }

  override fun onDraw(canvas: Canvas) {
    val colors = look?.colors ?: return
    val row = row
    val middle = height / 2f
    if (row == null) {
      ink.small.color = colors.detail
      canvas.drawText(message, if (chip) 0f else labelInset(ink).toFloat(), centered(ink.small, middle), ink.small)
      return
    }
    val on = selected || pressed
    if (chip) {
      val half = ink.edge.strokeWidth / 2
      val round = ink.dp(CHIP_ROUND).toFloat()
      if (pressed) {
        ink.fill.color = colors.selected
        canvas.drawRoundRect(half, half, width - half, height - half, round, round, ink.fill)
      }
      ink.edge.color = colors.border
      canvas.drawRoundRect(half, half, width - half, height - half, round, round, ink.edge)
    } else if (pressed) {
      ink.fill.color = colors.selected
      canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), ink.fill)
    }
    if (hasBadge(row)) drawBadge(canvas, colors.badge(row.kind), on, middle)
    val label = label ?: return
    val baseline = centered(ink.label, middle)
    ink.label.color = if (on) colors.selectedForeground else colors.foreground
    matchColor = if (on) colors.selectedMatch else colors.match
    canvas.save()
    // A font that stands in for a missing letter can be higher, so the baseline counts and not the box.
    canvas.translate(textStart(row).toFloat(), baseline - label.getLineBaseline(0))
    label.draw(canvas)
    canvas.restore()
    if (detail.isEmpty()) return
    ink.small.color = if (on) colors.selectedDetail else colors.detail
    canvas.drawText(detail, 0, detail.length, (width - ink.dp(ROW_END) - detailWidth).toFloat(), baseline, ink.small)
  }

  private fun drawBadge(canvas: Canvas, badge: KindBadge, on: Boolean, middle: Float) {
    val side = ink.style.badge
    val start = badgeStart().toFloat()
    val center = start + side / 2f
    val color = if (on) badge.selectedColor else badge.color
    if (badge.letter.isEmpty()) {
      ink.fill.color = color
      canvas.drawCircle(center, middle, DOT_RADIUS * ink.density, ink.fill)
      return
    }
    val top = ((height - side) / 2).toFloat()
    val round = ink.dp(BADGE_ROUND).toFloat()
    ink.fill.color = badge.fill
    canvas.drawRoundRect(start, top, start + side, top + side, round, round, ink.fill)
    ink.badge.color = color
    canvas.drawText(badge.letter, center, centered(ink.badge, middle), ink.badge)
  }

  private fun centered(paint: Paint, middle: Float) = middle - (paint.ascent() + paint.descent()) / 2

  override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
    super.onInitializeAccessibilityNodeInfo(info)
    if (item < 0) {
      info.className = TextView::class.java.name
      return
    }
    info.className = Button::class.java.name
    info.isSelected = selected
    info.isClickable = true
    info.addAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_CLICK)
  }

  // Not a clickable view, which would take the touches of the list.
  override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
    if (action != AccessibilityNodeInfo.ACTION_CLICK || item < 0) return super.performAccessibilityAction(action, arguments)
    return take(item)
  }

  companion object {
    // From the popup's edge to the badge, from the badge to the label, and behind the text.
    private const val ROW_BADGE = 6
    private const val ROW_GAP = 8
    const val ROW_END = 10
    const val DETAIL_GAP = 16
    private const val BADGE_ROUND = 6
    private const val DOT_RADIUS = 2.5f

    // A chip's parts with its edge of 1.
    private const val CHIP_BADGE = 6
    private const val CHIP_GAP = 5
    private const val CHIP_START = 12
    private const val CHIP_END = 13
    private const val CHIP_ROUND = 9
    private const val MIN_CHIP = 44

    /** From the popup's left edge to a label. */
    fun labelInset(ink: SuggestionInk): Int = ink.dp(ROW_BADGE) + ink.style.badge + ink.dp(ROW_GAP)
  }
}
