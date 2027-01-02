// The Android binding of the core's C API. Offsets cross as UTF-16 units, as everywhere.
#include <jni.h>
#include <time.h>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#include "codepad.h"

#define FN(name) extern "C" JNIEXPORT auto JNICALL Java_me_sectiontn_codepad_syntax_CoreNative_##name

namespace {

JavaVM *vm = nullptr;
// Cached on the first engine, from a thread that sees the app's classes: workers cannot look them up.
jclass host_class = nullptr;
jmethodID schedule_id = nullptr;
jmethodID post_id = nullptr;
jmethodID snapshot_id = nullptr;
jmethodID resolve_id = nullptr;
jmethodID warn_id = nullptr;

JNIEnv *env() {
  JNIEnv *e = nullptr;
  if (vm->GetEnv(reinterpret_cast<void **>(&e), JNI_VERSION_1_6) == JNI_OK) return e;
  // The NDK takes JNIEnv ** where the JDK takes void **.
#ifdef __ANDROID__
  vm->AttachCurrentThread(&e, nullptr);
#else
  vm->AttachCurrentThread(reinterpret_cast<void **>(&e), nullptr);
#endif
  return e;
}

// A callback must not leave an exception pending in core code. ART's ExceptionDescribe logs it but keeps it pending.
void clear(JNIEnv *e) {
  if (!e->ExceptionCheck()) return;
  e->ExceptionDescribe();
  e->ExceptionClear();
}

// The core's strings are UTF-8. NewStringUTF reads modified UTF-8, and CheckJNI aborts on a 4-byte sequence.
jstring java_string(JNIEnv *e, const char *s) {
  std::u16string out;
  for (auto *p = reinterpret_cast<const unsigned char *>(s); *p;) {
    uint32_t c = *p++;
    int extra = c >= 0xF0 ? 3 : c >= 0xE0 ? 2 : c >= 0xC0 ? 1 : 0;
    c &= extra ? 0x3F >> extra : 0x7F;
    for (; extra > 0 && (*p & 0xC0) == 0x80; extra--) c = (c << 6) | (*p++ & 0x3F);
    if (c >= 0x10000) {
      out.push_back(static_cast<char16_t>(0xD800 + ((c - 0x10000) >> 10)));
      out.push_back(static_cast<char16_t>(0xDC00 + ((c - 0x10000) & 0x3FF)));
    } else {
      out.push_back(static_cast<char16_t>(c));
    }
  }
  return e->NewString(reinterpret_cast<const jchar *>(out.data()), static_cast<jsize>(out.size()));
}

struct HostRef {
  jobject host;
};

void schedule(void *ctx, void (*work)(void *), void *arg) {
  JNIEnv *e = env();
  e->CallVoidMethod(static_cast<HostRef *>(ctx)->host, schedule_id, static_cast<jlong>(reinterpret_cast<intptr_t>(work)),
                    static_cast<jlong>(reinterpret_cast<intptr_t>(arg)));
  clear(e);
}

void post_main(void *ctx, void (*work)(void *), void *arg) {
  JNIEnv *e = env();
  e->CallVoidMethod(static_cast<HostRef *>(ctx)->host, post_id, static_cast<jlong>(reinterpret_cast<intptr_t>(work)),
                    static_cast<jlong>(reinterpret_cast<intptr_t>(arg)));
  clear(e);
}

int64_t now_micros(void *) {
  timespec ts{};
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return static_cast<int64_t>(ts.tv_sec) * 1000000 + ts.tv_nsec / 1000;
}

const cp_language *resolve(void *ctx, const char *id) {
  JNIEnv *e = env();
  jstring name = java_string(e, id);
  if (name == nullptr) {
    clear(e);
    return nullptr;
  }
  jlong handle = e->CallLongMethod(static_cast<HostRef *>(ctx)->host, resolve_id, name);
  e->DeleteLocalRef(name);
  if (e->ExceptionCheck()) {
    clear(e);
    return nullptr;
  }
  return reinterpret_cast<const cp_language *>(static_cast<intptr_t>(handle));
}

void warn(void *ctx, const char *message) {
  JNIEnv *e = env();
  if (jstring text = java_string(e, message)) {
    e->CallVoidMethod(static_cast<HostRef *>(ctx)->host, warn_id, text);
    e->DeleteLocalRef(text);
  }
  clear(e);
}

void on_snapshot(void *ctx, cp_snapshot *snapshot) {
  JNIEnv *e = env();
  auto *ref = static_cast<HostRef *>(ctx);
  e->CallVoidMethod(ref->host, snapshot_id, static_cast<jlong>(reinterpret_cast<intptr_t>(snapshot)));
  clear(e);
  // The final post after close: the host reference may go.
  if (!snapshot) {
    e->DeleteGlobalRef(ref->host);
    delete ref;
  }
}

std::u16string units(JNIEnv *e, jstring s) {
  jsize n = e->GetStringLength(s);
  std::u16string out(static_cast<size_t>(n), u'\0');
  e->GetStringRegion(s, 0, n, reinterpret_cast<jchar *>(out.data()));
  return out;
}

template <typename T>
T *ptr(jlong v) {
  return reinterpret_cast<T *>(static_cast<intptr_t>(v));
}

jlong handle(const void *p) { return static_cast<jlong>(reinterpret_cast<intptr_t>(p)); }

// Runs a core call that fills an int buffer straight into the Java array.
template <typename Call>
jint fill(JNIEnv *e, jintArray out, Call call) {
  jsize cap = out ? e->GetArrayLength(out) : 0;
  jint *buffer = out ? static_cast<jint *>(e->GetPrimitiveArrayCritical(out, nullptr)) : nullptr;
  uint32_t needed = call(reinterpret_cast<int32_t *>(buffer), static_cast<uint32_t>(cap));
  if (buffer) e->ReleasePrimitiveArrayCritical(out, buffer, 0);
  return static_cast<jint>(needed);
}

}  // namespace

FN(abiRange)(JNIEnv *e, jclass) -> jintArray {
  jintArray out = e->NewIntArray(2);
  jint v[2] = {cp_abi_min(), cp_abi_max()};
  if (out != nullptr) e->SetIntArrayRegion(out, 0, 2, v);
  return out;
}

// error[0] receives the message: set on failure, and on success when only the injections or indents failed.
FN(languageLoad)(JNIEnv *e, jclass, jstring jid, jlong pointer, jbyteArray highlights, jbyteArray injections,
                 jbyteArray indents, jbyteArray indentTriggers, jbyteArray completions, jobjectArray error) -> jlong {
  const char *id = e->GetStringUTFChars(jid, nullptr);
  if (id == nullptr) return 0;
  jbyteArray arrays[] = {highlights, injections, indents, indentTriggers, completions};
  const int32_t kinds[] = {CP_QUERY_HIGHLIGHTS, CP_QUERY_INJECTIONS, CP_QUERY_INDENTS, CP_QUERY_INDENT_TRIGGERS,
                           CP_QUERY_COMPLETIONS};
  std::vector<char> bytes[5];
  std::vector<cp_query> queries;
  for (int k = 0; k < 5; k++) {
    if (arrays[k] == nullptr) continue;
    jsize n = e->GetArrayLength(arrays[k]);
    bytes[k].resize(static_cast<size_t>(n));
    if (n > 0) e->GetByteArrayRegion(arrays[k], 0, n, reinterpret_cast<jbyte *>(bytes[k].data()));
    queries.push_back({kinds[k], bytes[k].data(), static_cast<uint32_t>(n)});
  }
  char message[512] = {0};
  cp_language *language = cp_language_load(id, ptr<const void>(pointer), queries.data(),
                                           static_cast<uint32_t>(queries.size()), message, sizeof(message));
  e->ReleaseStringUTFChars(jid, id);
  jstring m = message[0] && error ? java_string(e, message) : nullptr;
  if (m != nullptr) e->SetObjectArrayElement(error, 0, m);
  return handle(language);
}

FN(styleId)(JNIEnv *e, jclass, jstring jname) -> jint {
  const char *name = e->GetStringUTFChars(jname, nullptr);
  if (name == nullptr) return 0;
  jint id = cp_style_id(name);
  e->ReleaseStringUTFChars(jname, name);
  return id;
}

FN(styleName)(JNIEnv *e, jclass, jint id) -> jstring {
  uint32_t length = cp_style_name(id, nullptr, 0);
  std::string name(length + 1, '\0');
  cp_style_name(id, name.data(), length + 1);
  name.resize(length);
  return java_string(e, name.c_str());
}

FN(engineNew)(JNIEnv *e, jclass, jobject host, jlong budget) -> jlong {
  if (!vm) e->GetJavaVM(&vm);
  if (!host_class) {
    host_class = static_cast<jclass>(e->NewGlobalRef(e->GetObjectClass(host)));
    schedule_id = e->GetMethodID(host_class, "schedule", "(JJ)V");
    post_id = e->GetMethodID(host_class, "postMain", "(JJ)V");
    snapshot_id = e->GetMethodID(host_class, "snapshot", "(J)V");
    resolve_id = e->GetMethodID(host_class, "resolve", "(Ljava/lang/String;)J");
    warn_id = e->GetMethodID(host_class, "warn", "(Ljava/lang/String;)V");
  }
  auto *ref = new HostRef{e->NewGlobalRef(host)};
  cp_host h{};
  h.ctx = ref;
  h.schedule = schedule;
  h.post_main = post_main;
  h.now_micros = now_micros;
  h.resolve = resolve;
  h.warn = warn;
  return handle(cp_engine_new(&h, budget, on_snapshot));
}

FN(run)(JNIEnv *, jclass, jlong work, jlong arg) -> void {
  ptr<void(void *)>(work)(ptr<void>(arg));
}

FN(engineSetLanguage)(JNIEnv *, jclass, jlong engine, jlong language) -> void {
  cp_engine_set_language(ptr<cp_engine>(engine), ptr<const cp_language>(language));
}

FN(engineRelease)(JNIEnv *, jclass, jlong engine, jlong snapshot) -> void {
  cp_engine_release(ptr<cp_engine>(engine), ptr<cp_snapshot>(snapshot));
}

FN(engineClose)(JNIEnv *, jclass, jlong engine) -> void { cp_engine_close(ptr<cp_engine>(engine)); }

// out: revision, based_on, latency_ms, fresh, reused, carried, changed_len, length.
FN(snapshotInfo)(JNIEnv *e, jclass, jlong snapshot, jintArray out) -> void {
  cp_snapshot_info info{};
  cp_snapshot_info_get(ptr<cp_snapshot>(snapshot), &info);
  jint v[8] = {info.revision, info.based_on, info.latency_ms, info.fresh, info.reused, info.carried,
               static_cast<jint>(info.changed_len), static_cast<jint>(cp_snapshot_length(ptr<cp_snapshot>(snapshot)))};
  e->SetIntArrayRegion(out, 0, 8, v);
}

FN(snapshotChanged)(JNIEnv *e, jclass, jlong snapshot) -> jintArray {
  cp_snapshot_info info{};
  cp_snapshot_info_get(ptr<cp_snapshot>(snapshot), &info);
  jintArray out = e->NewIntArray(static_cast<jsize>(info.changed_len));
  if (out != nullptr && info.changed_len) {
    e->SetIntArrayRegion(out, 0, static_cast<jsize>(info.changed_len),
                         reinterpret_cast<const jint *>(cp_snapshot_changed(ptr<cp_snapshot>(snapshot))));
  }
  return out;
}

FN(snapshotLanguage)(JNIEnv *, jclass, jlong snapshot) -> jlong {
  return handle(cp_snapshot_language(ptr<cp_snapshot>(snapshot)));
}

FN(languageId)(JNIEnv *e, jclass, jlong language) -> jstring {
  return java_string(e, cp_language_id(ptr<cp_language>(language)));
}

FN(injectedCount)(JNIEnv *, jclass, jlong snapshot) -> jint {
  return static_cast<jint>(cp_snapshot_injected_count(ptr<cp_snapshot>(snapshot)));
}

// out: start, end, shift, ranges. Returns the language handle.
FN(injectedGet)(JNIEnv *e, jclass, jlong snapshot, jint index, jintArray out) -> jlong {
  cp_injected_info info{};
  cp_snapshot_injected_get(ptr<cp_snapshot>(snapshot), static_cast<uint32_t>(index), &info);
  jint v[4] = {info.start, info.end, info.shift, static_cast<jint>(info.ranges)};
  e->SetIntArrayRegion(out, 0, 4, v);
  return handle(info.language);
}

FN(highlight)(JNIEnv *e, jclass, jlong snapshot, jint first, jint last, jint start, jintArray out) -> jint {
  return fill(e, out, [&](int32_t *b, uint32_t cap) {
    return cp_highlight(ptr<cp_snapshot>(snapshot), first, last, static_cast<uint32_t>(start), b, cap);
  });
}

FN(shiftSpans)(JNIEnv *e, jclass, jintArray spans, jint start, jint removed, jint inserted, jintArray out) -> jint {
  jsize n = e->GetArrayLength(spans);
  std::vector<int32_t> in(static_cast<size_t>(n));
  e->GetIntArrayRegion(spans, 0, n, reinterpret_cast<jint *>(in.data()));
  return fill(e, out, [&](int32_t *b, uint32_t cap) {
    return cp_shift_spans(in.data(), static_cast<uint32_t>(n), start, removed, inserted, b, cap);
  });
}

// The editor. Its callbacks run on the calling thread inside the core call, after the lock is released. The Kotlin
// host catches what they throw and rethrows once the call returns, so no exception is pending in core code.
namespace {

jmethodID changed_id = nullptr;
jmethodID selected_id = nullptr;
jmethodID now_id = nullptr;

struct EditorRef {
  jobject host;
};

// A pending exception (an allocation failure, a throwing test clock) is left for the external call to throw: the
// trampolines then return at once and make no other JNI call. Every call into Kotlin is followed by a check, as JNI
// requires before the next call.
void editor_changed(void *ctx, const cp_change *c, const cp_unit *removed, const cp_unit *inserted, int32_t origin) {
  JNIEnv *e = env();
  if (e->ExceptionCheck()) return;
  jstring r = e->NewString(reinterpret_cast<const jchar *>(removed), c->removed_len);
  jstring i = r != nullptr ? e->NewString(reinterpret_cast<const jchar *>(inserted), c->inserted_len) : nullptr;
  if (i != nullptr) e->CallVoidMethod(static_cast<EditorRef *>(ctx)->host, changed_id, c->start, r, i, c->revision, origin);
  e->ExceptionCheck();
  if (r != nullptr) e->DeleteLocalRef(r);
  if (i != nullptr) e->DeleteLocalRef(i);
}

void editor_selected(void *ctx, int32_t anchor, int32_t head) {
  JNIEnv *e = env();
  if (e->ExceptionCheck()) return;
  e->CallVoidMethod(static_cast<EditorRef *>(ctx)->host, selected_id, anchor, head);
  e->ExceptionCheck();
}

int64_t editor_now(void *ctx) {
  JNIEnv *e = env();
  if (e->ExceptionCheck()) return 0;
  jlong now = e->CallLongMethod(static_cast<EditorRef *>(ctx)->host, now_id);
  e->ExceptionCheck();
  return now;
}

cp_editor *ed(jlong v) { return ptr<cp_editor>(v); }

std::u16string chars(JNIEnv *e, jstring s) { return s ? units(e, s) : std::u16string(); }

const cp_unit *units_of(const std::u16string &s) { return reinterpret_cast<const cp_unit *>(s.data()); }

uint32_t count_of(const std::u16string &s) { return static_cast<uint32_t>(s.size()); }

uint32_t at(jint v) { return static_cast<uint32_t>(v < 0 ? 0 : v); }

jstring copy_text(JNIEnv *e, const cp_editor *editor, uint32_t start, uint32_t end) {
  uint32_t n = cp_doc_copy(editor, start, end, nullptr, 0);
  std::u16string out(n, u'\0');
  if (n > 0) cp_doc_copy(editor, start, end, reinterpret_cast<cp_unit *>(out.data()), n);
  return e->NewString(reinterpret_cast<const jchar *>(out.data()), static_cast<jsize>(n));
}

jintArray int_array(JNIEnv *e, const int32_t *values, uint32_t n) {
  jintArray out = e->NewIntArray(static_cast<jsize>(n));
  if (out != nullptr && n > 0) {
    e->SetIntArrayRegion(out, 0, static_cast<jsize>(n), reinterpret_cast<const jint *>(values));
  }
  return out;
}

}  // namespace

FN(editorNew)(JNIEnv *e, jclass, jobject host, jstring text, jboolean clock, jlongArray ref_out) -> jlong {
  if (vm == nullptr) e->GetJavaVM(&vm);
  if (changed_id == nullptr) {
    jclass cls = e->GetObjectClass(host);
    changed_id = e->GetMethodID(cls, "changed", "(ILjava/lang/String;Ljava/lang/String;II)V");
    selected_id = e->GetMethodID(cls, "selected", "(II)V");
    now_id = e->GetMethodID(cls, "now", "()J");
    e->DeleteLocalRef(cls);
  }
  auto *ref = new EditorRef{e->NewGlobalRef(host)};
  cp_editor_host h{};
  h.ctx = ref;
  h.now_millis = clock ? editor_now : nullptr;
  h.on_change = editor_changed;
  h.on_selection = editor_selected;
  std::u16string s = chars(e, text);
  jlong refs[1] = {handle(ref)};
  e->SetLongArrayRegion(ref_out, 0, 1, refs);
  return handle(cp_editor_new(&h, units_of(s), count_of(s)));
}

FN(editorFree)(JNIEnv *e, jclass, jlong editor, jlong ref) -> void {
  cp_editor_free(ed(editor));
  auto *r = ptr<EditorRef>(ref);
  e->DeleteGlobalRef(r->host);
  delete r;
}

FN(lockShared)(JNIEnv *, jclass, jlong editor) -> void { cp_editor_lock_shared(ed(editor)); }
FN(unlockShared)(JNIEnv *, jclass, jlong editor) -> void { cp_editor_unlock_shared(ed(editor)); }
FN(docLength)(JNIEnv *, jclass, jlong editor) -> jint { return static_cast<jint>(cp_doc_length(ed(editor))); }
FN(docRevision)(JNIEnv *, jclass, jlong editor) -> jint { return cp_doc_revision(ed(editor)); }
FN(docLineCount)(JNIEnv *, jclass, jlong editor) -> jint { return cp_doc_line_count(ed(editor)); }

FN(docLineStart)(JNIEnv *, jclass, jlong editor, jint line) -> jint {
  return static_cast<jint>(cp_doc_line_start(ed(editor), line));
}

FN(docLineEnd)(JNIEnv *, jclass, jlong editor, jint line) -> jint {
  return static_cast<jint>(cp_doc_line_end(ed(editor), line));
}

FN(docLineAt)(JNIEnv *, jclass, jlong editor, jint offset) -> jint { return cp_doc_line_at(ed(editor), at(offset)); }

FN(docUnitAt)(JNIEnv *, jclass, jlong editor, jint offset) -> jchar {
  return static_cast<jchar>(cp_doc_unit_at(ed(editor), at(offset)));
}

FN(docText)(JNIEnv *e, jclass, jlong editor, jint start, jint end) -> jstring {
  return copy_text(e, ed(editor), at(start), at(end));
}

FN(docPosition)(JNIEnv *, jclass, jlong editor, jint offset) -> jlong {
  cp_point p = cp_doc_position(ed(editor), at(offset));
  return (static_cast<jlong>(p.line) << 32) | static_cast<uint32_t>(p.column);
}

FN(docOffset)(JNIEnv *, jclass, jlong editor, jint line, jint column) -> jint {
  return static_cast<jint>(cp_doc_offset(ed(editor), line, column));
}

// start in the high 32 bits, end in the low ones.
FN(docWordAt)(JNIEnv *, jclass, jlong editor, jint offset) -> jlong {
  uint32_t start = 0;
  uint32_t end = 0;
  cp_doc_word_at(ed(editor), at(offset), &start, &end);
  return static_cast<jlong>(start) << 32 | end;
}

FN(editorSettings)(JNIEnv *, jclass, jlong editor, jint tab, jboolean spaces, jboolean indent, jboolean close)
    -> void {
  cp_settings s{tab, spaces ? 1 : 0, indent ? 1 : 0, close ? 1 : 0};
  cp_editor_set_settings(ed(editor), &s);
}

FN(editorReplace)(JNIEnv *e, jclass, jlong editor, jint start, jint end, jstring text, jint origin, jboolean typing,
                  jboolean caret_after) -> void {
  std::u16string s = chars(e, text);
  cp_editor_replace(ed(editor), at(start), at(end), units_of(s), count_of(s), origin, typing ? 1 : 0, caret_after ? 1 : 0);
}

FN(editorSetText)(JNIEnv *e, jclass, jlong editor, jstring text, jboolean keep_history) -> void {
  std::u16string s = chars(e, text);
  cp_editor_set_text(ed(editor), units_of(s), count_of(s), keep_history ? 1 : 0);
}

FN(editorInsert)(JNIEnv *e, jclass, jlong editor, jstring text, jint origin) -> void {
  std::u16string s = chars(e, text);
  cp_editor_insert(ed(editor), units_of(s), count_of(s), origin);
}

FN(editorType)(JNIEnv *e, jclass, jlong editor, jstring text) -> void {
  std::u16string s = chars(e, text);
  cp_editor_type(ed(editor), units_of(s), count_of(s));
}

FN(editorIndentStats)(JNIEnv *e, jclass, jlong editor) -> jlongArray {
  cp_indent_stats stats{};
  cp_editor_indent_stats(ptr<cp_editor>(editor), &stats);
  jlong values[] = {stats.parses, stats.overruns, stats.answers, stats.fallbacks, stats.micros};
  jlongArray out = e->NewLongArray(5);
  if (out) e->SetLongArrayRegion(out, 0, 5, values);
  return out;
}

FN(editorCommand)(JNIEnv *, jclass, jlong editor, jint command) -> jboolean {
  return cp_editor_command(ed(editor), command) != 0;
}

FN(editorSetSelection)(JNIEnv *, jclass, jlong editor, jint anchor, jint head) -> void {
  cp_editor_set_selection(ed(editor), anchor, head);
}

FN(editorMove)(JNIEnv *, jclass, jlong editor, jint unit, jboolean forward, jboolean extend) -> void {
  cp_editor_move(ed(editor), unit, forward ? 1 : 0, extend ? 1 : 0);
}

FN(editorSelectWordAt)(JNIEnv *, jclass, jlong editor, jint offset) -> void {
  cp_editor_select_word_at(ed(editor), at(offset));
}

FN(editorDeletesPair)(JNIEnv *, jclass, jlong editor, jint caret) -> jboolean {
  return cp_editor_deletes_pair(ed(editor), at(caret)) != 0;
}

FN(editorBeginGroup)(JNIEnv *, jclass, jlong editor) -> void { cp_editor_begin_group(ed(editor)); }
FN(editorEndGroup)(JNIEnv *, jclass, jlong editor) -> void { cp_editor_end_group(ed(editor)); }

FN(editorSelectionDirty)(JNIEnv *, jclass, jlong editor) -> jboolean {
  return cp_editor_selection_dirty(ed(editor)) != 0;
}

FN(editorSetSelectionDirty)(JNIEnv *, jclass, jlong editor, jboolean dirty) -> void {
  cp_editor_set_selection_dirty(ed(editor), dirty ? 1 : 0);
}

FN(editorSelection)(JNIEnv *, jclass, jlong editor) -> jlong { return cp_editor_selection(ed(editor)); }
FN(editorHistory)(JNIEnv *, jclass, jlong editor) -> jint { return cp_editor_history(ed(editor)); }

FN(editorBracketMatch)(JNIEnv *e, jclass, jlong editor, jlong snapshot, jint caret, jintArray out) -> jboolean {
  int32_t pair[2] = {0, 0};
  if (cp_editor_bracket_match(ed(editor), ptr<cp_snapshot>(snapshot), at(caret), pair) == 0) return JNI_FALSE;
  e->SetIntArrayRegion(out, 0, 2, reinterpret_cast<const jint *>(pair));
  return JNI_TRUE;
}

// items: kind, a, b, payload per decoration.
FN(editorSetDecorations)(JNIEnv *e, jclass, jlong editor, jintArray items, jint revision) -> jboolean {
  jsize n = e->GetArrayLength(items);
  std::vector<cp_decoration> list(static_cast<size_t>(n / 4));
  if (!list.empty()) e->GetIntArrayRegion(items, 0, n / 4 * 4, reinterpret_cast<jint *>(list.data()));
  return cp_editor_set_decorations(ed(editor), list.data(), static_cast<uint32_t>(list.size()), revision) != 0;
}

FN(editorDecorations)(JNIEnv *e, jclass, jlong editor) -> jintArray {
  uint32_t n = cp_editor_decorations(ed(editor), nullptr, 0);
  std::vector<cp_decoration> list(n);
  if (n > 0) cp_editor_decorations(ed(editor), list.data(), n);
  return int_array(e, reinterpret_cast<const int32_t *>(list.data()), n * 4);
}

FN(editorDecorationsVersion)(JNIEnv *, jclass, jlong editor) -> jint {
  return cp_editor_decorations_version(ed(editor));
}

FN(editorAttach)(JNIEnv *, jclass, jlong editor, jlong engine) -> void {
  cp_editor_attach(ed(editor), ptr<cp_engine>(engine));
}

FN(editorSetSearch)(JNIEnv *e, jclass, jlong editor, jstring query, jint flags, jobjectArray error) -> jboolean {
  std::u16string q = chars(e, query);
  char message[512] = {0};
  if (cp_editor_set_search(ed(editor), units_of(q), count_of(q), flags, message, sizeof(message)) != 0) return JNI_TRUE;
  jstring m = java_string(e, message);
  if (m == nullptr) return JNI_FALSE;
  e->SetObjectArrayElement(error, 0, m);
  e->DeleteLocalRef(m);
  return JNI_FALSE;
}

FN(editorClearSearch)(JNIEnv *, jclass, jlong editor) -> void { cp_editor_clear_search(ed(editor)); }

FN(editorSearchActive)(JNIEnv *, jclass, jlong editor) -> jboolean {
  return cp_editor_search_active(ed(editor)) != 0;
}

FN(editorSearchStale)(JNIEnv *, jclass, jlong editor) -> jboolean { return cp_editor_search_stale(ed(editor)) != 0; }
FN(editorMatchCount)(JNIEnv *, jclass, jlong editor) -> jint { return cp_editor_match_count(ed(editor)); }
FN(editorMatchLimited)(JNIEnv *, jclass, jlong editor) -> jboolean { return cp_editor_match_limited(ed(editor)) != 0; }

FN(editorMatches)(JNIEnv *e, jclass, jlong editor) -> jintArray {
  uint32_t n = cp_editor_matches(ed(editor), nullptr, 0);
  std::vector<int32_t> out(n);
  if (n > 0) cp_editor_matches(ed(editor), out.data(), n);
  return int_array(e, out.data(), n);
}

FN(editorFind)(JNIEnv *e, jclass, jlong editor, jboolean forward, jintArray out) -> jboolean {
  int32_t hit[2] = {0, 0};
  if (cp_editor_find(ed(editor), forward ? 1 : 0, &hit[0], &hit[1]) == 0) return JNI_FALSE;
  e->SetIntArrayRegion(out, 0, 2, reinterpret_cast<const jint *>(hit));
  return JNI_TRUE;
}

FN(editorReplaceCurrent)(JNIEnv *e, jclass, jlong editor, jstring text) -> jboolean {
  std::u16string s = chars(e, text);
  return cp_editor_replace_current(ed(editor), units_of(s), count_of(s)) != 0;
}

FN(editorReplaceAll)(JNIEnv *e, jclass, jlong editor, jstring text) -> jint {
  std::u16string s = chars(e, text);
  return cp_editor_replace_all(ed(editor), units_of(s), count_of(s));
}

FN(editorAcceptMatches)(JNIEnv *e, jclass, jlong editor, jint revision, jintArray pairs, jboolean limited)
    -> jboolean {
  jsize n = e->GetArrayLength(pairs);
  std::vector<int32_t> in(static_cast<size_t>(n));
  if (n > 0) e->GetIntArrayRegion(pairs, 0, n, reinterpret_cast<jint *>(in.data()));
  return cp_editor_accept_matches(ed(editor), revision, in.data(), static_cast<uint32_t>(n), limited ? 1 : 0) != 0;
}

FN(editorSearchQuery)(JNIEnv *, jclass, jlong editor) -> jlong { return handle(cp_editor_search_query(ed(editor))); }
FN(searchRelease)(JNIEnv *, jclass, jlong search) -> void { cp_search_release(ptr<cp_search>(search)); }
FN(editorText)(JNIEnv *, jclass, jlong editor) -> jlong { return handle(cp_editor_text(ed(editor))); }
FN(textRelease)(JNIEnv *, jclass, jlong text) -> void { cp_text_release(ptr<cp_text>(text)); }

// A worker call that can scan for long, so the matches go through a native buffer instead of a critical array.
// scan holds next, limited and budget_ms, and gets next and limited back.
FN(searchFind)(JNIEnv *e, jclass, jlong search, jlong text, jintArray scan, jintArray out) -> jint {
  jint state[3];
  e->GetIntArrayRegion(scan, 0, 3, state);
  cp_search_scan s{state[0], state[1], static_cast<uint32_t>(state[2])};
  jsize cap = e->GetArrayLength(out);
  std::vector<int32_t> buffer(static_cast<size_t>(cap));
  int32_t n = cp_search_find(ptr<cp_search>(search), ptr<cp_text>(text), &s, buffer.data(), static_cast<uint32_t>(cap));
  if (n > 0) e->SetIntArrayRegion(out, 0, n, reinterpret_cast<const jint *>(buffer.data()));
  state[0] = s.next;
  state[1] = s.limited;
  e->SetIntArrayRegion(scan, 0, 2, state);
  return n;
}

// Main thread, once per draw. No Kotlin runs inside, so the arrays stay critical. The first pair_count (line,
// revision) pairs of pairs are read. text_len[0] gets the units needed.
FN(editorFrame)(JNIEnv *e, jclass, jlong editor, jlong layout, jlong snapshot, jint applied, jboolean use_changed,
                jintArray pairs, jint pair_count, jintArray out, jcharArray text, jintArray text_len) -> jint {
  auto count = static_cast<uint32_t>(std::max(0, std::min(pair_count, e->GetArrayLength(pairs) / 2)));
  jsize cap = e->GetArrayLength(out);
  jsize text_cap = e->GetArrayLength(text);
  uint32_t units = 0;
  auto *p = static_cast<jint *>(e->GetPrimitiveArrayCritical(pairs, nullptr));
  auto *o = static_cast<jint *>(e->GetPrimitiveArrayCritical(out, nullptr));
  auto *t = static_cast<jchar *>(e->GetPrimitiveArrayCritical(text, nullptr));
  uint32_t needed = cp_editor_frame(ed(editor), ptr<cp_layout>(layout), ptr<cp_snapshot>(snapshot), applied,
                                    use_changed ? 1 : 0, reinterpret_cast<const int32_t *>(p), count,
                                    reinterpret_cast<int32_t *>(o), static_cast<uint32_t>(cap),
                                    reinterpret_cast<cp_unit *>(t), static_cast<uint32_t>(text_cap), &units);
  e->ReleasePrimitiveArrayCritical(text, t, 0);
  e->ReleasePrimitiveArrayCritical(out, o, 0);
  e->ReleasePrimitiveArrayCritical(pairs, p, JNI_ABORT);
  auto length = static_cast<jint>(units);
  e->SetIntArrayRegion(text_len, 0, 1, &length);
  return static_cast<jint>(needed);
}

// The suggestion list. Main thread only. Its state crosses as the 11 ints of cp_completion_state, in its field order.
static_assert(sizeof(cp_completion_state) == 11 * sizeof(int32_t), "cp_completion_state is 11 packed ints");

namespace {

// The list reads the clock, and a test clock that throws leaves its exception for the external call.
void put(JNIEnv *e, jintArray out, const cp_completion_state &s) {
  if (!e->ExceptionCheck()) e->SetIntArrayRegion(out, 0, 11, reinterpret_cast<const jint *>(&s));
}

}  // namespace

FN(completionConfigure)(JNIEnv *e, jclass, jlong editor, jboolean enabled, jboolean built_in, jboolean provider,
                        jint min_length, jstring signs) -> void {
  std::u16string s = chars(e, signs);
  cp_completion_config config{enabled ? 1 : 0, built_in ? 1 : 0, provider ? 1 : 0, min_length};
  cp_completion_configure(ed(editor), &config, units_of(s), count_of(s));
}

FN(completionSync)(JNIEnv *e, jclass, jlong editor, jlong snapshot, jint flags, jintArray out) -> void {
  cp_completion_state state{};
  cp_completion_sync(ed(editor), ptr<cp_snapshot>(snapshot), flags, &state);
  put(e, out, state);
}

FN(completionShow)(JNIEnv *e, jclass, jlong editor, jlong snapshot, jint flags, jintArray out) -> void {
  cp_completion_state state{};
  cp_completion_show(ed(editor), ptr<cp_snapshot>(snapshot), flags, &state);
  put(e, out, state);
}

FN(completionHide)(JNIEnv *, jclass, jlong editor) -> void { cp_completion_hide(ed(editor)); }

FN(completionSelect)(JNIEnv *, jclass, jlong editor, jint index) -> void { cp_completion_select(ed(editor), index); }

FN(completionKey)(JNIEnv *, jclass, jlong editor, jint key, jint flags) -> jint {
  return cp_completion_key(ed(editor), key, flags);
}

FN(completionAccept)(JNIEnv *, jclass, jlong editor, jint id) -> jboolean {
  return cp_completion_accept(ed(editor), id) != 0;
}

// Returns the ints needed and sets text_len[0] to the units needed. Nothing is written unless both fit.
FN(completionRows)(JNIEnv *e, jclass, jlong editor, jint first, jint count, jintArray out, jcharArray text,
                   jintArray text_len) -> jint {
  std::vector<int32_t> ints(static_cast<size_t>(e->GetArrayLength(out)));
  std::vector<cp_unit> units(static_cast<size_t>(e->GetArrayLength(text)));
  uint32_t length = 0;
  uint32_t needed = cp_completion_rows(ed(editor), first, count, ints.data(), static_cast<uint32_t>(ints.size()),
                                       units.data(), static_cast<uint32_t>(units.size()), &length);
  if (needed <= ints.size() && length <= units.size()) {
    e->SetIntArrayRegion(out, 0, static_cast<jsize>(needed), reinterpret_cast<const jint *>(ints.data()));
    e->SetCharArrayRegion(text, 0, static_cast<jsize>(length), reinterpret_cast<const jchar *>(units.data()));
  }
  auto written = static_cast<jint>(length);
  e->SetIntArrayRegion(text_len, 0, 1, &written);
  return static_cast<jint>(needed);
}

// out gets the 7 ints of cp_completion_request, language[0] the handle of the language at the caret or 0.
FN(completionRequest)(JNIEnv *e, jclass, jlong editor, jint id, jintArray out, jlongArray language) -> jboolean {
  int32_t request[7] = {0};
  const cp_language *at_caret = nullptr;
  if (cp_completion_request(ed(editor), id, request, &at_caret) == 0) return JNI_FALSE;
  jlong found = handle(at_caret);
  e->SetIntArrayRegion(out, 0, 7, reinterpret_cast<const jint *>(request));
  e->SetLongArrayRegion(language, 0, 1, &found);
  return JNI_TRUE;
}

// The items are copied, not pinned, since the list reads the clock while it takes them.
FN(completionAnswer)(JNIEnv *e, jclass, jlong editor, jint id, jintArray items, jstring text, jboolean incomplete)
    -> jboolean {
  jsize n = e->GetArrayLength(items);
  std::vector<int32_t> in(static_cast<size_t>(n));
  if (n > 0) e->GetIntArrayRegion(items, 0, n, reinterpret_cast<jint *>(in.data()));
  std::u16string s = chars(e, text);
  return cp_completion_answer(ed(editor), id, in.data(), static_cast<uint32_t>(n), units_of(s), count_of(s),
                              incomplete ? 1 : 0) != 0;
}

// space is the 11 lengths of cp_completion_box_in in field order, place x, y, width and height, counts side and rows.
FN(completionFitBox)(JNIEnv *e, jclass, jdoubleArray space, jint rows, jint side, jdoubleArray place, jintArray counts)
    -> void {
  jdouble s[11] = {0};
  e->GetDoubleArrayRegion(space, 0, 11, s);
  if (e->ExceptionCheck()) return;
  cp_completion_box_in in{s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7], s[8], s[9], s[10], rows, side};
  cp_completion_box box{};
  cp_completion_fit_box(&in, &box);
  const jdouble lengths[4] = {box.x, box.y, box.width, box.height};
  const jint numbers[2] = {box.side, box.rows};
  e->SetDoubleArrayRegion(place, 0, 4, lengths);
  if (!e->ExceptionCheck()) e->SetIntArrayRegion(counts, 0, 2, numbers);
}

// The stops of an accepted suggestion. Main thread only. Their state crosses as the 6 ints of cp_snippet.
static_assert(sizeof(cp_snippet) == 6 * sizeof(int32_t), "cp_snippet is 6 packed ints");

FN(snippetState)(JNIEnv *e, jclass, jlong editor, jintArray out) -> void {
  cp_snippet state{};
  cp_snippet_state(ed(editor), &state);
  e->SetIntArrayRegion(out, 0, 6, reinterpret_cast<const jint *>(&state));
}

FN(snippetMove)(JNIEnv *, jclass, jlong editor, jboolean forward) -> jboolean {
  return cp_snippet_move(ed(editor), forward ? 1 : 0) != 0;
}

FN(snippetEnd)(JNIEnv *, jclass, jlong editor) -> void { cp_snippet_end(ed(editor)); }

FN(snippetRanges)(JNIEnv *e, jclass, jlong editor) -> jintArray {
  std::vector<int32_t> ints(cp_snippet_ranges(ed(editor), nullptr, 0));
  auto count = static_cast<jsize>(ints.size());
  cp_snippet_ranges(ed(editor), ints.data(), static_cast<uint32_t>(ints.size()));
  jintArray out = e->NewIntArray(count);
  if (out != nullptr) e->SetIntArrayRegion(out, 0, count, reinterpret_cast<const jint *>(ints.data()));
  return out;
}

// The layout. Main thread only. Geometry crosses as the 17 ints of cp_geometry, in its field order.
static_assert(sizeof(cp_geometry) == 17 * sizeof(int32_t), "cp_geometry is 17 packed ints");
static_assert(sizeof(cp_layout_config) == 10 * sizeof(int32_t), "cp_layout_config is 10 packed ints");

namespace {

cp_layout *lay(jlong v) { return ptr<cp_layout>(v); }

void put(JNIEnv *e, jintArray out, const cp_geometry &g) {
  if (out != nullptr) e->SetIntArrayRegion(out, 0, 17, reinterpret_cast<const jint *>(&g));
}

}  // namespace

FN(layoutNew)(JNIEnv *, jclass) -> jlong { return reinterpret_cast<jlong>(cp_layout_new()); }
FN(layoutFree)(JNIEnv *, jclass, jlong layout) -> void { cp_layout_free(lay(layout)); }

FN(editorAttachLayout)(JNIEnv *, jclass, jlong editor, jlong layout) -> void {
  cp_editor_attach_layout(ed(editor), layout != 0 ? lay(layout) : nullptr);
}

FN(layoutConfigure)(JNIEnv *e, jclass, jlong layout, jintArray config) -> jboolean {
  cp_layout_config c;
  e->GetIntArrayRegion(config, 0, 10, reinterpret_cast<jint *>(&c));
  return cp_layout_configure(lay(layout), &c) != 0;
}

FN(layoutGeometry)(JNIEnv *e, jclass, jlong layout, jintArray out) -> void {
  cp_geometry g;
  cp_layout_geometry(lay(layout), &g);
  put(e, out, g);
}

FN(layoutScrollTo)(JNIEnv *e, jclass, jlong layout, jint x, jint y, jintArray out) -> jint {
  cp_geometry g;
  int32_t axes = cp_layout_scroll_to(lay(layout), x, y, &g);
  put(e, out, g);
  return axes;
}

FN(layoutReveal)(JNIEnv *e, jclass, jlong layout, jint left, jint top, jint right, jint bottom, jintArray out)
    -> jboolean {
  cp_geometry g;
  int32_t moved = cp_layout_reveal(lay(layout), left, top, right, bottom, &g);
  put(e, out, g);
  return moved != 0;
}

FN(pageRevealDelta)(JNIEnv *, jclass, jint row_top, jint row_bottom, jint visible_top, jint visible_bottom,
                    jint keyboard_top, jint offset, jint range_up, jint range_down) -> jint {
  return cp_page_reveal_delta(row_top, row_bottom, visible_top, visible_bottom, keyboard_top, offset, range_up,
                              range_down);
}

// The draw's measure call. The first line_count (line, rows, width) triples of lines are applied. tops_rows may be
// short, then it gets nothing and the return says how many ints it needs.
FN(layoutMeasure)(JNIEnv *e, jclass, jlong layout, jintArray lines, jint line_count, jint first, jint last,
                  jintArray geometry, jintArray tops_rows) -> jint {
  auto count = static_cast<uint32_t>(std::max(0, std::min(line_count, e->GetArrayLength(lines) / 3)));
  jsize cap = e->GetArrayLength(tops_rows);
  cp_geometry g;
  auto *p = static_cast<jint *>(e->GetPrimitiveArrayCritical(lines, nullptr));
  auto *o = static_cast<jint *>(e->GetPrimitiveArrayCritical(tops_rows, nullptr));
  uint32_t needed = cp_layout_measure(lay(layout), reinterpret_cast<const int32_t *>(p), count, first, last, &g,
                                      reinterpret_cast<int32_t *>(o), static_cast<uint32_t>(cap));
  e->ReleasePrimitiveArrayCritical(tops_rows, o, 0);
  e->ReleasePrimitiveArrayCritical(lines, p, JNI_ABORT);
  put(e, geometry, g);
  return static_cast<jint>(needed);
}

FN(layoutRows)(JNIEnv *, jclass, jlong layout, jint line) -> jint { return cp_layout_rows(lay(layout), line); }
FN(layoutGapRows)(JNIEnv *, jclass, jlong layout, jint line) -> jint { return cp_layout_gap_rows(lay(layout), line); }
FN(layoutRowStart)(JNIEnv *, jclass, jlong layout, jint line) -> jint {
  return cp_layout_row_start(lay(layout), line);
}
FN(layoutLineAtRow)(JNIEnv *, jclass, jlong layout, jint row) -> jint {
  return cp_layout_line_at_row(lay(layout), row);
}
FN(layoutIsGapRow)(JNIEnv *, jclass, jlong layout, jint row) -> jboolean {
  return cp_layout_is_gap_row(lay(layout), row) != 0;
}
FN(layoutRowTop)(JNIEnv *, jclass, jlong layout, jint row) -> jint { return cp_layout_row_top(lay(layout), row); }
FN(layoutLineTop)(JNIEnv *, jclass, jlong layout, jint line) -> jint { return cp_layout_line_top(lay(layout), line); }
FN(layoutRowAt)(JNIEnv *, jclass, jlong layout, jint y) -> jint { return cp_layout_row_at(lay(layout), y); }

FN(layoutAnchor)(JNIEnv *e, jclass, jlong layout, jintArray out) -> void {
  int32_t anchor[2] = {0, 0};
  cp_layout_anchor(lay(layout), &anchor[0], &anchor[1]);
  e->SetIntArrayRegion(out, 0, 2, reinterpret_cast<const jint *>(anchor));
}

FN(layoutRestore)(JNIEnv *, jclass, jlong layout, jint line, jint offset) -> jboolean {
  return cp_layout_restore(lay(layout), line, offset) != 0;
}

FN(layoutResetRows)(JNIEnv *, jclass, jlong layout) -> void { cp_layout_reset_rows(lay(layout)); }

#ifdef CODEPAD_TEST_HOOKS
extern "C" JNIEXPORT void JNICALL Java_me_sectiontn_codepad_syntax_HostHooks_setIndentCap(JNIEnv *, jclass, jlong micros) {
  cp_test_set_indent_cap(micros);
}
#endif
