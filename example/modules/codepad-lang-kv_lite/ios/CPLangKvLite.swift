import Foundation
import Codepad

@objc(CPLangKvLite)
public final class CPLangKvLite: NSObject, CPLanguageProvider {
  public let id: String = "kv_lite"
  public var languagePointer: UnsafeRawPointer { UnsafeRawPointer(tree_sitter_kv_lite()) }
  public let highlights: String = #"""
(key) @property

"=" @operator

(string) @string

(number) @number

(boolean) @boolean

(comment) @comment

["begin" "end"] @keyword

"""#
  public let injections: String = #"""

"""#
  public let indents: String = #"""
(group) @indent.begin

(group
  "end" @indent.branch @indent.end)

"""#
  public let indentTriggers: String = #"""
end
begin	o	end
"""#
  public let completions: String = #"""
begin
end
false
true
names	key
signs	-
"""#
}
