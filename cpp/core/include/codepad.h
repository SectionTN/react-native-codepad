// The CodePad core's C API, shared by the Android JNI binding, the iOS Swift binding and later WASM.
// Offsets and lengths are UTF-16 code units. Ranges are half open. Lines and columns start at 0.
#ifndef CODEPAD_H
#define CODEPAD_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifdef __EMSCRIPTEN__
// The web build calls the core from JS, so every entry point is exported.
#define CP_API __attribute__((used, visibility("default")))
#else
// Empty on purpose: only bindings linked into the same library call the core, so nothing is exported.
#define CP_API
#endif

typedef uint16_t cp_unit;

typedef struct cp_language cp_language;
typedef struct cp_engine cp_engine;
typedef struct cp_snapshot cp_snapshot;

// The platform side of an engine. Every function runs with ctx.
// schedule runs work later on one serial worker off the main thread, and is a no-op once that worker is shut down.
// post_main runs work later on the main thread. resolve returns a language for an injection id, or NULL, on the worker.
typedef struct cp_host {
  void *ctx;
  void (*schedule)(void *ctx, void (*work)(void *), void *arg);
  void (*post_main)(void *ctx, void (*work)(void *), void *arg);
  int64_t (*now_micros)(void *ctx);
  const cp_language *(*resolve)(void *ctx, const char *id);
  // Main thread, may be NULL: a problem the developer should read, such as an indents query that does not compile.
  void (*warn)(void *ctx, const char *message);
} cp_host;

typedef struct {
  int32_t line;
  int32_t column;
} cp_point;

// Languages. A loaded language lives as long as the process. Queries are UTF-8 bytes.
CP_API int32_t cp_abi_min(void);
CP_API int32_t cp_abi_max(void);
enum {
  CP_QUERY_HIGHLIGHTS,
  CP_QUERY_INJECTIONS,
  CP_QUERY_INDENTS,
  CP_QUERY_INDENT_TRIGGERS,
  CP_QUERY_COMPLETIONS
};
// One query text in UTF-8. Trigger text holds one token per line, completions text what completions.txt does.
typedef struct {
  int32_t kind;
  const char *text;
  uint32_t length;
} cp_query;
// NULL on failure, with a message naming the language. A broken injections query leaves the language without it and
// writes its message too. The indents query and the words are kept and read later. Unknown kinds are ignored.
CP_API cp_language *cp_language_load(const char *id, const void *ts_language, const cp_query *queries,
                                     uint32_t count, char *error, uint32_t error_cap);
CP_API const char *cp_language_id(const cp_language *language);

// An immutable view of a document's text, cheap to take and safe to read from any thread.
typedef struct cp_text cp_text;
// Returns a new handle on the same text, which the caller releases.
CP_API cp_text *cp_text_retain(const cp_text *text);
CP_API void cp_text_release(cp_text *text);
CP_API uint32_t cp_text_length(const cp_text *text);
// Copies [start, end), clamped to the text, and returns its full length.
CP_API uint32_t cp_text_copy(const cp_text *text, uint32_t start, uint32_t end, cp_unit *out, uint32_t cap);

// One editor: the document and, later, everything that edits it. Only the main thread writes to it.
typedef struct cp_editor cp_editor;
typedef struct {
  int32_t start;
  int32_t removed_len;
  int32_t inserted_len;
  int32_t revision;
} cp_change;

// Callbacks may be NULL. Both run on the writing thread after the document lock is released.
typedef struct cp_editor_host {
  void *ctx;
  int64_t (*now_millis)(void *ctx);
  // removed and inserted are valid during the call only.
  void (*on_change)(void *ctx, const cp_change *change, const cp_unit *removed, const cp_unit *inserted,
                    int32_t origin);
  void (*on_selection)(void *ctx, int32_t anchor, int32_t head);
} cp_editor_host;

// \r\n and a lone \r in text become \n.
CP_API cp_editor *cp_editor_new(const cp_editor_host *host, const cp_unit *text, uint32_t length);
// Never from inside a callback of the same editor.
CP_API void cp_editor_free(cp_editor *editor);

// The reads below run on the main thread, or on any thread between these two calls.
CP_API void cp_editor_lock_shared(cp_editor *editor);
CP_API void cp_editor_unlock_shared(cp_editor *editor);
CP_API uint32_t cp_doc_length(const cp_editor *editor);
CP_API int32_t cp_doc_revision(const cp_editor *editor);
CP_API int32_t cp_doc_line_count(const cp_editor *editor);
// Clamped to [0, line_count]. line_count gives length + 1, so starts are uniform prefix sums.
CP_API uint32_t cp_doc_line_start(const cp_editor *editor, int32_t line);
CP_API uint32_t cp_doc_line_end(const cp_editor *editor, int32_t line);
CP_API int32_t cp_doc_line_at(const cp_editor *editor, uint32_t offset);
// A line end, and any offset at or past the length, reads as \n.
CP_API cp_unit cp_doc_unit_at(const cp_editor *editor, uint32_t offset);
// Copies [start, end), clamped and ordered, and returns its full length.
CP_API uint32_t cp_doc_copy(const cp_editor *editor, uint32_t start, uint32_t end, cp_unit *out, uint32_t cap);
CP_API cp_point cp_doc_position(const cp_editor *editor, uint32_t offset);
CP_API uint32_t cp_doc_offset(const cp_editor *editor, int32_t line, int32_t column);
// The grapheme boundary after offset, or before it when forward is 0. A line break is a grapheme of its own.
CP_API uint32_t cp_doc_grapheme(const cp_editor *editor, uint32_t offset, int32_t forward);
// The word cp_editor_select_word_at selects at offset, without moving the selection.
CP_API void cp_doc_word_at(const cp_editor *editor, uint32_t offset, uint32_t *start, uint32_t *end);
// The current text, retained for the caller.
CP_API cp_text *cp_editor_text(cp_editor *editor);

// Editing, on the main thread unless marked. Text is normalized like cp_editor_new's. An edit with the origin UNDO or
// REDO is in no undo step. In a linked stop of a snippet it ends the snippet.
enum { CP_ORIGIN_INPUT, CP_ORIGIN_API, CP_ORIGIN_UNDO, CP_ORIGIN_REDO };
enum { CP_MOVE_CHAR, CP_MOVE_WORD, CP_MOVE_LINE_START, CP_MOVE_LINE_END, CP_MOVE_DOC_START, CP_MOVE_DOC_END };
enum {
  CP_CMD_NEWLINE,
  CP_CMD_TAB,
  CP_CMD_SHIFT_TAB,
  CP_CMD_INDENT,
  CP_CMD_OUTDENT,
  CP_CMD_BACKSPACE,
  CP_CMD_DELETE,
  CP_CMD_UNDO,
  CP_CMD_REDO,
  CP_CMD_SELECT_ALL
};
typedef struct {
  int32_t tab_size;
  int32_t insert_spaces;
  int32_t auto_indent;
  int32_t auto_close;
} cp_settings;
// Underline: a start, b end. Gap: a line, b rows. Line background: a line. payload is the platform's index.
enum { CP_DECORATION_UNDERLINE, CP_DECORATION_GAP, CP_DECORATION_LINE_BACKGROUND };
typedef struct {
  int32_t kind;
  int32_t a;
  int32_t b;
  int32_t payload;
} cp_decoration;

CP_API void cp_editor_set_settings(cp_editor *editor, const cp_settings *settings);
// typing marks single key input that may coalesce in the history. caret_after puts a collapsed caret after
// the inserted text instead of mapping the selection through the edit.
CP_API void cp_editor_replace(cp_editor *editor, uint32_t start, uint32_t end, const cp_unit *text, uint32_t length,
                              int32_t origin, int32_t typing, int32_t caret_after);
CP_API void cp_editor_set_text(cp_editor *editor, const cp_unit *text, uint32_t length, int32_t keep_history);
// Replaces the selection and leaves the caret after the text.
CP_API void cp_editor_insert(cp_editor *editor, const cp_unit *text, uint32_t length, int32_t origin);
// One code point at a time, through auto close and auto indent.
CP_API void cp_editor_type(cp_editor *editor, const cp_unit *text, uint32_t length);
// Returns 1 when undo or redo did something.
CP_API int32_t cp_editor_command(cp_editor *editor, int32_t command);
CP_API void cp_editor_set_selection(cp_editor *editor, int32_t anchor, int32_t head);
CP_API void cp_editor_move(cp_editor *editor, int32_t unit, int32_t forward, int32_t extend);
CP_API void cp_editor_select_word_at(cp_editor *editor, uint32_t offset);
// 1 when a backspace at caret sits between an empty pair the auto closer removes together.
CP_API int32_t cp_editor_deletes_pair(const cp_editor *editor, uint32_t caret);
// Several edits as one undo step. Groups nest. With the caret in a later one of a snippet's linked stops, the copies in
// front of it wait for the end of the outermost group. So the end can edit the text, move the selection and run
// callbacks.
CP_API void cp_editor_begin_group(cp_editor *editor);
CP_API void cp_editor_end_group(cp_editor *editor);
// 1 when the selection moved for a reason other than an edit, so the next typed unit starts a new undo step.
CP_API int32_t cp_editor_selection_dirty(const cp_editor *editor);
CP_API void cp_editor_set_selection_dirty(cp_editor *editor, int32_t dirty);
// Any thread: anchor in the high 32 bits, head in the low ones.
CP_API int64_t cp_editor_selection(const cp_editor *editor);
// Any thread: bit 0 can undo, bit 1 can redo.
CP_API int32_t cp_editor_history(const cp_editor *editor);
// Since the editor was made: the parses that caught the tree up with the text, the ones over their cap, the lines the
// grammar indented, the ones left to the copied indent, and the time in those parses.
typedef struct {
  int32_t parses;
  int32_t overruns;
  int32_t answers;
  int32_t fallbacks;
  int64_t micros;
} cp_indent_stats;
CP_API void cp_editor_indent_stats(const cp_editor *editor, cp_indent_stats *out);
// The bracket at caret and its partner, 1 when found. snapshot NULL or at another revision than the
// document: every bracket counts. Otherwise brackets in strings and comments are skipped.
CP_API int32_t cp_editor_bracket_match(const cp_editor *editor, const cp_snapshot *snapshot, uint32_t caret,
                                       int32_t out[2]);
// Main thread. The engine parses the editor's current text, then every later edit, reading the document's own
// chunks with no copy. NULL detaches. A snapshot parsed before the latest attach never reaches on_snapshot.
CP_API void cp_editor_attach(cp_editor *editor, cp_engine *engine);
// revision is the document revision the items were computed for, below zero for the current one. Returns 0
// when the edits since then are no longer known, which keeps the current set.
CP_API int32_t cp_editor_set_decorations(cp_editor *editor, const cp_decoration *items, uint32_t count,
                                         int32_t revision);
// Copies up to cap items and returns the count.
CP_API uint32_t cp_editor_decorations(const cp_editor *editor, cp_decoration *out, uint32_t cap);
// Moves whenever the decorations change.
CP_API int32_t cp_editor_decorations_version(const cp_editor *editor);

// The layout of one view: rows per line, the gaps under lines, the scroll and the view metrics, in the platform's
// integer view units. Main thread only. The platform's scroller stays the authority. The layout keeps a clamped copy.
typedef struct cp_layout cp_layout;
typedef struct {
  int32_t row_height;
  int32_t width;
  int32_t height;
  int32_t inset_top;
  int32_t inset_bottom;
  int32_t inset_left;
  int32_t inset_right;
  int32_t gutter_width;
  int32_t text_padding;
  int32_t wrap;
} cp_layout_config;
// text_left is the view x of layout x 0. first_line and last_line are the visible lines.
typedef struct {
  int32_t scroll_x;
  int32_t scroll_y;
  int32_t max_scroll_x;
  int32_t max_scroll_y;
  int32_t content_width;
  int32_t content_height;
  int32_t first_line;
  int32_t last_line;
  int32_t text_area_left;
  int32_t text_area_width;
  int32_t viewport_height;
  int32_t wrap_width;
  int32_t text_left;
  int32_t total_rows;
  int32_t line_count;
  int32_t row_height;
  int32_t widest_line;
} cp_geometry;
CP_API cp_layout *cp_layout_new(void);
// The layout lives on while an editor still holds it.
CP_API void cp_layout_free(cp_layout *layout);
// Resets the rows to the editor's lines and takes its gaps. Every later edit and gap change of the editor updates
// the rows before the change callback runs. NULL detaches.
CP_API void cp_editor_attach_layout(cp_editor *editor, cp_layout *layout);
// Returns 1 when the text area width changed, which is when line layouts must be rebuilt. The scroll is left as it
// is: follow with cp_layout_scroll_to or cp_layout_restore, which clamp it and say whether it moved.
CP_API int32_t cp_layout_configure(cp_layout *layout, const cp_layout_config *config);
CP_API void cp_layout_geometry(const cp_layout *layout, cp_geometry *out);
// Clamps and applies. Returns 1 when x moved, 2 when y moved, 3 when both did. out may be NULL.
CP_API int32_t cp_layout_scroll_to(cp_layout *layout, int32_t x, int32_t y, cp_geometry *out);
// Scrolls to a rect in layout coordinates with the text padding around it. A rect in view moves nothing, unless a
// newline was just typed. One left of the view shows the line start too when both fit. Returns 1 when it moved.
CP_API int32_t cp_layout_reveal(cp_layout *layout, int32_t left, int32_t top, int32_t right, int32_t bottom,
                                cp_geometry *out);
// The page scroll that brings a caret row inside a scroller's visible band and above a raised keyboard. Positive
// scrolls down. keyboard_top is INT32_MAX when no keyboard is up. offset raises keyboard_top, so it applies only while
// a keyboard is up. A row taller than the band shows its bottom.
CP_API int32_t cp_page_reveal_delta(int32_t row_top, int32_t row_bottom, int32_t visible_top, int32_t visible_bottom,
                                    int32_t keyboard_top, int32_t offset, int32_t range_up, int32_t range_down);
// Applies (line, rows, width) triples in order, as successive measurements would. A width below 0 leaves the line's
// width as it is, and a layout that wraps takes no width. Writes the view tops of first_line..last_line + 1, the text
// rows of first_line..last_line, then (line, view top, rows) for every gap in line order, and returns how many ints
// that needs. A short buffer gets nothing written. A call with first_line <= last_line is the draw's: the content width
// falls to the widest line left and x is clamped to it. Until then the width a line had before an edit still counts.
// first_line > last_line writes the gaps alone.
CP_API uint32_t cp_layout_measure(cp_layout *layout, const int32_t *lines, uint32_t line_count, int32_t first_line,
                                  int32_t last_line, cp_geometry *out, int32_t *tops_rows, uint32_t cap);
// Rows of a line outside the layout are 0.
CP_API int32_t cp_layout_rows(const cp_layout *layout, int32_t line);
CP_API int32_t cp_layout_gap_rows(const cp_layout *layout, int32_t line);
// Clamped to [0, line_count]. line_count gives the total rows.
CP_API int32_t cp_layout_row_start(const cp_layout *layout, int32_t line);
CP_API int32_t cp_layout_line_at_row(const cp_layout *layout, int32_t row);
CP_API int32_t cp_layout_is_gap_row(const cp_layout *layout, int32_t row);
CP_API int32_t cp_layout_row_top(const cp_layout *layout, int32_t row);
CP_API int32_t cp_layout_line_top(const cp_layout *layout, int32_t line);
// The content row under view y, possibly outside the rows.
CP_API int32_t cp_layout_row_at(const cp_layout *layout, int32_t y);
// The top visible line and how far the scroll sits below its top, so a relayout can put it back.
CP_API void cp_layout_anchor(const cp_layout *layout, int32_t *line, int32_t *offset);
// Returns 1 when the scroll moved.
CP_API int32_t cp_layout_restore(cp_layout *layout, int32_t line, int32_t offset);
// Every line back to one row and no width. Gaps stay. The scroll is left as it is, for cp_layout_restore, and the content
// keeps its width until the next draw.
CP_API void cp_layout_reset_rows(cp_layout *layout);

// Search, a PCRE2 regex or plain text, in Unicode mode with any newline ending a line. Empty matches are skipped.
typedef struct cp_search cp_search;
enum { CP_SEARCH_REGEX = 1, CP_SEARCH_CASE = 2, CP_SEARCH_WORD = 4 };
// Returns 0 with PCRE2's message in error when the regex does not compile, which also clears the search.
CP_API int32_t cp_editor_set_search(cp_editor *editor, const cp_unit *query, uint32_t length, int32_t flags,
                                    char *error, uint32_t error_cap);
CP_API void cp_editor_clear_search(cp_editor *editor);
CP_API int32_t cp_editor_search_active(const cp_editor *editor);
// 1 while a query is active and its matches belong to an older revision.
CP_API int32_t cp_editor_search_stale(const cp_editor *editor);
CP_API int32_t cp_editor_match_count(const cp_editor *editor);
// 1 when a match attempt hit PCRE2's match limit, so the matches stop there.
CP_API int32_t cp_editor_match_limited(const cp_editor *editor);
// The matches as start and end pairs, computed on the calling thread when stale. Returns the ints there are.
CP_API uint32_t cp_editor_matches(cp_editor *editor, int32_t *out, uint32_t cap);
// Selects the next match, or the previous one when forward is 0. Returns 0 without a match.
CP_API int32_t cp_editor_find(cp_editor *editor, int32_t forward, int32_t *index, int32_t *total);
CP_API int32_t cp_editor_replace_current(cp_editor *editor, const cp_unit *text, uint32_t length);
// Returns how many matches were replaced, as one undo step.
CP_API int32_t cp_editor_replace_all(cp_editor *editor, const cp_unit *text, uint32_t length);
// Matches computed off the main thread for revision, with the scan's limited flag. count is in ints. Returns 0 when
// the document moved on.
CP_API int32_t cp_editor_accept_matches(cp_editor *editor, int32_t revision, const int32_t *pairs, uint32_t count,
                                       int32_t limited);
// The compiled query, retained for the caller, or NULL without a search.
CP_API cp_search *cp_editor_search_query(cp_editor *editor);
// One scan of a query over a text, carried across cp_search_find calls. Start with next 0, or the offset to scan
// from, and budget_ms as how long one call may run (0 runs to the end).
typedef struct cp_search_scan {
  int32_t next;
  int32_t limited;
  uint32_t budget_ms;
} cp_search_scan;
// Any thread. Writes up to cap / 2 match pairs from scan->next on, returns the ints written and moves next to where
// the next call resumes, or to -1 at the end of the text. limited is set when a match attempt hit PCRE2's match
// limit, which ends the scan. A call stops once its budget is spent, so the caller can check for a cancel.
CP_API int32_t cp_search_find(const cp_search *search, cp_text *text, cp_search_scan *scan, int32_t *out, uint32_t cap);
CP_API void cp_search_release(cp_search *search);

// Suggestions for the word at the caret, on the main thread. The core keeps the list, its order, its highlight and what
// a key does to it. The platform draws it and passes the requests on to the app's provider.
typedef struct {
  int32_t enabled;
  int32_t built_in;    // names in the file and the language's words
  int32_t provider;    // the app answers requests
  int32_t min_length;  // letters before it opens by itself, clamped to 1..20
} cp_completion_config;
// signs holds the provider's trigger characters. A config that differs from the last one closes the list.
CP_API void cp_completion_configure(cp_editor *editor, const cp_completion_config *config, const cp_unit *signs,
                                    uint32_t length);
// TYPED: a keyboard or typeText made the edits since the last sync. ON_SCREEN: the on-screen keyboard is in use.
// SUSPENDED: the keyboard composes text that is no word of the code. STRIP: a list opened now is drawn as a strip.
enum { CP_COMPLETION_TYPED = 1, CP_COMPLETION_ON_SCREEN = 2, CP_COMPLETION_SUSPENDED = 4, CP_COMPLETION_STRIP = 8 };
// While open is 0 only loading, version, request and request_delay say something.
typedef struct {
  int32_t open;
  int32_t by_hand;        // opened by cp_completion_show, which may have no rows
  int32_t loading;        // an answer is still to come, or the parse a list opened by hand waits for
  int32_t strip;
  int32_t count;
  int32_t selected;       // -1: none
  int32_t start;          // the word the list belongs to
  int32_t end;
  int32_t version;        // moves whenever anything above or a row changes
  int32_t request;        // the provider request to send, 0 for none
  int32_t request_delay;  // milliseconds to wait before cp_completion_request
} cp_completion_state;
// Once after each batch of edits, selection moves, and each snapshot, and after any call below that changes the list.
// snapshot is the latest or NULL. With a language a new list waits for the first one that has the start of the word.
CP_API void cp_completion_sync(cp_editor *editor, const cp_snapshot *snapshot, int32_t flags, cp_completion_state *out);
// Opens the list at the caret, on an empty word too. One that is open stays as it is.
CP_API void cp_completion_show(cp_editor *editor, const cp_snapshot *snapshot, int32_t flags, cp_completion_state *out);
// Closed until the next word.
CP_API void cp_completion_hide(cp_editor *editor);
// -1 for no highlight. An index outside the rows is ignored.
CP_API void cp_completion_select(cp_editor *editor, int32_t index);
enum { CP_KEY_UP, CP_KEY_DOWN, CP_KEY_PAGE_UP, CP_KEY_PAGE_DOWN, CP_KEY_TAB, CP_KEY_ENTER, CP_KEY_ESCAPE };
// PASS: the key does what it does without a list. ACCEPT: end the keyboard's word, then cp_completion_accept(-1).
// Enter passes on a highlighted row that is typed in full already, unless the user picked it and it has an extra edit.
// Tab passes on one only while a snippet is active, for its next stop, and never on one with an extra edit. On a strip
// without a highlight Tab means the first row.
enum { CP_COMPLETION_PASS, CP_COMPLETION_HANDLED, CP_COMPLETION_ACCEPT };
CP_API int32_t cp_completion_key(cp_editor *editor, int32_t key, int32_t flags);
// id is a row's id, -1 for the highlighted row, or the first one without a highlight. Returns 1 when it accepted, as
// one undo step. The id of an item that is filtered out by now still counts, one the latest answer lacks does not.
CP_API int32_t cp_completion_accept(cp_editor *editor, int32_t id);
// An answer's item without a label is skipped, and so is a later one with the same label and detail. A row's index
// counts the skipped ones too. An item's range that does not hold the caret of the request means the typed word.
// The kinds of an item. Any other number is a text.
enum {
  CP_COMPLETION_FUNCTION,
  CP_COMPLETION_METHOD,
  CP_COMPLETION_VARIABLE,
  CP_COMPLETION_CONSTANT,
  CP_COMPLETION_PROPERTY,
  CP_COMPLETION_CLASS,
  CP_COMPLETION_TYPE,
  CP_COMPLETION_MODULE,
  CP_COMPLETION_KEYWORD,
  CP_COMPLETION_SNIPPET,
  CP_COMPLETION_TEXT
};
// Rows [first, first + count), clamped: id, source (0 provider, 1 name, 2 word), kind, index in the provider's answer
// or -1, label length, detail length, matched count, then the matched offsets. text_out takes label and detail of each
// row. Returns the ints needed and sets *text_len to the units needed. Nothing is written unless both fit.
CP_API uint32_t cp_completion_rows(const cp_editor *editor, int32_t first, int32_t count, int32_t *out, uint32_t cap,
                                   cp_unit *text_out, uint32_t text_cap, uint32_t *text_len);
// What surrounds the word of a request. TEXT stands between two tags or in a paragraph.
enum { CP_INSIDE_CODE, CP_INSIDE_STRING, CP_INSIDE_COMMENT, CP_INSIDE_TEXT };
// The word's start and end, the caret's line and column, inside, reason (0 typing, 1 character, 2 by hand), revision.
// language is the caret's. The answer's ranges belong to the text at this call. Returns 0 when id is no longer wanted.
CP_API int32_t cp_completion_request(cp_editor *editor, int32_t id, int32_t out[7], const cp_language **language);
// Per item 10 ints: lengths of label, insert, detail, filter and sort (-1: absent), kind, snippet (1: the insert may
// hold placeholders, see cp_snippet), start, end (-1: the typed word), extra count, then start, end and length per
// extra edit. text holds them in that order, count is in ints. Returns 0 for a request nobody waits for or a malformed
// buffer, and changes nothing then.
CP_API int32_t cp_completion_answer(cp_editor *editor, int32_t id, const int32_t *items, uint32_t count,
                                    const cp_unit *text, uint32_t length, int32_t incomplete);
// The side of the caret's line the popup is on. Unplaced until there was room for a row.
enum { CP_COMPLETION_UNPLACED, CP_COMPLETION_BELOW, CP_COMPLETION_ABOVE };
// In dp, points or CSS pixels of the window, with their fractions. last_width and side are 0 for a list that opens,
// and while it is open what the last box gave back, not rounded.
typedef struct {
  double word_x;                    // the left edge of the word, in right-to-left text too
  double line_top, line_bottom;     // all the rows the word is on when it wraps
  double left, top, right, bottom;  // the free area: inside the safe area, above the keyboard and its offset
  double row_height;                // whole pixels of the screen, so that the last row is not cut
  double width;                     // what the rows want, held to 180 to 420 and to the free width less 16
  double label_inset;               // from the popup's left edge to a label, the same while the list is open
  double last_width;
  int32_t rows;
  int32_t side;
} cp_completion_box_in;
// 4 from the line and 8 inside the free area already, less at the top or bottom where a row fits only so. A view adds no
// space, and a border goes outside of it.
// To draw it, round the edge at the line to pixels and count the rows from there.
typedef struct {
  double x, y, width, height;
  int32_t side;
  int32_t rows;  // the visible ones
} cp_completion_box;
// Any thread. All but the side is 0 for a list without rows, which can be open while it loads, and where no row fits.
// With rows above 0 and a view that has its size it is the second: close the list, or a key takes a row nobody sees.
CP_API void cp_completion_fit_box(const cp_completion_box_in *in, cp_completion_box *out);

// The stops of an accepted suggestion, on the main thread. The insert of an item sent with the snippet flag may hold
// the placeholders $1, ${1:text}, ${1|one,two|}, ${NAME:text} and $0. The accept selects the first stop, and the linked
// ones with its number follow each edit in it, in the same undo step. An edit with more than 4,194,304 units to copy
// goes into none of them and ends the snippet. Without a snippet all is 0, except version.
typedef struct {
  int32_t active;
  int32_t has_previous;
  int32_t next_is_last;  // the next move forward ends this snippet
  int32_t start;         // the current stop
  int32_t end;
  int32_t version;       // moves whenever a stop moved, went away or became the current one
} cp_snippet;
// Cheap enough after each key.
CP_API void cp_snippet_state(const cp_editor *editor, cp_snippet *out);
// Tab is a move forward and Shift+Tab one back. Returns 1 when the key is used up, 0 when it does what it does without
// a snippet. An open suggestion list takes Tab and Escape first: call cp_completion_key, and this only on PASS.
// End the keyboard's word before the call, as for an accept. It selects the whole stop.
CP_API int32_t cp_snippet_move(cp_editor *editor, int32_t forward);
// Escape. The text stays, and so does the selection.
CP_API void cp_snippet_end(cp_editor *editor);
// COPY: follows the current stop. LAST: the caret goes there at the end, empty where the suggestion has no $0.
enum { CP_SNIPPET_CURRENT = 1, CP_SNIPPET_COPY = 2, CP_SNIPPET_LAST = 4 };
// Start, end and flags of every stop, in the order of the text, one that holds others before them. Those of a snippet
// around this one are in it too. Returns the ints there are. Nothing is written unless they fit.
CP_API uint32_t cp_snippet_ranges(const cp_editor *editor, int32_t *out, uint32_t cap);

// Capture names interned into small ids shared by every language.
CP_API int32_t cp_style_id(const char *name);
// Writes the name NUL terminated when it fits and returns its full length.
CP_API uint32_t cp_style_name(int32_t id, char *out, uint32_t cap);

// The parse engine. on_snapshot runs through post_main with host->ctx, and the receiver owns the snapshot
// until cp_engine_release. The host is copied, and host->ctx must stay valid until the last post_main runs:
// the engine posts one final call after cp_engine_close, with a NULL snapshot, after which ctx may be freed.
CP_API cp_engine *cp_engine_new(const cp_host *host, int64_t budget_micros,
                                void (*on_snapshot)(void *ctx, cp_snapshot *snapshot));
// NULL clears the language. A snapshot still in flight keeps the language it was parsed with.
CP_API void cp_engine_set_language(cp_engine *engine, const cp_language *language);
// Looks up the injection names that found no language again and repaints, once the host resolves more of them.
CP_API void cp_engine_refresh_injections(cp_engine *engine);
// Frees the snapshot on the worker, or on the calling thread once the engine is closed. engine may be NULL then.
CP_API void cp_engine_release(cp_engine *engine, cp_snapshot *snapshot);
// No engine work runs after it. The engine frees itself on the worker.
CP_API void cp_engine_close(cp_engine *engine);

typedef struct {
  int32_t revision;
  int32_t based_on;
  int32_t latency_ms;
  int32_t fresh;
  int32_t reused;
  int32_t carried;
  uint32_t changed_len;
} cp_snapshot_info;

// A snapshot keeps the text it was parsed from, so reading it never touches the engine.
CP_API void cp_snapshot_info_get(const cp_snapshot *snapshot, cp_snapshot_info *out);
// Sorted, coalesced unit pairs relative to based_on, changed_len ints.
CP_API const int32_t *cp_snapshot_changed(const cp_snapshot *snapshot);
CP_API const cp_language *cp_snapshot_language(const cp_snapshot *snapshot);
CP_API uint32_t cp_snapshot_length(const cp_snapshot *snapshot);

// The injected trees of a snapshot, sorted by start. ranges is how many ranges the tree covers.
typedef struct {
  const cp_language *language;
  int32_t start;
  int32_t end;
  int32_t shift;
  uint32_t ranges;
} cp_injected_info;
CP_API uint32_t cp_snapshot_injected_count(const cp_snapshot *snapshot);
CP_API void cp_snapshot_injected_get(const cp_snapshot *snapshot, uint32_t index, cp_injected_info *out);

// Highlighting writes runs of ints and returns how many it needs. A short buffer gets nothing written,
// and the caller retries with at least the returned size.
// cp_highlight: for each line of [first_line, last_line], its triple count then its
// (startColumn, endColumn, styleId) triples. first_line_start is the document offset of first_line.
CP_API uint32_t cp_highlight(const cp_snapshot *snapshot, int32_t first_line, int32_t last_line,
                             uint32_t first_line_start, int32_t *out, uint32_t cap);
enum { CP_NO_ENTRY = -2147483647 - 1 };
// Main thread, one call per draw. The layout picks the lines: its first visible line through the lines one view
// height of rows can show, clamped to the document. entries holds entry_count (line, revision) pairs of the view's
// cache in any order: a line without a pair has no entry, -1 marks a line laid out plain. use_changed is 1 when the
// snapshot is based on applied_revision. out receives, in order:
//   a header: revision, length, line_count, anchor, head, caret_line, decorations_version, history, first, last
//   the line starts of first..last + 1 (line_count gives length + 1)
//   the dirty runs: run_count, run_count inclusive (lo, hi) pairs, then for each line of each run its spans as
//   cp_highlight. snapshot NULL or at another revision than the document: the runs are the lines with no entry
//   and every span count is 0
//   for each line of each run, its text's offset and length in text_out
// Returns the ints needed and sets *text_len to the units needed. Nothing is written unless both fit.
CP_API uint32_t cp_editor_frame(const cp_editor *editor, const cp_layout *layout, const cp_snapshot *snapshot,
                                int32_t applied_revision, int32_t use_changed, const int32_t *entries,
                                uint32_t entry_count, int32_t *out, uint32_t cap, cp_unit *text_out,
                                uint32_t text_cap, uint32_t *text_len);
// A line's triples after an edit inside it replaced removed units at start with inserted units.
CP_API uint32_t cp_shift_spans(const int32_t *spans, uint32_t count, int32_t start, int32_t removed,
                               int32_t inserted, int32_t *out, uint32_t cap);

#ifdef CODEPAD_TEST_HOOKS
// Overrides the time a catch-up parse may take, for every editor: -1 always over it, INT64_MIN the default again.
CP_API void cp_test_set_indent_cap(int64_t micros);
// cp_editor_frame over lines [first_line, last_line] clamped to the document, with no first and last in the
// header. entry_revisions[i] is the cached revision of line first_line + i.
CP_API uint32_t cp_test_frame_range(const cp_editor *editor, const cp_snapshot *snapshot, int32_t first_line,
                                    int32_t last_line, int32_t applied_revision, int32_t use_changed,
                                    const int32_t *entry_revisions, int32_t *out, uint32_t cap, cp_unit *text_out,
                                    uint32_t text_cap, uint32_t *text_len);
// Compiles the indents query the load kept. 0 when the language has none or it is broken, with a message.
CP_API int32_t cp_test_compile_indents(const cp_language *language, char *error, uint32_t error_cap);
// Parses source with the language, runs query over the whole tree and returns how many matches pass their
// predicates, or -1 with a message in error when the query does not compile.
CP_API int32_t cp_test_predicate(const cp_language *language, const char *query, uint32_t query_len,
                                 const cp_unit *source, uint32_t source_len, char *error, uint32_t error_cap);
// The dirty runs of cp_editor_frame over text whose line first_line starts at first_line_start, with any revision
// and regions. changed_len -1 means no regions.
CP_API uint32_t cp_test_dirty_runs(const cp_unit *text, uint32_t length, uint32_t first_line_start,
                                   int32_t first_line, int32_t last_line, int32_t revision, int32_t applied,
                                   const int32_t *changed, int32_t changed_len, const int32_t *entry_revisions,
                                   int32_t *out, uint32_t cap);
CP_API uint32_t cp_test_coalesce(const int32_t *pairs, uint32_t count, int32_t *out, uint32_t cap);
// The snapshot's host tree as an S-expression, written NUL terminated when it fits. Returns its full length.
CP_API uint32_t cp_test_tree_string(const cp_snapshot *snapshot, char *out, uint32_t cap);
// "<language id> <S-expression>" of the tree an indent query would read at offset, empty when there is none.
CP_API uint32_t cp_test_indent_tree(cp_editor *editor, uint32_t offset, int64_t cap_micros, char *out, uint32_t cap);
// The indent query's answer for one line in columns, -1 when it keeps the line as it is, -2 without a tree.
CP_API int32_t cp_test_indent_line(cp_editor *editor, int32_t line, int64_t cap_micros);
// Lists longer than this leave their far children out of the indent tree. 0 restores the default.
CP_API void cp_test_set_long_list(int32_t children);
// Every extended grapheme cluster boundary in text, 0 and length included. Returns the count.
CP_API uint32_t cp_test_grapheme_breaks(const cp_unit *text, uint32_t length, uint32_t *out, uint32_t cap);
// The same boundaries found by stepping back from length, so in descending order.
CP_API uint32_t cp_test_grapheme_breaks_backward(const cp_unit *text, uint32_t length, uint32_t *out, uint32_t cap);
CP_API int32_t cp_test_white_space(uint32_t code_point);
// The completion::Rank of typed in label, or -1 when the letter bits refuse a match. out receives the matched offsets.
CP_API int32_t cp_test_completion_match(const cp_unit *typed, uint32_t typed_len, const cp_unit *label,
                                        uint32_t label_len, int32_t *out, uint32_t cap, uint32_t *count);
// Reads a suggestion's text with placeholders. out receives number, start and end of each stop, in text order. Returns
// the ints there are and sets *text_len to the units of the text. Nothing is written unless both fit.
CP_API uint32_t cp_test_snippet(const cp_unit *text, uint32_t length, int32_t *out, uint32_t cap, cp_unit *text_out,
                                uint32_t text_cap, uint32_t *text_len);
// The end offset of every chunk of the editor's text. Returns the chunk count.
CP_API uint32_t cp_test_chunk_ends(cp_editor *editor, uint32_t *out, uint32_t cap);
// Units copied out of existing chunks since the last call.
CP_API uint32_t cp_test_units_copied(cp_editor *editor);
// Chunk size limits for later edits and new documents. 0, 0 restores the defaults.
CP_API void cp_test_set_chunk_limits(uint32_t max, uint32_t min);
// Takes the document's exclusive lock, or releases it, on the calling thread.
CP_API void cp_test_hold_write(cp_editor *editor, int32_t hold);
// Snapshots the engine made that are not freed yet.
CP_API int32_t cp_test_live_snapshots(const cp_engine *engine);
// The names the worker found, in order of first use, a line each with a tab and how often it stands in the text.
// Written NUL terminated when it fits. Returns its full length.
CP_API uint32_t cp_test_names(cp_engine *engine, char *out, uint32_t cap);
#endif

#ifdef __cplusplus
}
#endif

#endif
