package me.sectiontn.codepad.syntax

/** Implemented by generated language classes, found by reflection as me.sectiontn.codepad.lang.<id>.<Pascal>Language. */
interface LanguageProvider {
  val id: String
  val languagePointer: Long
  val highlights: String
  val injections: String

  /** The indents query, absent in packages built before indentation shipped. */
  val indents: String? get() = null

  /** The tokens that can close or continue a block, one per line. */
  val indentTriggers: String? get() = null

  /** The words to suggest and how names look, absent in packages built before suggestions shipped. */
  val completions: String? get() = null
}
