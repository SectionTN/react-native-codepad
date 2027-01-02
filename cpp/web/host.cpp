// The browser side of the CodePad core: one thread, the engine's worker and main queues drained by the page's pump.
#include <codepad.h>
#include <dlfcn.h>
#include <emscripten/console.h>
#include <emscripten/emscripten.h>

#include <algorithm>
#include <cctype>
#include <cstddef>
#include <cstring>
#include <deque>
#include <map>
#include <memory>
#include <string>
#include <vector>

#define CPW extern "C" EMSCRIPTEN_KEEPALIVE

// What fitCompletionBox in src/web/core/Completions.ts counts on.
static_assert(offsetof(cp_completion_box_in, rows) == 11 * 8 && offsetof(cp_completion_box_in, side) == 11 * 8 + 4);
static_assert(offsetof(cp_completion_box, side) == 4 * 8 && offsetof(cp_completion_box, rows) == 4 * 8 + 4);

namespace {

struct Work {
  void (*fn)(void *);
  void *arg;
};

struct Editor {
  int32_t index = -1;
  cp_editor *editor = nullptr;
  cp_engine *engine = nullptr;
  cp_layout *layout = nullptr;
  cp_snapshot *snapshot = nullptr;
  int32_t snapshots = 0;
  double clock = -1;
  bool closed = false;
  std::vector<int32_t> changes;
  std::vector<cp_unit> text;
  // Injection names that found no language, in the order the engine asked.
  std::vector<std::string> missed;
};

std::deque<Work> worker_q;
std::deque<Work> main_q;
std::map<std::string, const cp_language *> languages;
// Injection names mapped to language ids, empty for a name that never injects.
std::map<std::string, std::string> aliases;
std::string last_error;
// Snapshots the host holds, for the leak checks of the test build.
int32_t held = 0;
// A closed editor keeps its slot until the engine's final post, which still reaches its context.
std::vector<std::unique_ptr<Editor>> editors;

Editor *at(int32_t e) {
  if (e < 0 || e >= static_cast<int32_t>(editors.size()) || !editors[e] || editors[e]->closed) return nullptr;
  return editors[e].get();
}

void schedule(void *, void (*fn)(void *), void *arg) { worker_q.push_back({fn, arg}); }
void post_main(void *, void (*fn)(void *), void *arg) { main_q.push_back({fn, arg}); }
int64_t now_micros(void *) { return static_cast<int64_t>(emscripten_get_now() * 1000.0); }
void warn(void *, const char *message) { emscripten_console_warn(("[codepad] " + std::string(message)).c_str()); }

int64_t now_millis(void *ctx) {
  double clock = static_cast<Editor *>(ctx)->clock;
  return static_cast<int64_t>(clock >= 0 ? clock : emscripten_get_now());
}

const cp_language *find(const std::string &id) {
  auto it = languages.find(id);
  return it == languages.end() ? nullptr : it->second;
}

// An injection name, lowercased. A loaded id wins over the aliases, like LanguageRegistry.canonicalInjectionId.
// A name that finds nothing is kept for the page, which may load its language, unless an alias says it never injects.
const cp_language *resolve(void *ctx, const char *name) {
  std::string lower(name ? name : "");
  for (char &c : lower) c = static_cast<char>(tolower(static_cast<unsigned char>(c)));
  if (const cp_language *language = find(lower)) return language;
  auto it = aliases.find(lower);
  if (it != aliases.end() && it->second.empty()) return nullptr;
  const cp_language *found = it == aliases.end() ? nullptr : find(it->second);
  auto &missed = static_cast<Editor *>(ctx)->missed;
  if (!found && std::find(missed.begin(), missed.end(), lower) == missed.end()) missed.push_back(lower);
  return found;
}

void on_change(void *ctx, const cp_change *c, const cp_unit *removed, const cp_unit *inserted, int32_t origin) {
  auto *ed = static_cast<Editor *>(ctx);
  auto removed_at = static_cast<int32_t>(ed->text.size());
  if (c->removed_len > 0) ed->text.insert(ed->text.end(), removed, removed + c->removed_len);
  auto inserted_at = static_cast<int32_t>(ed->text.size());
  if (c->inserted_len > 0) ed->text.insert(ed->text.end(), inserted, inserted + c->inserted_len);
  // The start has the same place before and after the change, and another one after the next.
  int32_t line = cp_doc_line_at(ed->editor, static_cast<uint32_t>(c->start));
  int32_t column = c->start - static_cast<int32_t>(cp_doc_line_start(ed->editor, line));
  ed->changes.insert(ed->changes.end(), {c->start, c->removed_len, c->inserted_len, c->revision, origin, removed_at,
                                         inserted_at, line, column});
}

void release(Editor *ed) {
  if (!ed->snapshot) return;
  cp_engine_release(ed->engine, ed->snapshot);
  ed->snapshot = nullptr;
  held--;
}

void on_snapshot(void *ctx, cp_snapshot *snapshot) {
  auto *ed = static_cast<Editor *>(ctx);
  if (!snapshot) {
    editors[ed->index].reset();
    return;
  }
  held++;
  if (ed->closed) {
    cp_engine_release(nullptr, snapshot);
    held--;
    return;
  }
  release(ed);
  ed->snapshot = snapshot;
  ed->snapshots++;
}

}  // namespace

CPW const char *cpw_error(void) { return last_error.c_str(); }

// Registers a grammar side module already written to the file system. Returns 1, or 0 with cpw_error set. A 1 with
// cpw_error set means a broken injections or indents query left the language without it.
CPW int32_t cpw_language_load(const char *id, const char *path, const char *symbol, const char *highlights,
                              const char *injections, const char *indents, const char *triggers,
                              const char *completions) {
  last_error.clear();
  if (languages.count(id)) return 1;
  void *handle = dlopen(path, RTLD_NOW | RTLD_LOCAL);
  if (!handle) {
    last_error = dlerror();
    return 0;
  }
  auto fn = reinterpret_cast<const void *(*)()>(dlsym(handle, symbol));
  if (!fn) {
    last_error = std::string(path) + " has no symbol " + symbol;
    return 0;
  }
  const char *texts[] = {highlights, injections, indents, triggers, completions};
  const int32_t kinds[] = {CP_QUERY_HIGHLIGHTS, CP_QUERY_INJECTIONS, CP_QUERY_INDENTS, CP_QUERY_INDENT_TRIGGERS,
                           CP_QUERY_COMPLETIONS};
  cp_query queries[5];
  uint32_t count = 0;
  for (int k = 0; k < 5; k++) {
    if (texts[k]) queries[count++] = {kinds[k], texts[k], static_cast<uint32_t>(strlen(texts[k]))};
  }
  char error[512] = {0};
  cp_language *language = cp_language_load(id, fn(), queries, count, error, sizeof error);
  last_error = error;
  if (!language) return 0;
  languages[id] = language;
  return 1;
}

// Maps an injection name to a language id. An empty id makes the name never inject.
CPW void cpw_language_alias(const char *name, const char *id) { aliases[name] = id; }

// Opens an editor with its engine and layout attached and returns its index.
CPW int32_t cpw_open(const cp_unit *text, uint32_t length, int64_t budget_micros) {
  int32_t index = 0;
  while (index < static_cast<int32_t>(editors.size()) && editors[index]) index++;
  if (index == static_cast<int32_t>(editors.size())) editors.emplace_back();
  editors[index] = std::make_unique<Editor>();
  Editor *ed = editors[index].get();
  ed->index = index;
  cp_editor_host editor_host{ed, now_millis, on_change, nullptr};
  ed->editor = cp_editor_new(&editor_host, text, length);
  ed->layout = cp_layout_new();
  cp_editor_attach_layout(ed->editor, ed->layout);
  cp_host host{ed, schedule, post_main, now_micros, resolve, warn};
  ed->engine = cp_engine_new(&host, budget_micros, on_snapshot);
  cp_editor_attach(ed->editor, ed->engine);
  return index;
}

// Frees the editor now. Its engine frees itself in later pumps.
CPW void cpw_close(int32_t e) {
  Editor *ed = at(e);
  if (!ed) return;
  cp_editor_attach(ed->editor, nullptr);
  release(ed);
  cp_engine_close(ed->engine);
  ed->engine = nullptr;
  ed->closed = true;
  cp_editor_attach_layout(ed->editor, nullptr);
  cp_layout_free(ed->layout);
  cp_editor_free(ed->editor);
  ed->layout = nullptr;
  ed->editor = nullptr;
  ed->changes.clear();
  ed->text.clear();
}

// An id with no loaded language clears it, so the editor draws plain text. Returns 1 when the id was found.
CPW int32_t cpw_set_language(int32_t e, const char *id) {
  Editor *ed = at(e);
  if (!ed) return 0;
  const cp_language *language = find(id ? id : "");
  cp_engine_set_language(ed->engine, language);
  return language ? 1 : 0;
}

CPW cp_editor *cpw_editor(int32_t e) {
  Editor *ed = at(e);
  return ed ? ed->editor : nullptr;
}

CPW cp_layout *cpw_layout(int32_t e) {
  Editor *ed = at(e);
  return ed ? ed->layout : nullptr;
}

CPW cp_snapshot *cpw_snapshot(int32_t e) {
  Editor *ed = at(e);
  return ed ? ed->snapshot : nullptr;
}

CPW int32_t cpw_snapshot_count(int32_t e) {
  Editor *ed = at(e);
  return ed ? ed->snapshots : 0;
}

// The injection names that found no language since the last call, joined by newlines. Returns the bytes they take,
// and keeps them for the next call when that is more than cap.
CPW int32_t cpw_take_missed(int32_t e, char *out, int32_t cap) {
  Editor *ed = at(e);
  if (!ed) return 0;
  std::string joined;
  for (const std::string &name : ed->missed) joined += (joined.empty() ? "" : "\n") + name;
  auto size = static_cast<int32_t>(joined.size());
  if (size > cap) return size;
  memcpy(out, joined.data(), joined.size());
  ed->missed.clear();
  return size;
}

// Looks the editor's missing injection names up again, after a language they may name registered.
CPW void cpw_refresh(int32_t e) {
  Editor *ed = at(e);
  if (ed && ed->engine) cp_engine_refresh_injections(ed->engine);
}

// Pins the editor's history clock to millis, for tests. Below zero follows the page clock again.
CPW void cpw_set_clock(int32_t e, double millis) {
  if (Editor *ed = at(e)) ed->clock = millis;
}

// Runs the work of both queues until they are empty or budget_ms is spent, main work first so that a snapshot lands
// before what the worker still does on its own. After the first item, another starts only while a parse slice of
// slice_ms still fits. Returns the items left.
CPW int32_t cpw_pump(double budget_ms, double slice_ms) {
  double end = emscripten_get_now() + budget_ms;
  bool first = true;
  while ((!worker_q.empty() || !main_q.empty()) && (first || emscripten_get_now() + slice_ms < end)) {
    first = false;
    std::deque<Work> &q = !main_q.empty() ? main_q : worker_q;
    Work w = q.front();
    q.pop_front();
    w.fn(w.arg);
  }
  return static_cast<int32_t>(worker_q.size() + main_q.size());
}

// Moves the changes since the last call into out, 9 ints each: start, removed length, inserted length, revision,
// origin, the offsets of the removed and inserted units in text, then the line and column of the start. Returns the
// ints needed and sets *text_len to the units needed. Nothing moves unless both fit.
CPW uint32_t cpw_take_changes(int32_t e, int32_t *out, uint32_t cap, cp_unit *text, uint32_t text_cap,
                              uint32_t *text_len) {
  Editor *ed = at(e);
  if (!ed) {
    *text_len = 0;
    return 0;
  }
  auto ints = static_cast<uint32_t>(ed->changes.size());
  auto units = static_cast<uint32_t>(ed->text.size());
  *text_len = units;
  if (ints > cap || units > text_cap) return ints;
  std::copy(ed->changes.begin(), ed->changes.end(), out);
  std::copy(ed->text.begin(), ed->text.end(), text);
  ed->changes.clear();
  ed->text.clear();
  return ints;
}

#ifdef CODEPAD_TEST_HOOKS
CPW int32_t cpw_test_held_snapshots(void) { return held; }

// INT32_MIN restores the default.
CPW void cpw_test_set_indent_cap(int32_t micros) { cp_test_set_indent_cap(micros == INT32_MIN ? INT64_MIN : micros); }

CPW int32_t cpw_test_indent_line(int32_t e, int32_t line) {
  Editor *ed = at(e);
  return ed ? cp_test_indent_line(ed->editor, line, 0) : -2;
}

// Slots still taken, closed ones waiting for their engine's final post included.
CPW int32_t cpw_test_slots(void) {
  int32_t n = 0;
  for (auto &ed : editors) n += ed ? 1 : 0;
  return n;
}
#endif
