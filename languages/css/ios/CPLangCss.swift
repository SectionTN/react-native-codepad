import Foundation
import Codepad

@objc(CPLangCss)
public final class CPLangCss: NSObject, CPLanguageProvider {
  public let id: String = "css"
  public var languagePointer: UnsafeRawPointer { UnsafeRawPointer(tree_sitter_css()) }
  public let highlights: String = #"""
[
  "@media"
  "@charset"
  "@namespace"
  "@supports"
  "@keyframes"
  (at_keyword)
] @keyword.directive

"@import" @keyword.import

[
  (to)
  (from)
] @keyword

(comment) @comment @spell

(tag_name) @tag

(class_name) @type

(id_name) @constant

[
  (property_name)
  (feature_name)
] @property

(function_name) @function

[
  "~"
  ">"
  "+"
  "-"
  "*"
  "/"
  "="
  "^="
  "|="
  "~="
  "$="
  "*="
] @operator

[
  "and"
  "or"
  "not"
  "only"
] @keyword.operator

(important) @keyword.modifier

[
  (nesting_selector)
  (universal_selector)
] @character.special

(attribute_selector
  (plain_value) @string)

(pseudo_element_selector
  "::"
  (tag_name) @attribute)

(pseudo_class_selector
  (class_name) @attribute)

(attribute_name) @tag.attribute

(namespace_name) @module

(keyframes_name) @variable

((property_name) @variable
  (#match? @variable "^[-][-]"))

((plain_value) @variable
  (#match? @variable "^[-][-]"))

[
  (string_value)
  (color_value)
  (unit)
] @string

(integer_value) @number

(float_value) @number.float

[
  "#"
  ","
  "."
  ":"
  "::"
  ";"
] @punctuation.delimiter

[
  "{"
  ")"
  "("
  "}"
  "["
  "]"
] @punctuation.bracket

"""#
  public let injections: String = #"""
((comment) @injection.content
  (#set! injection.language "comment"))

"""#
  public let indents: String = #"""
[
  (block)
  (declaration)
] @indent.begin

(block
  "}" @indent.branch)

"}" @indent.dedent

(comment) @indent.ignore

"""#
  public let indentTriggers: String = #"""
}
(	o	)
[	o	]
{	o	}
"""#
  public let completions: String = #"""
!important
@charset
@container
@font-face
@import
@keyframes
@layer
@media
@namespace
@scope
@supports
and
even
from
has
host
host-context
is
not
nth-child
nth-last-child
odd
of
only
or
selector
to
where
names	attribute_name	class_name	feature_name	function_name	id_name	identifier	keyframes_name	namespace_name	plain_value	property_name	tag_name
signs	-
after	.
after	#
"""#
}
