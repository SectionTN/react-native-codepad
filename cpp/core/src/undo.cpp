#include "undo.hpp"

namespace codepad {
namespace {

constexpr size_t kMaxGroups = 1000;
constexpr int64_t kCoalesceMillis = 1000;

UndoManager::Kind kind_of(const Change &c, bool typing) {
  if (!typing) return UndoManager::Kind::kOther;
  if (c.removed.empty() && c.inserted.size() == 1 && c.inserted != u"\n") return UndoManager::Kind::kInsert;
  if (c.inserted.empty() && c.removed.size() == 1 && c.removed != u"\n") return UndoManager::Kind::kBackspace;
  return UndoManager::Kind::kOther;
}

// Makes change part of an earlier one whose text it goes on with, so a word typed with its copies is one change per
// place. The ones in between move as if it had been made back then. False when one of them is in the way.
bool fold(std::vector<Change> &changes, Change change) {
  std::vector<size_t> behind;
  auto by = static_cast<uint32_t>(change.delta());
  for (size_t i = changes.size(); i-- > 0;) {
    Change &earlier = changes[i];
    bool inside = change.start >= earlier.start && change.end() <= earlier.new_end();
    bool deletes_on = change.inserted.empty() && earlier.inserted.empty() && change.end() == earlier.start;
    if (inside) {
      earlier.inserted.replace(change.start - earlier.start, change.removed.size(), change.inserted);
    } else if (deletes_on) {
      earlier.start = change.start;
      earlier.removed = change.removed + earlier.removed;
    } else if (change.start >= earlier.new_end()) {
      change.start -= static_cast<uint32_t>(earlier.delta());
      continue;
    } else if (change.end() <= earlier.start) {
      behind.push_back(i);
      continue;
    } else {
      return false;
    }
    earlier.revision = change.revision;
    for (size_t j : behind) changes[j].start += by;
    return true;
  }
  return false;
}

}  // namespace

void UndoManager::begin_group(Selection selection, std::shared_ptr<const SnippetState> snippets) {
  if (depth_ == 0) {
    open_ = std::make_unique<Group>();
    open_->before = selection;
    open_->after = selection;
    open_->snippets = std::move(snippets);
  }
  depth_++;
}

void UndoManager::end_group(Selection selection) {
  // An end without a begin is ignored, so the nesting count never goes negative.
  if (depth_ == 0) return;
  depth_--;
  if (depth_ > 0 || !open_) return;
  std::unique_ptr<Group> group = std::move(open_);
  if (group->changes.empty()) return;
  group->after = selection;
  group->time = clock_();
  push(std::move(group));
}

void UndoManager::record(const Change &change, Selection before, Selection after, bool typing,
                         const std::shared_ptr<const SnippetState> *snippets) {
  redo_.clear();
  int64_t now = clock_();
  if (open_) {
    open_->changes.push_back(change);
    open_->after = after;
    open_->time = now;
    return;
  }
  Kind kind = kind_of(change, typing);
  if (!undo_.empty()) {
    Group &last = *undo_.back();
    if (typing && last.typing && !selection_dirty && can_merge(last, change, kind, before, now)) {
      Change &prev = last.changes.back();
      if (last.copied) {
        if (!fold(last.changes, change)) last.changes.push_back(change);
      } else if (kind == Kind::kInsert) {
        prev.inserted += change.inserted;
        prev.revision = change.revision;
      } else {
        prev.start = change.start;
        prev.removed = change.removed + prev.removed;
        prev.revision = change.revision;
      }
      last.after = after;
      last.time = now;
      selection_dirty = false;
      return;
    }
  }
  auto group = std::make_unique<Group>();
  group->before = before;
  group->after = after;
  group->changes.push_back(change);
  group->time = now;
  group->kind = kind;
  group->typing = typing;
  if (snippets != nullptr) group->snippets = *snippets;
  push(std::move(group));
  selection_dirty = false;
}

void UndoManager::join_last(const Change &change, Selection after) {
  redo_.clear();
  Group *group = open_ ? open_.get() : undo_.empty() ? nullptr : undo_.back().get();
  if (!group) return;
  group->changes.push_back(change);
  group->after = after;
  group->typing = false;
}

void UndoManager::join_copy(const Change &change, Selection after) {
  Group *group = open_ ? open_.get() : undo_.empty() ? nullptr : undo_.back().get();
  if (!group) return;
  redo_.clear();
  if (!fold(group->changes, change)) group->changes.push_back(change);
  group->after = after;
  group->copied = true;
}

void UndoManager::amend_selection_after(Selection selection) {
  if (open_) {
    open_->after = selection;
  } else if (!undo_.empty()) {
    undo_.back()->after = selection;
  }
}

UndoManager::Group *UndoManager::pop_undo() {
  if (undo_.empty()) return nullptr;
  redo_.push_back(std::move(undo_.back()));
  undo_.pop_back();
  return redo_.back().get();
}

UndoManager::Group *UndoManager::pop_redo() {
  if (redo_.empty()) return nullptr;
  undo_.push_back(std::move(redo_.back()));
  redo_.pop_back();
  return undo_.back().get();
}

void UndoManager::clear() {
  undo_.clear();
  redo_.clear();
  open_.reset();
  depth_ = 0;
}

void UndoManager::push(std::unique_ptr<Group> group) {
  undo_.push_back(std::move(group));
  while (undo_.size() > kMaxGroups) undo_.pop_front();
}

bool UndoManager::can_merge(const Group &last, const Change &c, Kind kind, Selection before, int64_t now) const {
  if (kind == Kind::kOther || last.kind != kind) return false;
  if (now - last.time >= kCoalesceMillis) return false;
  if (before != last.after) return false;
  if (last.copied) return static_cast<int32_t>(kind == Kind::kInsert ? c.start : c.end()) == last.after.head;
  const Change &prev = last.changes.back();
  return kind == Kind::kInsert ? c.start == prev.new_end() : c.end() == prev.start;
}

}  // namespace codepad
