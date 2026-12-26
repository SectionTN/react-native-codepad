package me.sectiontn.codepad.lang.kv_lite

import me.sectiontn.codepad.syntax.LanguageProvider

class KvLiteLanguage : LanguageProvider {
  override val id: String = "kv_lite"
  override val languagePointer: Long get() = nativeLanguage()
  override val highlights: String = HIGHLIGHTS
  override val injections: String = INJECTIONS
  override val indents: String? = INDENTS
  override val indentTriggers: String? = INDENT_TRIGGERS
  override val completions: String? = COMPLETIONS

  private external fun nativeLanguage(): Long

  companion object {
    init {
      System.loadLibrary("codepad_lang_kv_lite")
    }

    private val HIGHLIGHTS: String = """(key) @property

"=" @operator

(string) @string

(number) @number

(boolean) @boolean

(comment) @comment

["begin" "end"] @keyword
"""
    private val INJECTIONS: String = """"""
    private val INDENTS: String = """(group) @indent.begin

(group
  "end" @indent.branch @indent.end)
"""
    private val INDENT_TRIGGERS: String = """end
begin	o	end"""
    private val COMPLETIONS: String = """begin
end
false
true
names	key
signs	-"""
  }
}
