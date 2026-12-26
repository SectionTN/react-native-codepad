import Foundation

/// A generated language package registers one of these; the registry looks it up by class name.
@objc public protocol CPLanguageProvider: NSObjectProtocol {
  var id: String { get }
  var languagePointer: UnsafeRawPointer { get }
  var highlights: String { get }
  var injections: String { get }
  /// The indents query, absent in packages built before indentation shipped.
  @objc optional var indents: String { get }
  /// The tokens that can close or continue a block, one per line.
  @objc optional var indentTriggers: String { get }
  /// The words to suggest and how names look, absent in packages built before suggestions shipped.
  @objc optional var completions: String { get }
}
