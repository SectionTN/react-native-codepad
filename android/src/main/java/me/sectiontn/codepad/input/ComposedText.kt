package me.sectiontn.codepad.input

/** Tells a word of the code from text the keyboard still converts, by its characters and the keyboard's language. */
class ComposedText(private val converts: () -> Boolean) {
  // Asked once per composition, since it is a call to another process.
  private var known = false
  private var converted = false

  /** True when [text], what the keyboard composes now or null, must not count as typing. */
  fun suspends(text: String?): Boolean {
    if (text == null) {
      known = false
      return false
    }
    if (!known) {
      known = true
      converted = converts()
    }
    return converted || !NAME.matches(text)
  }

  companion object {
    // Letters, marks and digits of every script and the underscore, as is_name_unit of the core.
    private val NAME = Regex("[\\p{L}\\p{M}\\p{Nd}_]*")
    private val CONVERTED = setOf("zh", "yue", "ja", "ko")

    /** Whether a keyboard for this language tag composes letters that it turns into other text, as pinyin does. */
    fun converts(tag: String): Boolean = tag.split('-', '_')[0].lowercase() in CONVERTED
  }
}
