#pragma once

#include <tree_sitter/api.h>

#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

#include "completion_match.hpp"
#include "completion_words.hpp"
#include "decorations.hpp"
#include "document.hpp"
#include "text.hpp"

namespace codepad {

// The names of a document and where each stands. Only the worker writes, under the lock, so its own reads need none.
// The main thread reads under it.
class Names {
 public:
  struct Use {
    int32_t at;
    std::u16string label;
  };
  struct Found {
    std::u16string_view label;
    uint64_t letters;
    completion::Rank rank;
    // How far its nearest use is from the word, INT32_MAX when it is far.
    int32_t near;
  };
  struct Matches {
    // The nearest first, and of each rank no more than anyone reads.
    std::vector<Found> names;
    // What the labels point into.
    std::shared_ptr<const void> labels;
    // Every name that matches is there. Not so when some were left out, and while a long text is still read.
    bool whole = true;
  };

  // Forgets every name. The next ones are of this attach and revision.
  void reset(uint64_t epoch, int32_t revision);
  // Every edit, as soon as the worker hears of it. A name it cuts is gone, one it only touches stays until the walk.
  void edited(int32_t start, int32_t old_end, int32_t new_end, int32_t revision);
  // What a walk found in [from, to], in place of every name that touched it.
  void put(int32_t from, int32_t to, std::vector<Use> found);
  // The end of a turn of the walk. whole: nothing is left to read.
  void walked(bool whole);

  // Takes ranges back to the text of a revision, false when the way there is not known.
  using Back = std::function<bool(int32_t revision, std::vector<OffsetRange> &ranges)>;
  // The names that typed matches, without what touches the word, the first of ranges, or stands in one of the others.
  // behind_sign: only those that begin with #, else none of them. Nothing for another attach than this.
  Matches matching(std::u16string_view typed, bool behind_sign, uint64_t epoch, std::vector<OffsetRange> ranges,
                   const Back &back) const;
  // The text uses this very name, # included.
  bool has(std::u16string_view label) const;
  // Every label with a tab and its count, a line each, by first use.
  std::string list() const;

 private:
  struct Name {
    std::u16string_view label;
    int32_t count = 0;
  };
  // What most names are ruled out by, apart from them so that a search reads little memory.
  struct Outline {
    uint64_t letters;
    uint64_t starts;
    // The first four units in one case.
    uint64_t head;
  };
  // A word as typed, tested against names without reading most of them.
  struct Typed;
  struct Place {
    int32_t at;
    int32_t name;
  };
  struct Table {
    // Never moved, so a list on screen can point into it.
    std::shared_ptr<std::deque<std::u16string>> labels = std::make_shared<std::deque<std::u16string>>();
    std::vector<Name> names;
    std::vector<Outline> outlines;
    std::unordered_map<std::u16string_view, int32_t> ids;
    // Sorted by offset.
    std::vector<Place> places;
    // Names with no use left.
    int32_t unused = 0;

    int32_t use(std::u16string_view label);
    void drop(int32_t name);
    int32_t end(const Place &place) const {
      return place.at + static_cast<int32_t>(names[static_cast<size_t>(place.name)].label.size());
    }
    // The first place that can reach offset.
    size_t first_near(int32_t offset) const;
  };

  static Outline outline_of(std::u16string_view label);
  // Leaves out the names with no use, once they are most of them.
  void compact();

  mutable std::mutex mutex_;
  Table table_;
  uint64_t epoch_ = 0;
  int32_t revision_ = 0;
  bool whole_ = false;
};

// Appends the names among the leaves of tree that touch [from, to]. The tree's positions lag the text by shift.
void read_names(const TSTree *tree, const Words &words, const Text &text, int32_t shift, int32_t from, int32_t to,
                std::vector<Names::Use> &out);

// What Names::matching gives, for a text with no language: the words of the lines around the word at the caret.
Names::Matches words_near(const Document &doc, std::vector<OffsetRange> ranges, std::u16string_view typed);

// True when label can be a name: 2 to 100 units, each part of a word, and no digit first. A private one has a # before.
bool is_name(std::u16string_view label, const Words &words);

}  // namespace codepad
