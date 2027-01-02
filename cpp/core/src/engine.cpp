#include <algorithm>
#include <atomic>
#include <climits>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <string>
#include <tuple>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

#include "codepad.h"
#include "engine.hpp"
#include "language.hpp"
#include "names.hpp"
#include "nearby.hpp"
#include "snapshot.hpp"
#include "spans.hpp"
#include "text.hpp"
#include "tree.hpp"
#include "unfinished.hpp"

namespace codepad {
namespace {

void shift(int32_t *pairs, size_t size, int32_t start, int32_t old_end, int32_t new_end);

// A kept injected tree: hulls are unit pairs over its match's captures, extent the content span after offsets.
struct Kept {
  const cp_language *language;
  Tree tree;
  bool combined;
  std::vector<int32_t> hulls;
  int32_t extent[2];
  // The start point, shifted like the extent. The tree's own positions stay where its last applied edit left them.
  int32_t row, col, base, base_row, base_col;
  // Pass-local marks: a region met one of the hulls, the tree was replaced by a reparse.
  bool hit = false;
  bool consumed = false;

  Kept(const cp_language *language, Tree tree, bool combined, std::vector<int32_t> hulls, int32_t start, int32_t end,
       int32_t row, int32_t col)
      : language(language),
        tree(std::move(tree)),
        combined(combined),
        hulls(std::move(hulls)),
        extent{start, end},
        row(row),
        col(col),
        base(start),
        base_row(row),
        base_col(col) {}

  int32_t start() const { return extent[0]; }
  int32_t end() const { return extent[1]; }
  // Units to add to the tree's positions to reach the text.
  int32_t shift() const { return start() - base; }

  // Applies the edits deferred before the tree as one synthetic edit, so its positions match the text again.
  void catch_up() {
    if (start() == base && row == base_row && col == base_col) return;
    cp_point before{base_row, base_col};
    cp_point now{row, col};
    TSInputEdit edit = start() >= base ? input_edit(base, base, start(), before, before, now)
                                       : input_edit(start(), base, start(), now, before, now);
    ts_tree_edit(tree.get(), &edit);
    base = start();
    base_row = row;
    base_col = col;
  }

  // One edit of the text: a tree it reaches takes it, one before it only moves its start.
  void apply(const TSInputEdit &e, int32_t start, int32_t old_end, int32_t new_end, cp_point s, cp_point oe,
             cp_point ne) {
    int32_t ks = this->start();
    bool before = old_end <= ks;
    bool after = start > end();
    // Only an edit reaching the tree is applied to it: one before it accumulates as a shift, one after is a no-op.
    bool reaches = combined || !(before || after);
    if (reaches) {
      catch_up();
      ts_tree_edit(tree.get(), &e);
    }
    codepad::shift(hulls.data(), hulls.size(), start, old_end, new_end);
    codepad::shift(extent, 2, start, old_end, new_end);
    if (before) {
      // Tree-sitter's point arithmetic: a start at or past the old end moves with the new end.
      if (row > oe.line) {
        row += ne.line - oe.line;
      } else {
        row = ne.line;
        col = ne.column + (col - oe.column);
      }
    } else if (start < ks) {
      row = s.line;
      col = s.column;
    }
    if (reaches) {
      base = this->start();
      base_row = row;
      base_col = col;
    }
  }
};

struct Match {
  const cp_language *target;
  bool combined;
  int32_t hull_start;
  int32_t hull_end;
  Range6 ranges6;
  int32_t start;
  int32_t end;
};

struct Counts {
  int32_t fresh = 0;
  int32_t reused = 0;
  int32_t carried = 0;
};

// Pairs after the edit move with it, pairs before it stay, pairs meeting it grow over its new span.
void shift(int32_t *pairs, size_t size, int32_t start, int32_t old_end, int32_t new_end) {
  int32_t delta = new_end - old_end;
  for (size_t i = 0; i + 1 < size; i += 2) {
    int32_t s = pairs[i];
    int32_t e = pairs[i + 1];
    if (s >= old_end) {
      pairs[i] = s + delta;
      pairs[i + 1] = e + delta;
    } else if (e > start) {
      pairs[i] = std::min(s, start);
      pairs[i + 1] = std::max(e + delta, new_end);
    }
  }
}

// Region [a, b) meets hull [c, d) when they intersect or touch, so an edit at a hull end counts.
bool meets(int32_t a, int32_t b, int32_t c, int32_t d) { return a <= d && b >= c; }

bool met_by(const std::vector<int32_t> &hulls, const std::vector<int32_t> &regions) {
  for (size_t i = 0; i + 1 < hulls.size(); i += 2) {
    for (size_t j = 0; j + 1 < regions.size(); j += 2) {
      if (meets(regions[j], regions[j + 1], hulls[i], hulls[i + 1])) return true;
    }
  }
  return false;
}

// The unit pairs of six-int included ranges, empty for a single range.
std::vector<int32_t> clip_of(const std::vector<int32_t> &ranges6) {
  if (ranges6.size() <= 6) return {};
  std::vector<int32_t> out(ranges6.size() / 3);
  for (size_t i = 0; i < out.size(); i++) out[i] = ranges6[(i / 2) * 6 + i % 2];
  return out;
}

// The latest delivered snapshot's trees, kept for a catch-up parse on the main thread.
struct MainTrees {
  int32_t revision = 0;
  uint64_t epoch = 0;
  const cp_language *language = nullptr;
  Tree tree;
  std::shared_ptr<const std::vector<InjectedTree>> injected;
  // The host language and every injected one, each once.
  std::vector<const cp_language *> languages;
};

// An edit made since the latest snapshot, with the revision it produced.
struct LoggedEdit {
  TSInputEdit edit;
  int32_t start, old_end, new_end;
  cp_point s, oe, ne;
  int32_t revision;
};

// Edits kept for the catch-up. Past this many nothing catches up until the next snapshot lands.
constexpr size_t kIndentLogCap = 256;

// How far above a line its catch-up looks, however many of the lines there are blank.
constexpr int32_t kLinesUp = 1000;

// The units one turn of the worker reads names in, so an edit never waits long.
constexpr int32_t kWalkUnits = 16384;
// What finding a place in the tree costs, in units, so many short ranges end a turn too.
constexpr int32_t kWalkStart = 64;

// The lines a catch-up reads: the two non-blank lines above offset's line through the line below it, and every line
// edited since the snapshot inside [start, end], whose old siblings may be wrong.
LineRun lines_to_read(const Document &doc, int32_t offset, const std::vector<LoggedEdit> &edits, int32_t start,
                      int32_t end) {
  int32_t line = doc.line_at(static_cast<uint32_t>(offset));
  int32_t first = line;
  for (int32_t found = 0; found < 2 && first > std::max(line - kLinesUp, 0);) {
    first--;
    std::u16string text = doc.text(doc.line_start(first), doc.line_end(first));
    if (std::any_of(text.begin(), text.end(), [](char16_t c) { return c != u' ' && c != u'\t'; })) found++;
  }
  int32_t last = std::min(line + 1, doc.line_count() - 1);
  std::vector<int32_t> pairs;
  for (const LoggedEdit &l : edits) {
    shift(pairs.data(), pairs.size(), l.start, l.old_end, l.new_end);
    pairs.insert(pairs.end(), {l.start, l.new_end});
  }
  for (size_t i = 0; i + 1 < pairs.size(); i += 2) {
    if (pairs[i + 1] < start || pairs[i] > end) continue;
    first = std::min(first, doc.line_at(static_cast<uint32_t>(pairs[i])));
    last = std::max(last, doc.line_at(static_cast<uint32_t>(pairs[i + 1])));
  }
  return {first, last};
}

// Six-int ranges after text went in at from, which the range holding it takes.
void shift_ranges(std::vector<int32_t> &ranges, int32_t from, int32_t to, cp_point start, cp_point end) {
  auto moved = [&](int32_t &offset, int32_t &row, int32_t &column) {
    if (offset < from) return;
    offset += to - from;
    if (row == start.line) column += end.column - start.column;
    row += end.line - start.line;
  };
  for (size_t i = 0; i + 5 < ranges.size(); i += 6) {
    if (ranges[i] > from) moved(ranges[i], ranges[i + 2], ranges[i + 3]);
    moved(ranges[i + 1], ranges[i + 4], ranges[i + 5]);
  }
}

}  // namespace

// One engine per editor. Its state belongs to the host's serial worker, except the atomics.
struct Engine : std::enable_shared_from_this<Engine> {
  cp_host host{};
  int64_t budget = 0;
  void (*on_snapshot)(void *, cp_snapshot *) = nullptr;
  std::atomic<int> pending{0};
  std::atomic<int> cancel{0};
  // Set by the first call after a snapshot, cleared when the next one posts: the difference is the parse latency.
  std::atomic<int64_t> pending_since{0};
  // Bumped by every attach on the main thread. A snapshot of an older attach never reaches the host.
  std::atomic<uint64_t> epoch{0};
  // Set for good once the editor suggests words.
  std::atomic<bool> suggests{false};
  // Set for good once it suggests the names of the text.
  std::atomic<bool> suggests_names{false};
  Names names;
  // Snapshots made and not freed yet.
  std::atomic<int32_t> live_snapshots{0};
  // Main thread: set by close, after which attaches and edits are ignored since the host may be gone.
  bool shut = false;
  // The indent catch-up. A mutex, since test hosts post from another thread than the one that edits.
  std::mutex main_mutex;
  std::shared_ptr<const MainTrees> main_trees;
  std::vector<LoggedEdit> main_log;
  const cp_language *main_language = nullptr;
  // Used only by indent_tree, on the main thread.
  Parser main_parser;

  // Worker only from here on.
  bool closed = false;
  // The latest text and the attach it belongs to. A view never changes, so snapshots share it with no copy.
  SharedText text = Text::make(u"");
  uint64_t text_epoch = 0;
  Parser parser{ts_parser_new()};
  const cp_language *language = nullptr;
  Tree tree;
  // Injected trees of the last pass, edited along with the text so unchanged ranges reparse for free.
  std::vector<std::unique_ptr<Kept>> kept;
  // The host tree of the last completed pass, edited like the live one. Its diff against the new tree bounds the pass.
  Tree reconciled;
  int32_t reconciled_revision = -1;
  // New spans of the edits since the last completed pass, shifted like hulls: the diff misses a retyped leaf.
  std::vector<int32_t> dirty;
  // The view a split parse keeps reading until it finishes, and the edits made since, replayed onto its tree.
  SharedText frozen;
  std::vector<TSInputEdit> replay;
  int32_t revision = 0;
  std::unordered_map<std::string, const cp_language *> resolved;
  // The languages whose indents query was asked to compile.
  std::unordered_set<const cp_language *> warmed;
  // The languages whose words were asked for.
  std::unordered_set<const cp_language *> worded;
  // The names of the text are read, which starts after suggests_names is set.
  bool reads_names = false;
  // Where names are still to be read, shifted like dirty.
  std::vector<int32_t> unread;
  // A turn of the walk is queued.
  bool walking = false;

  struct Work {
    std::shared_ptr<Engine> engine;
    std::function<void()> fn;
  };
  struct Post {
    std::shared_ptr<Engine> engine;
    cp_snapshot *snapshot;
    std::shared_ptr<const MainTrees> trees;
  };

  struct Warning {
    std::shared_ptr<Engine> engine;
    std::string text;
  };

  static void run_warning(void *arg) {
    std::unique_ptr<Warning> warning(static_cast<Warning *>(arg));
    const Engine &engine = *warning->engine;
    if (!engine.shut) engine.host.warn(engine.host.ctx, warning->text.c_str());
  }

  static void run_work(void *arg) {
    std::unique_ptr<Work> work(static_cast<Work *>(arg));
    work->fn();
  }

  static void run_post(void *arg) {
    std::unique_ptr<Post> post(static_cast<Post *>(arg));
    Engine &engine = *post->engine;
    // Parsed before the latest attach, whose revision can equal the new document's, or landing after close, when the
    // host that would free it is gone. The host never sees either.
    if (post->snapshot && (engine.shut || post->snapshot->epoch != engine.epoch.load())) {
      engine.release(post->snapshot);
      return;
    }
    if (post->trees) engine.install(std::move(post->trees));
    engine.on_snapshot(engine.host.ctx, post->snapshot);
  }

  void schedule(std::function<void()> fn) {
    host.schedule(host.ctx, run_work, new Work{shared_from_this(), std::move(fn)});
  }

  void post(cp_snapshot *snapshot, std::shared_ptr<const MainTrees> trees = nullptr) {
    host.post_main(host.ctx, run_post, new Post{shared_from_this(), snapshot, std::move(trees)});
  }

  int64_t now() const { return host.now_micros(host.ctx); }

  void mark_pending() {
    int64_t zero = 0;
    pending_since.compare_exchange_strong(zero, now());
    pending.fetch_add(1);
    cancel.store(1);
  }

  void submit(std::function<void()> block) {
    mark_pending();
    schedule([this, block = std::move(block)] {
      if (closed) return;
      if (pending.fetch_sub(1) == 1) cancel.store(0);
      block();
    });
  }

  const cp_language *resolve(const std::string &name) {
    auto it = resolved.find(name);
    if (it != resolved.end()) return it->second;
    const cp_language *found = host.resolve ? host.resolve(host.ctx, name.c_str()) : nullptr;
    resolved.emplace(name, found);
    return found;
  }

  void set_language(const cp_language *next) {
    {
      std::lock_guard lock(main_mutex);
      main_trees.reset();
      main_log.clear();
      main_language = next;
    }
    submit([this, next] {
      language = next;
      tree.reset();
      drop_kept();
      drop_names();
      drop_frozen();
      resolved.clear();
      ts_parser_reset(parser.get());
      if (language) ts_parser_set_language(parser.get(), language->ts);
      reparse();
    });
  }

  // Forgets the names that resolved to nothing, then runs the injection pass over the whole text.
  void refresh_injections() {
    submit([this] {
      bool forgot = false;
      for (auto it = resolved.begin(); it != resolved.end();) {
        if (it->second) {
          ++it;
          continue;
        }
        it = resolved.erase(it);
        forgot = true;
      }
      if (!text) return;
      if (forgot) {
        dirty.push_back(0);
        dirty.push_back(static_cast<int32_t>(text->length()));
      }
      // A refresh queued behind another one finds no names left, so it runs the pass the first one deferred.
      if (!dirty.empty()) return reparse();
      // The walk stops while a call is pending, and no pass follows this one.
      walk_soon();
    });
  }

  // Main thread. Returns the new epoch, 0 once closed.
  uint64_t attach(SharedText next, int32_t rev) {
    if (shut) return 0;
    {
      std::lock_guard lock(main_mutex);
      main_trees.reset();
      main_log.clear();
    }
    uint64_t e = epoch.fetch_add(1) + 1;
    submit([this, next = std::move(next), rev, e]() mutable {
      text = std::move(next);
      text_epoch = e;
      revision = rev;
      tree.reset();
      drop_kept();
      drop_names();
      drop_frozen();
      ts_parser_reset(parser.get());
      reparse();
    });
    return e;
  }

  // Main thread, right after the edit. after is the text it produced.
  void edit(uint64_t e, int32_t start, int32_t removed, int32_t inserted, int32_t rev, cp_point s, cp_point oe,
            cp_point ne, SharedText after) {
    if (shut || e != epoch.load()) return;
    {
      std::lock_guard lock(main_mutex);
      int32_t oend = start + removed;
      int32_t nend = start + inserted;
      main_log.push_back({input_edit(start, oend, nend, s, oe, ne), start, oend, nend, s, oe, ne, rev});
      if (main_log.size() > kIndentLogCap) {
        main_log.clear();
        main_trees.reset();
      }
    }
    mark_pending();
    schedule([this, start, removed, inserted, rev, s, oe, ne, after = std::move(after)]() mutable {
      if (closed) return;
      text = std::move(after);
      revision = rev;
      int32_t old_end = start + removed;
      int32_t new_end = start + inserted;
      TSInputEdit e = input_edit(start, old_end, new_end, s, oe, ne);
      if (frozen) {
        replay.push_back(e);
      } else if (tree) {
        ts_tree_edit(tree.get(), &e);
      }
      if (reconciled) ts_tree_edit(reconciled.get(), &e);
      for (auto &kp : kept) kp->apply(e, start, old_end, new_end, s, oe, ne);
      shift(dirty.data(), dirty.size(), start, old_end, new_end);
      dirty.push_back(start);
      dirty.push_back(new_end);
      dirty = coalesce(dirty);
      if (reads_names) {
        shift(unread.data(), unread.size(), start, old_end, new_end);
        names.edited(start, old_end, new_end, rev);
      }
      if (pending.fetch_sub(1) == 1) {
        cancel.store(0);
        reparse();
      }
    });
  }

  void release(cp_snapshot *snapshot) {
    schedule([this, snapshot] {
      delete snapshot;
      live_snapshots.fetch_sub(1);
    });
  }

  void close() {
    shut = true;
    schedule([this] {
      closed = true;
      tree.reset();
      drop_kept();
      drop_names();
      drop_frozen();
      parser.reset();
      // The last call the host gets: every snapshot posted before it has been delivered.
      post(nullptr);
    });
  }

  // Queues the next slice of a parse. Work queued after close sees closed and ends.
  void resume() {
    schedule([this] {
      if (!closed) reparse();
    });
  }

  void drop_kept() {
    kept.clear();
    reconciled.reset();
    dirty.clear();
  }

  void drop_names() {
    unread.clear();
    if (reads_names) names.reset(text_epoch, revision);
  }

  void drop_frozen() {
    frozen.reset();
    replay.clear();
  }

  // Brings a tree parsed from the frozen view to the latest one: the replayed edits, then one parse never cut short.
  Tree catch_up(Tree parsed) {
    if (!frozen) return parsed;
    frozen.reset();
    for (const TSInputEdit &e : replay) ts_tree_edit(parsed.get(), &e);
    replay.clear();
    // Edits cutting into this parse too could keep every snapshot from landing.
    return Tree(parse(parser.get(), parsed.get(), *text, nullptr, 0, host));
  }

  // The whole text before the first completed pass, else tree-sitter's diff plus the edits' own spans.
  std::vector<int32_t> regions_for(const TSTree *live, int32_t length) const {
    if (!reconciled) return {0, length};
    std::vector<int32_t> out = changed_ranges(reconciled.get(), live);
    out.insert(out.end(), dirty.begin(), dirty.end());
    for (int32_t &v : out) v = std::clamp(v, 0, length);
    return coalesce(out);
  }

  // Appends the capture hull of every highlight match the regions meet.
  static void collect_hulls(const TSQuery *query, const TSTree *of, const std::vector<int32_t> &regions,
                            int32_t length, std::vector<int32_t> &out) {
    Cursor cursor(ts_query_cursor_new());
    TSNode root = ts_tree_root_node(of);
    for (size_t i = 0; i + 1 < regions.size(); i += 2) {
      match_hulls(cursor.get(), query, root, std::max(0, regions[i] - 1), std::min(length, regions[i + 1] + 1), out);
    }
  }

  // One cursor run over [from, to). Matches are deduped across runs by pattern and content extent.
  void collect_matches(const cp_language *lang, TSQueryCursor *cursor, TSNode root, int32_t from, int32_t to,
                       std::set<std::tuple<uint32_t, int32_t, int32_t>> &seen, std::vector<Match> &out) {
    const CompiledQuery *compiled = lang->injections.get();
    if (!compiled) return;
    int32_t content = compiled->capture_index("injection.content");
    if (content < 0) return;
    int32_t language_index = compiled->capture_index("injection.language");
    TextView view{text.get(), 0};
    std::u16string scratch;
    ts_query_cursor_exec(cursor, compiled->query(), root);
    ts_query_cursor_set_byte_range(cursor, bytes(from), bytes(to));
    TSQueryMatch match;
    // Whole matches: a capture walk can hand over a match before its later captures, such as a heredoc's language.
    while (ts_query_cursor_next_match(cursor, &match)) {
      uint32_t pattern = match.pattern_index;
      if (!compiled->matches(match, view)) continue;
      const auto &settings = compiled->settings(pattern);
      std::string name;
      auto set = settings.find("injection.language");
      if (set != settings.end()) {
        name = set->second;
      } else {
        bool found = false;
        for (uint16_t i = 0; i < match.capture_count && !found; i++) {
          if (static_cast<int32_t>(match.captures[i].index) != language_index) continue;
          name = utf16_to_utf8(view.node(match.captures[i].node, scratch));
          found = true;
        }
        if (!found) continue;
      }
      const cp_language *target = resolve(name);
      if (!target) continue;
      bool combined = settings.count("injection.combined") > 0;
      const auto &offset = compiled->offset(pattern);
      // The hull spans every captured node, so an edit to a language marker touches the tree.
      int32_t hull_start = INT32_MAX;
      int32_t hull_end = 0;
      for (uint16_t i = 0; i < match.capture_count; i++) {
        hull_start = std::min(hull_start, units(ts_node_start_byte(match.captures[i].node)));
        hull_end = std::max(hull_end, units(ts_node_end_byte(match.captures[i].node)));
      }
      for (uint16_t i = 0; i < match.capture_count; i++) {
        if (static_cast<int32_t>(match.captures[i].index) != content) continue;
        TSNode n = match.captures[i].node;
        TSPoint sp = ts_node_start_point(n);
        TSPoint ep = ts_node_end_point(n);
        int32_t start = units(ts_node_start_byte(n));
        int32_t end = units(ts_node_end_byte(n));
        int32_t start_column = units(sp.column);
        int32_t end_column = units(ep.column);
        // Column shifts trim delimiters on their own row, which is all nvim uses. Row shifts are ignored.
        if (offset && static_cast<int32_t>(offset->capture) == content && offset->start_row == 0 &&
            offset->end_row == 0) {
          start += offset->start_column;
          end += offset->end_column;
          start_column += offset->start_column;
          end_column += offset->end_column;
        }
        if (start >= end) continue;
        if (!seen.insert({pattern, start, end}).second) continue;
        out.push_back(Match{target, combined, hull_start, hull_end,
                            {start, end, static_cast<int32_t>(sp.row), start_column, static_cast<int32_t>(ep.row),
                             end_column},
                            start, end});
      }
    }
  }

  // Reconciles the kept trees against what changed since the last completed pass: the query runs over the changed
  // regions only, trees they meet are reparsed, the rest are carried. Empty optional when a new edit cancelled it.
  std::optional<std::vector<InjectedTree>> injections(const cp_language *lang, const TSTree *live,
                                                      const std::vector<int32_t> &regions, int32_t length,
                                                      Counts &counts, std::vector<int32_t> *changed) {
    const CompiledQuery *compiled = lang->injections.get();
    if (!compiled || compiled->capture_index("injection.content") < 0) return std::vector<InjectedTree>{};
    std::vector<Kept *> touched;
    std::vector<Kept *> carried;
    for (auto &kp : kept) {
      kp->hit = met_by(kp->hulls, regions);
      kp->consumed = false;
      (kp->hit || kp->combined ? touched : carried).push_back(kp.get());
    }
    std::vector<Match> matches;
    TSNode root = ts_tree_root_node(live);
    std::set<std::tuple<uint32_t, int32_t, int32_t>> seen;
    {
      Cursor cursor(ts_query_cursor_new());
      for (size_t i = 0; i + 1 < regions.size(); i += 2) {
        // Widened by one unit so a touched hull, however the edit sits against it, intersects the run.
        collect_matches(lang, cursor.get(), root, std::max(0, regions[i] - 1), std::min(length, regions[i + 1] + 1),
                        seen, matches);
      }
      // A combined group is re-derived every pass: each member hull is queried so unchanged members are found again.
      for (Kept *k : touched) {
        if (!k->combined) continue;
        for (size_t j = 0; j + 1 < k->hulls.size(); j += 2) {
          collect_matches(lang, cursor.get(), root, std::max(0, k->hulls[j] - 1),
                          std::min(length, k->hulls[j + 1] + 1), seen, matches);
        }
      }
    }
    // A match found again at a carried tree's language and extent keeps the carried tree.
    std::set<std::tuple<std::string, int32_t, int32_t>> carried_keys;
    for (Kept *k : carried) carried_keys.insert({k->language->id, k->start(), k->end()});
    std::vector<std::pair<std::string, std::vector<Match>>> plain;
    std::vector<std::pair<std::string, std::vector<Match>>> grouped;
    auto group_of = [](std::vector<std::pair<std::string, std::vector<Match>>> &groups,
                       const std::string &id) -> std::vector<Match> & {
      for (auto &g : groups) {
        if (g.first == id) return g.second;
      }
      groups.emplace_back(id, std::vector<Match>{});
      return groups.back().second;
    };
    for (const Match &m : matches) {
      if (m.combined) {
        group_of(grouped, m.target->id).push_back(m);
      } else if (!carried_keys.count({m.target->id, m.start, m.end})) {
        group_of(plain, m.target->id).push_back(m);
      }
    }
    // Touched trees are indexed by their edited ranges. A plain match with equal ranges reparses against one.
    std::map<std::pair<std::string, std::vector<int32_t>>, std::deque<Kept *>> index;
    for (Kept *k : touched) {
      if (!k->combined) k->catch_up();
      // The old tree's matches are the ones that can vanish with this pass.
      if (changed) collect_hulls(k->language->highlights->query(), k->tree.get(), regions, length, *changed);
      if (k->combined) continue;
      index[{k->language->id, included_ranges(k->tree.get())}].push_back(k);
    }
    std::vector<InjectedTree> out;
    std::vector<std::unique_ptr<Kept>> next;
    // Keeps the carried trees, the new ones and, when asked, every touched tree no reparse replaced.
    auto rebuild = [&](bool keep_untouched) {
      std::unordered_set<Kept *> keep(carried.begin(), carried.end());
      if (keep_untouched) {
        for (Kept *k : touched) {
          if (!k->consumed) keep.insert(k);
        }
      }
      std::vector<std::unique_ptr<Kept>> result;
      for (auto &kp : kept) {
        if (keep.count(kp.get())) result.push_back(std::move(kp));
      }
      for (auto &n : next) result.push_back(std::move(n));
      kept = std::move(result);
    };
    // A new edit cancelled a parse: every tree still valid stays kept for the next pass, nothing is published.
    auto cancelled = [&]() -> std::optional<std::vector<InjectedTree>> {
      out.clear();
      rebuild(true);
      return std::nullopt;
    };
    for (auto &[id, group] : plain) {
      const cp_language *target = group[0].target;
      Parser sub(ts_parser_new());
      if (!ts_parser_set_language(sub.get(), target->ts)) continue;
      for (const Match &m : group) {
        std::vector<int32_t> six(m.ranges6.begin(), m.ranges6.end());
        set_included_ranges(sub.get(), six);
        Kept *old = nullptr;
        auto it = index.find({id, six});
        if (it != index.end() && !it->second.empty()) {
          old = it->second.front();
          it->second.pop_front();
        }
        TSTree *parsed = parse(sub.get(), old ? old->tree.get() : nullptr, *text, &cancel, 0, host);
        if (!parsed) return cancelled();
        // Here and not at the end, since a tree that outlives a cancelled pass is no new one to the next.
        read_again(old, parsed, m.start, m.end);
        if (changed) collect_hulls(target->highlights->query(), parsed, regions, length, *changed);
        if (old) {
          old->tree.reset();
          old->consumed = true;
          counts.reused++;
        } else {
          counts.fresh++;
        }
        next.push_back(std::make_unique<Kept>(target, Tree(ts_tree_copy(parsed)), false,
                                              std::vector<int32_t>{m.hull_start, m.hull_end}, m.start, m.end,
                                              m.ranges6[2], m.ranges6[3]));
        out.push_back(InjectedTree{target, Tree(parsed), m.start, m.end, 0, {}, m.ranges6[2], m.ranges6[3],
                                   m.ranges6[2], m.ranges6[3]});
      }
    }
    // A combined group is one tree over every member range. It reparses against its old tree only when the ranges match.
    for (auto &[id, group] : grouped) {
      const cp_language *target = group[0].target;
      std::stable_sort(group.begin(), group.end(), [](const Match &a, const Match &b) { return a.start < b.start; });
      std::vector<int32_t> flat;
      std::vector<int32_t> hulls;
      for (const Match &m : group) {
        flat.insert(flat.end(), m.ranges6.begin(), m.ranges6.end());
        hulls.push_back(m.hull_start);
        hulls.push_back(m.hull_end);
      }
      Kept *old = nullptr;
      for (Kept *k : touched) {
        if (k->combined && !k->consumed && k->language->id == id) {
          old = k;
          break;
        }
      }
      bool same = old && included_ranges(old->tree.get()) == flat;
      if (old && same && !old->hit) {
        // No member met a region and the ranges are unchanged: the group is carried like a plain tree.
        touched.erase(std::find(touched.begin(), touched.end(), old));
        carried.push_back(old);
        continue;
      }
      Parser sub(ts_parser_new());
      if (!ts_parser_set_language(sub.get(), target->ts)) continue;
      set_included_ranges(sub.get(), flat);
      TSTree *parsed = parse(sub.get(), same ? old->tree.get() : nullptr, *text, &cancel, 0, host);
      if (!parsed) return cancelled();
      int32_t start = group.front().start;
      int32_t end = group.back().end;
      read_again(same ? old : nullptr, parsed, start, end);
      if (old && !same) read_again(nullptr, parsed, old->start(), old->end());
      if (changed) collect_hulls(target->highlights->query(), parsed, regions, length, *changed);
      if (old) {
        old->tree.reset();
        old->consumed = true;
      }
      if (same) {
        counts.reused++;
      } else {
        counts.fresh++;
      }
      next.push_back(std::make_unique<Kept>(target, Tree(ts_tree_copy(parsed)), true, hulls, start, end,
                                            group.front().ranges6[2], group.front().ranges6[3]));
      int32_t row = group.front().ranges6[2];
      int32_t col = group.front().ranges6[3];
      out.push_back(InjectedTree{target, Tree(parsed), start, end, 0, clip_of(flat), row, col, row, col});
    }
    for (const Kept *k : touched) {
      if (!k->consumed) read_again(nullptr, nullptr, k->start(), k->end());
    }
    counts.carried = static_cast<int32_t>(carried.size());
    std::vector<InjectedTree> result;
    result.reserve(carried.size() + out.size());
    for (Kept *k : carried) {
      std::vector<int32_t> clip = k->combined ? clip_of(included_ranges(k->tree.get())) : std::vector<int32_t>{};
      result.push_back(InjectedTree{k->language, copy(k->tree), k->start(), k->end(), k->shift(), std::move(clip),
                                    k->row, k->col, k->base_row, k->base_col});
    }
    for (auto &i : out) result.push_back(std::move(i));
    std::stable_sort(result.begin(), result.end(),
                     [](const InjectedTree &a, const InjectedTree &b) { return a.start < b.start; });
    rebuild(false);
    std::stable_sort(kept.begin(), kept.end(), [](const auto &a, const auto &b) { return a->start() < b->start(); });
    return result;
  }

  void reparse() {
    const cp_language *lang = language;
    if (!lang) return;
    if (pending.load() > 0) return;
    TSTree *parsed = parse(parser.get(), tree.get(), frozen ? *frozen : *text, &cancel, budget, host);
    if (!parsed) {
      // The parse resumes on the text it started with, whatever the edits that cut in do to the live one.
      if (!frozen) frozen = text;
      if (!cancel.load()) resume();
      return;
    }
    tree = catch_up(Tree(parsed));
    const TSTree *live = tree.get();
    Counts counts;
    int32_t based_on = reconciled ? reconciled_revision : -1;
    auto length = static_cast<int32_t>(text->length());
    std::vector<int32_t> regions = regions_for(live, length);
    // The regions plus the capture hulls of every highlight match they meet, old tree and new: the painter's dirty lines.
    std::optional<std::vector<int32_t>> changed;
    if (based_on >= 0) {
      changed.emplace(regions);
      collect_hulls(lang->highlights->query(), reconciled.get(), regions, length, *changed);
      collect_hulls(lang->highlights->query(), live, regions, length, *changed);
    }
    auto injected = injections(lang, live, regions, length, counts, changed ? &*changed : nullptr);
    if (!injected) {
      if (!cancel.load()) resume();
      return;
    }
    reconciled = Tree(ts_tree_copy(live));
    reconciled_revision = revision;
    dirty.clear();
    if (reads_names) {
      unread.insert(unread.end(), regions.begin(), regions.end());
      unread = coalesce(unread);
      // Before the snapshot goes out, so a list placed by it reads the names again at the next letter.
      names.walked(unread.empty());
    }
    auto *snapshot = new cp_snapshot();
    snapshot->revision = revision;
    snapshot->language = lang;
    snapshot->tree = Tree(ts_tree_copy(live));
    snapshot->injected = std::make_shared<const std::vector<InjectedTree>>(std::move(*injected));
    snapshot->text = text;
    snapshot->epoch = text_epoch;
    live_snapshots.fetch_add(1);
    snapshot->based_on = based_on;
    if (changed) {
      for (int32_t &v : *changed) v = std::clamp(v, 0, length);
      snapshot->changed = coalesce(*changed);
    }
    int64_t since = pending_since.exchange(0);
    snapshot->latency_ms = since == 0 ? 0 : static_cast<int32_t>((now() - since) / 1000);
    snapshot->fresh = counts.fresh;
    snapshot->reused = counts.reused;
    snapshot->carried = counts.carried;
    auto trees = std::make_shared<MainTrees>();
    trees->revision = revision;
    trees->epoch = text_epoch;
    trees->language = lang;
    trees->tree = Tree(ts_tree_copy(live));
    trees->injected = snapshot->injected;
    trees->languages = {lang};
    for (const InjectedTree &inj : *snapshot->injected) {
      if (std::find(trees->languages.begin(), trees->languages.end(), inj.language) == trees->languages.end()) {
        trees->languages.push_back(inj.language);
      }
    }
    post(snapshot, std::move(trees));
    warm(lang);
    for (const auto &k : kept) warm(k->language);
    read_words();
    walk_soon();
  }

  // Marks what a parse of [start, end) may have changed the names of: all of it, or what differs from the old tree.
  void read_again(const Kept *old, const TSTree *parsed, int32_t start, int32_t end) {
    if (!reads_names) return;
    if (!old) {
      unread.insert(unread.end(), {start, end});
      return;
    }
    std::vector<int32_t> differs = changed_ranges(old->tree.get(), parsed);
    unread.insert(unread.end(), differs.begin(), differs.end());
  }

  // The editor suggests names from now on.
  void start_names() {
    reads_names = true;
    names.reset(text_epoch, revision);
    if (language) unread = {0, static_cast<int32_t>(text->length())};
    walk_soon();
  }

  // Queues the next turn of the walk.
  void walk_soon() {
    if (walking || unread.empty()) return;
    walking = true;
    schedule([this] {
      walking = false;
      if (!closed) walk();
    });
  }

  // Reads names where the text or its trees changed. Only a finished pass has trees of the text as it is, and the
  // next one walks on.
  void walk() {
    if (pending.load() > 0 || frozen || !reconciled || reconciled_revision != revision) return;
    auto length = static_cast<int32_t>(text->length());
    int32_t left = kWalkUnits;
    size_t done = 0;
    for (; done < unread.size() && left > 0; done += 2) {
      int32_t from = std::clamp(unread[done], 0, length);
      int32_t end = std::clamp(unread[done + 1], from, length);
      int32_t to = std::min(end, from + left);
      names.put(from, to, names_in(from, to));
      left -= to - from + kWalkStart;
      if (to == end) continue;
      unread[done] = to;
      break;
    }
    unread.erase(unread.begin(), unread.begin() + static_cast<ptrdiff_t>(done));
    names.walked(unread.empty());
    walk_soon();
  }

  std::vector<Names::Use> names_in(int32_t from, int32_t to) const {
    std::vector<Names::Use> out;
    read_names(reconciled.get(), language->completions.get(language->ts), *text, 0, from, to, out);
    for (const auto &k : kept) {
      if (k->end() < from || k->start() > to || comment_language(*k->language)) continue;
      read_names(k->tree.get(), k->language->completions.get(k->language->ts), *text, k->shift(), from, to, out);
    }
    return out;
  }

  // Reads the words of every language in the text, each in its own turn of the worker.
  void read_words() {
    if (!suggests.load()) return;
    auto read = [this](const cp_language *lang) {
      if (worded.insert(lang).second) schedule([lang] { lang->completions.get(lang->ts); });
    };
    if (language) read(language);
    for (const auto &k : kept) read(k->language);
  }

  // Compiles a language's indents query in its own turn of the worker, after a snapshot that shows it went out.
  void warm(const cp_language *lang) {
    if (!lang->indents.present() || !warmed.insert(lang).second) return;
    schedule([this, lang] {
      if (closed) return;
      std::string error = lang->indents.compile(lang->ts);
      if (error.empty() || !host.warn) return;
      host.post_main(host.ctx, run_warning, new Warning{shared_from_this(), std::move(error)});
    });
  }

  // Main thread, from run_post: the trees of a snapshot the host is about to receive.
  void install(std::shared_ptr<const MainTrees> trees) {
    std::lock_guard lock(main_mutex);
    if (trees->language != main_language) return;
    int32_t revision = trees->revision;
    main_trees = std::move(trees);
    main_log.erase(std::remove_if(main_log.begin(), main_log.end(),
                                  [revision](const LoggedEdit &l) { return l.revision <= revision; }),
                   main_log.end());
  }

  // Main thread. See engine_has.
  bool has(const Document &doc, const cp_snapshot &snapshot, int32_t offset) {
    std::lock_guard lock(main_mutex);
    if (snapshot.epoch != epoch.load() || snapshot.language != main_language) return false;
    int32_t revision = doc.revision();
    for (auto l = main_log.rbegin(); revision != snapshot.revision; ++l, revision--) {
      if (l == main_log.rend() || l->revision != revision || l->start <= offset) return false;
    }
    return true;
  }

  // Main thread. Takes ranges of doc back to the text of an older revision. The ends of an edit in one stand for what
  // the edit put in, so all it replaced is part of it. False when an edit between the two is not kept any more.
  bool take_back(const Document &doc, int32_t revision, std::vector<OffsetRange> &ranges) {
    std::lock_guard lock(main_mutex);
    int32_t at = doc.revision();
    for (auto l = main_log.rbegin(); l != main_log.rend() && at != revision && l->revision == at; ++l, at--) {
      int32_t back = l->old_end - l->new_end;
      for (OffsetRange &r : ranges) {
        r.start = r.start >= l->new_end ? r.start + back : std::min(r.start, l->start);
        r.end = r.end >= l->new_end ? r.end + back : r.end > l->start ? l->old_end : r.end;
      }
    }
    return at == revision;
  }

  // A parse of text, a copy of the document edited once at p since tree. Null over the cap.
  Tree reparse_copy(const Tree &tree, const Document &text, const Document::Pending &p, std::vector<int32_t> ranges,
                    int64_t cap) {
    auto from = static_cast<int32_t>(p.change.start);
    auto old_end = static_cast<int32_t>(p.change.end());
    auto to = static_cast<int32_t>(p.change.new_end());
    TSInputEdit edit = input_edit(from, old_end, to, p.start_point, p.old_end_point, p.new_end_point);
    Tree old = copy(tree);
    ts_tree_edit(old.get(), &edit);
    shift_ranges(ranges, old_end, to, p.old_end_point, p.new_end_point);
    set_included_ranges(main_parser.get(), ranges);
    Tree next(parse(main_parser.get(), old.get(), *text.view(), nullptr, cap, host));
    if (!next) ts_parser_reset(main_parser.get());
    return next;
  }

  // Finishes the code at the end of line in a private copy of the text: a body for a statement that stops at its head,
  // then what closes the open blocks. out stays as it is when the code around the line still reads with an error.
  void finish(IndentTree &out, const Document &doc, int32_t line, const std::vector<int32_t> &ranges, int64_t deadline) {
    TSNode root = ts_tree_root_node(out.tree.get());
    out.broken = unfinished(root, doc, line);
    Head head = head_of(*out.language, root, doc, line);
    // A case reads well with nothing after it, but then it ends above the new line. One more statement shows whether the
    // line is still inside, which an if without braces is not.
    bool more = head == Head::kCase || head == Head::kNext;
    if (!out.broken && !more) return;
    std::u16string closing = out.broken ? closers(*out.language, root, doc, line) : u"";
    out.open = !closing.empty();
    // A broken colon outside any bracket is Python's else: at the wrong depth, which no body helps.
    if (out.broken && head == Head::kCase && closing.empty()) return;
    std::vector<std::u16string> bodies{u"", u";", u"{\n}"};
    if (more) bodies = {u";", u""};
    if (head == Head::kNone) bodies.resize(1);
    for (const std::u16string &body : bodies) {
      std::u16string end = (body.empty() ? u"" : u"\n") + body + closing;
      if (end.empty()) continue;
      // 0 means no limit to a parse, so a spent budget must not reach it.
      int64_t cap = deadline > 0 ? deadline - now() : 0;
      if (deadline > 0 && cap <= 0) {
        out.over = true;
        return;
      }
      auto text = std::make_unique<Document>(doc);
      uint32_t at = doc.line_end(line);
      Document::Pending p = text->prepare(at, at, end);
      text->commit(p);
      Tree next = reparse_copy(out.tree, *text, p, ranges, cap);
      if (!next) {
        out.over = true;
        return;
      }
      TSNode after = ts_tree_root_node(next.get());
      // Good code has to stay good: JSON takes no semicolon anywhere.
      if (unfinished(after, *text, line) || (!ts_node_has_error(root) && ts_node_has_error(after))) continue;
      out.tree = std::move(next);
      out.added = text->line_count() - doc.line_count();
      out.finished = std::move(text);
      out.broken = false;
      return;
    }
  }

  // Main thread. See engine_reindented_tree.
  IndentTree reindented_tree(const IndentTree &from, const Document &doc, int32_t line, std::u16string_view indent,
                             int64_t cap) {
    IndentTree out;
    if (!from.language || !from.tree || from.finished || cap < 0) return out;
    int64_t start = now();
    uint32_t begin = doc.line_start(line);
    uint32_t end = begin;
    while (doc.unit_at(end) == u' ' || doc.unit_at(end) == u'\t') end++;
    auto text = std::make_unique<Document>(doc);
    Document::Pending p = text->prepare(begin, end, indent);
    text->commit(p);
    out.parsed = true;
    out.tree = reparse_copy(from.tree, *text, p, from.ranges, cap);
    out.over = !out.tree;
    if (out.tree) {
      out.language = from.language;
      std::vector<int32_t> ranges = from.ranges;
      shift_ranges(ranges, static_cast<int32_t>(end), static_cast<int32_t>(p.change.new_end()), p.old_end_point,
                   p.new_end_point);
      out.errors = ts_node_has_error(ts_tree_root_node(out.tree.get()));
      finish(out, *text, line, ranges, cap > 0 ? start + cap : 0);
      if (!out.finished) out.finished = std::move(text);
    }
    out.micros = now() - start;
    return out;
  }

  // Main thread. See engine_indent_tree.
  IndentTree indent_tree(const Document &doc, uint32_t offset, int64_t cap, const Document::Pending *pending) {
    std::shared_ptr<const MainTrees> trees;
    std::vector<LoggedEdit> edits;
    {
      std::lock_guard lock(main_mutex);
      if (shut || !main_trees || main_trees->epoch != epoch.load()) return {};
      trees = main_trees;
      for (const LoggedEdit &l : main_log) {
        if (l.revision > trees->revision) edits.push_back(l);
      }
    }
    if (pending) {
      auto start = static_cast<int32_t>(pending->change.start);
      auto old_end = static_cast<int32_t>(pending->change.end());
      auto new_end = static_cast<int32_t>(pending->change.new_end());
      const cp_point &s = pending->start_point, &oe = pending->old_end_point, &ne = pending->new_end_point;
      edits.push_back({input_edit(start, old_end, new_end, s, oe, ne), start, old_end, new_end, s, oe, ne, doc.revision()});
    }
    int32_t expected = trees->revision;
    for (const LoggedEdit &l : edits) {
      if (l.revision != ++expected) return {};
    }
    if (expected != doc.revision() || cap < 0) return {};
    auto at = static_cast<int32_t>(offset);
    const InjectedTree *best = nullptr;
    int32_t best_size = INT32_MAX;
    int32_t best_start = 0;
    for (const InjectedTree &inj : *trees->injected) {
      if (!inj.language->indents.present() || comment_language(*inj.language)) continue;
      int32_t extent[2] = {inj.start, inj.end};
      std::vector<int32_t> pairs = inj.clip.empty() ? std::vector<int32_t>{inj.start, inj.end} : inj.clip;
      bool usable = true;
      for (const LoggedEdit &l : edits) {
        // An edit that removed one of its ends may have closed or opened the injection.
        auto across = [&l](int32_t end) { return l.start < end && end < l.old_end; };
        if (across(extent[0]) || across(extent[1])) {
          usable = false;
          break;
        }
        shift(extent, 2, l.start, l.old_end, l.new_end);
        shift(pairs.data(), pairs.size(), l.start, l.old_end, l.new_end);
      }
      bool inside = false;
      for (size_t i = 0; usable && i + 1 < pairs.size(); i += 2) inside = inside || (pairs[i] <= at && at <= pairs[i + 1]);
      if (inside && extent[1] - extent[0] < best_size) {
        best = &inj;
        best_size = extent[1] - extent[0];
        best_start = extent[0];
      }
    }
    const cp_language *lang = best ? best->language : trees->language;
    // Not compiled yet, or broken.
    if (!lang->indents.get()) return {};
    if (!main_parser) main_parser.reset(ts_parser_new());
    TSParser *parser = main_parser.get();
    SharedText text = doc.view();
    auto length = static_cast<int32_t>(doc.length());
    LineRun lines = best ? lines_to_read(doc, at, edits, best_start, best_start + best_size)
                         : lines_to_read(doc, at, edits, 0, length);
    Tree old;
    std::vector<int32_t> ranges;
    ts_parser_set_language(parser, lang->ts);
    if (best) {
      Kept k(best->language, copy(best->tree), !best->clip.empty(), {}, best->start, best->end, best->row, best->col);
      k.base = best->start - best->shift;
      k.base_row = best->base_row;
      k.base_col = best->base_col;
      for (const LoggedEdit &l : edits) k.apply(l.edit, l.start, l.old_end, l.new_end, l.s, l.oe, l.ne);
      k.catch_up();
      ranges = included_ranges(k.tree.get());
      old = std::move(k.tree);
    } else {
      old = copy(trees->tree);
      for (const LoggedEdit &l : edits) ts_tree_edit(old.get(), &l.edit);
    }
    // Tree-sitter takes a step per sibling even to reuse them all, 15 ms for the 16k functions of a 100k-line file.
    std::vector<LineRun> far = far_lines(ts_tree_root_node(old.get()), doc, lines.first, lines.second);
    if (!best && !far.empty()) {
      cp_point e = doc.position(doc.length());
      ranges = {0, length, 0, 0, e.line, e.column};
    }
    // No ranges means the whole text.
    set_included_ranges(parser, without_lines(ranges, far, doc));
    int64_t start = now();
    Tree parsed(parse(parser, old.get(), *text, nullptr, cap, host));
    int64_t micros = now() - start;
    IndentTree out;
    out.parsed = true;
    out.micros = micros;
    if (!parsed) {
      ts_parser_reset(parser);
      out.over = true;
      return out;
    }
    out.language = lang;
    out.tree = std::move(parsed);
    out.ranges = without_lines(ranges, far, doc);
    finish(out, doc, doc.line_at(offset), out.ranges, cap > 0 ? start + cap : 0);
    out.micros = now() - start;
    return out;
  }
};

}  // namespace codepad

struct cp_engine {
  std::shared_ptr<codepad::Engine> engine;
};

namespace codepad {

std::shared_ptr<Engine> engine_of(cp_engine *engine) { return engine->engine; }

const cp_language *engine_language(Engine &engine) {
  std::lock_guard lock(engine.main_mutex);
  return engine.main_language;
}

void engine_read_words(Engine &engine, bool names) {
  if (engine.shut) return;
  bool words = !engine.suggests.exchange(true);
  names = names && !engine.suggests_names.exchange(true);
  if (!words && !names) return;
  engine.schedule([&engine, names] {
    if (engine.closed) return;
    engine.read_words();
    if (names) engine.start_names();
  });
}

Names::Matches engine_names(Engine &engine, const Document &doc, std::vector<OffsetRange> ranges,
                            std::u16string_view typed, bool behind_sign) {
  auto back = [&](int32_t revision, std::vector<OffsetRange> &all) { return engine.take_back(doc, revision, all); };
  return engine.names.matching(typed, behind_sign, engine.epoch.load(), std::move(ranges), back);
}

bool engine_has_name(Engine &engine, std::u16string_view label) { return engine.names.has(label); }

bool engine_has(Engine &engine, const Document &doc, const cp_snapshot &snapshot, int32_t offset) {
  return engine.has(doc, snapshot, offset);
}

bool engine_may_dedent(Engine &engine, std::u16string_view line, uint32_t from, uint32_t to) {
  std::shared_ptr<const MainTrees> trees;
  {
    std::lock_guard lock(engine.main_mutex);
    trees = engine.main_trees;
  }
  if (!trees) return false;
  return std::any_of(trees->languages.begin(), trees->languages.end(), [&](const cp_language *language) {
    return triggers::should_check(language->indent_tokens, line, from, to);
  });
}

IndentTree engine_reindented_tree(Engine &engine, const IndentTree &from, const Document &doc, int32_t line,
                                  std::u16string_view indent, int64_t cap_micros) {
  return engine.reindented_tree(from, doc, line, indent, cap_micros);
}

IndentTree engine_indent_tree(Engine &engine, const Document &doc, uint32_t offset, int64_t cap_micros,
                              const Document::Pending *pending) {
  return engine.indent_tree(doc, offset, cap_micros, pending);
}

uint64_t engine_attach(Engine &engine, SharedText text, int32_t revision) {
  return engine.attach(std::move(text), revision);
}

void engine_edit(Engine &engine, uint64_t epoch, const Change &change, cp_point start, cp_point old_end,
                 cp_point new_end, SharedText after) {
  engine.edit(epoch, static_cast<int32_t>(change.start), static_cast<int32_t>(change.removed.size()),
              static_cast<int32_t>(change.inserted.size()), change.revision, start, old_end, new_end,
              std::move(after));
}

}  // namespace codepad

extern "C" cp_engine *cp_engine_new(const cp_host *host, int64_t budget_micros,
                                    void (*on_snapshot)(void *ctx, cp_snapshot *snapshot)) {
  auto engine = std::make_shared<codepad::Engine>();
  engine->host = *host;
  engine->budget = budget_micros;
  engine->on_snapshot = on_snapshot;
  return new cp_engine{std::move(engine)};
}

extern "C" void cp_engine_set_language(cp_engine *engine, const cp_language *language) {
  engine->engine->set_language(language);
}

extern "C" void cp_engine_refresh_injections(cp_engine *engine) { engine->engine->refresh_injections(); }

extern "C" void cp_engine_release(cp_engine *engine, cp_snapshot *snapshot) {
  if (!snapshot) return;
  if (engine) {
    engine->engine->release(snapshot);
  } else {
    delete snapshot;
  }
}

extern "C" void cp_engine_close(cp_engine *engine) {
  engine->engine->close();
  delete engine;
}

extern "C" void cp_snapshot_info_get(const cp_snapshot *snapshot, cp_snapshot_info *out) {
  out->revision = snapshot->revision;
  out->based_on = snapshot->based_on;
  out->latency_ms = snapshot->latency_ms;
  out->fresh = snapshot->fresh;
  out->reused = snapshot->reused;
  out->carried = snapshot->carried;
  out->changed_len = static_cast<uint32_t>(snapshot->changed.size());
}

extern "C" const int32_t *cp_snapshot_changed(const cp_snapshot *snapshot) { return snapshot->changed.data(); }

extern "C" const cp_language *cp_snapshot_language(const cp_snapshot *snapshot) { return snapshot->language; }

extern "C" uint32_t cp_snapshot_length(const cp_snapshot *snapshot) {
  return snapshot->text ? snapshot->text->length() : 0;
}

extern "C" uint32_t cp_snapshot_injected_count(const cp_snapshot *snapshot) {
  return static_cast<uint32_t>(snapshot->injected->size());
}

extern "C" void cp_snapshot_injected_get(const cp_snapshot *snapshot, uint32_t index, cp_injected_info *out) {
  const codepad::InjectedTree &inj = (*snapshot->injected)[index];
  uint32_t ranges = 0;
  free(ts_tree_included_ranges(inj.tree.get(), &ranges));
  *out = cp_injected_info{inj.language, inj.start, inj.end, inj.shift, ranges};
}

#ifdef CODEPAD_TEST_HOOKS
extern "C" uint32_t cp_test_tree_string(const cp_snapshot *snapshot, char *out, uint32_t cap) {
  if (!snapshot->tree) return 0;
  char *s = ts_node_string(ts_tree_root_node(snapshot->tree.get()));
  std::string text(s);
  free(s);
  if (text.size() < cap) std::copy(text.c_str(), text.c_str() + text.size() + 1, out);
  return static_cast<uint32_t>(text.size());
}

extern "C" int32_t cp_test_live_snapshots(const cp_engine *engine) { return engine->engine->live_snapshots.load(); }

extern "C" uint32_t cp_test_names(cp_engine *engine, char *out, uint32_t cap) {
  std::string names = engine->engine->names.list();
  if (names.size() < cap) std::copy(names.c_str(), names.c_str() + names.size() + 1, out);
  return static_cast<uint32_t>(names.size());
}
#endif
