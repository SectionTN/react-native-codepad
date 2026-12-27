#pragma once

#include <tree_sitter/api.h>

#include <atomic>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "completion_words.hpp"
#include "indent_triggers.hpp"
#include "regex.hpp"
#include "text.hpp"

namespace codepad {

// The text node predicates read: a carried tree's own positions lag the text by shift units.
struct TextView {
  const Text *text = nullptr;
  int32_t shift = 0;
  // A node inside one chunk is read in place. One spanning chunks is copied into scratch.
  std::u16string_view node(TSNode n, std::u16string &scratch) const;
};

struct Predicate {
  enum class Kind { Eq, Match, AnyOf, Contains, HasParent, HasAncestor, KindEq, Other };
  Kind kind = Kind::Other;
  bool negate = false;
  bool any = false;
  int32_t capture = -1;
  int32_t other = -1;
  std::vector<std::u16string> strings;
  std::vector<std::string> types;
  std::unique_ptr<Regex> regex;
};

// An offset! directive: row and column deltas for the start and end of one capture.
// Neovim's rank for a highlight pattern without #set! priority: a higher rank paints over a lower one.
constexpr int32_t DEFAULT_PRIORITY = 100;

struct OffsetDirective {
  uint32_t capture;
  int32_t start_row, start_column, end_row, end_column;
};

class CompiledQuery {
 public:
  // nullptr with a message starting with label when the query or one of its regexes does not compile.
  static std::unique_ptr<CompiledQuery> compile(const TSLanguage *language, std::string_view source,
                                                const std::string &label, std::string &error);
  ~CompiledQuery();
  CompiledQuery(const CompiledQuery &) = delete;
  CompiledQuery &operator=(const CompiledQuery &) = delete;

  TSQuery *query() const { return query_; }
  const std::string &capture_name(uint32_t capture) const { return capture_names_[capture]; }
  int32_t style_id(uint32_t capture) const { return style_ids_[capture]; }
  int32_t capture_index(std::string_view name) const;
  bool has_predicates(uint32_t pattern) const { return !predicates_[pattern].empty(); }
  bool matches(const TSQueryMatch &match, const TextView &text) const;
  const std::unordered_map<std::string, std::string> &settings(uint32_t pattern) const { return settings_[pattern]; }
  const std::optional<OffsetDirective> &offset(uint32_t pattern) const { return offsets_[pattern]; }
  int32_t priority(uint32_t pattern) const { return priorities_[pattern]; }

 private:
  CompiledQuery() = default;
  bool holds(const Predicate &p, const TSQueryMatch &match, const TextView &text) const;

  TSQuery *query_ = nullptr;
  std::vector<std::string> capture_names_;
  std::vector<int32_t> style_ids_;
  std::vector<std::vector<Predicate>> predicates_;
  std::vector<std::unordered_map<std::string, std::string>> settings_;
  std::vector<std::optional<OffsetDirective>> offsets_;
  std::vector<int32_t> priorities_;
};

// A query compiled on request: Swift's indents query takes as long as its highlights, and a load runs on the main
// thread. Any thread may call it.
class LazyQuery {
 public:
  // Before the language is shared.
  void set(std::string_view source, std::string label);
  bool present() const { return !source_.empty(); }
  // nullptr until compile ran, and for a query that does not compile.
  const CompiledQuery *get() const { return ready_.load(std::memory_order_acquire); }
  // Compiles on the first call only, which returns the error message of a broken query. Every other call returns "".
  std::string compile(const TSLanguage *language);

 private:
  std::string source_;
  std::string label_;
  std::once_flag once_;
  std::unique_ptr<CompiledQuery> query_;
  std::atomic<const CompiledQuery *> ready_{nullptr};
};

}  // namespace codepad

struct cp_language {
  std::string id;
  const TSLanguage *ts = nullptr;
  std::unique_ptr<codepad::CompiledQuery> highlights;
  std::unique_ptr<codepad::CompiledQuery> injections;
  mutable codepad::LazyQuery indents;
  codepad::triggers::Set indent_tokens;
  mutable codepad::LazyWords completions;
};

namespace codepad {

// The languages of the notes inside a comment, which never hold code.
bool comment_language(const cp_language &language);

}  // namespace codepad
