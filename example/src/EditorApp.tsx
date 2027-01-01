import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { CodeEditor, type CodeEditorRef, type Decoration, type Rect } from 'react-native-codepad';
import { useKeyboardState } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomBar } from './chrome/BottomBar';
import { FindBar } from './chrome/FindBar';
import { GoToLine } from './chrome/GoToLine';
import { ICONS } from './chrome/icons';
import { SettingsSheet } from './chrome/SettingsSheet';
import { TopBar } from './chrome/TopBar';
import { chromeBand, schemeFor, topInsetFor } from './chrome/theme';
import type { FileGroup, MenuItem } from './chrome/types';
import { completionsFor } from './completions';
import { buildDemoDecorations } from './decorations';
import { fileById, GENERATED_FILES, LANGUAGE_NAMES, SAMPLE_FILES, UNTITLED } from './files';
import { describeSelection } from './selection';
import { DEFAULT_SETTINGS, type Settings } from './settings';
import { THEMES, themeById } from './themes';

const GROUPS: FileGroup[] = [
  { title: 'Samples', files: SAMPLE_FILES.map((f) => ({ id: f.id, label: f.name })) },
  { title: 'Generated', files: GENERATED_FILES.map((f) => ({ id: f.id, label: f.name })) },
  { title: 'New', files: [{ id: UNTITLED.id, label: UNTITLED.name }] },
];

type Sheet = 'settings' | 'goToLine' | null;

type Props = { themeId: string; onTheme: (id: string) => void; onNested: () => void };

const NO_DEMO: { items: Decoration[]; revision: number } = { items: [], revision: -1 };

export function EditorApp({ themeId, onTheme, onNested }: Props) {
  const editor = useRef<CodeEditorRef>(null);
  const [demo, setDemo] = useState<{ items: Decoration[]; revision: number }>(NO_DEMO);
  const [note, setNote] = useState<Rect | null>(null);
  const [editorTop, setEditorTop] = useState(0);
  const opened = useRef(0);
  const safe = useSafeAreaInsets();
  const keyboardVisible = useKeyboardState((s) => s.isVisible);

  const [fileId, setFileId] = useState(SAMPLE_FILES[0]?.id ?? UNTITLED.id);
  const [text, setText] = useState(() => fileById(fileId).load());
  const [openCount, setOpenCount] = useState(0);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [findOpen, setFindOpen] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [position, setPosition] = useState('Ln 1, Col 1');
  const [timing, setTiming] = useState('');
  const [barHeight, setBarHeight] = useState(0);
  const [topHeight, setTopHeight] = useState(0);
  const [lineCount, setLineCount] = useState(1);
  const [focused, setFocused] = useState(false);

  const file = fileById(fileId);
  const theme = themeById(themeId);
  const scheme = schemeFor(theme);

  // The demo re-sends a fresh array four times a second, as a debounced checker would, tagged with its revision.
  useEffect(() => {
    if (!settings.decorations) {
      setDemo(NO_DEMO);
      setNote(null);
      return;
    }
    const send = () => {
      const ed = editor.current;
      if (ed)
        setDemo({ items: buildDemoDecorations(ed.getText(), scheme), revision: ed.getRevision() });
    };
    send();
    const timer = setInterval(send, 250);
    return () => clearInterval(timer);
  }, [settings.decorations, scheme]);
  // iOS floats its bars over the editor, so the document starts below them and scrolls under.
  const insets = useMemo(
    () => ({ top: Platform.OS === 'ios' ? topHeight : 0, bottom: barHeight }),
    [topHeight, barHeight],
  );

  const open = (id: string) => {
    // Built before the clock starts, so the open time is the editor's alone.
    const next = fileById(id).load();
    opened.current = performance.now();
    setText(next);
    setTiming(`opening ${fileById(id).name}`);
    setCanUndo(false);
    setCanRedo(false);
    setPosition('Ln 1, Col 1');
    setFileId(id);
    setOpenCount((n) => n + 1);
  };

  const onReady = () => {
    const ms = Math.round(performance.now() - opened.current);
    const lines = editor.current?.getLineCount() ?? 1;
    setLineCount(lines);
    setTiming(opened.current ? `opened in ${ms} ms` : `${lines.toLocaleString()} lines`);
  };

  const positionOf = (offset: number) => {
    const p = editor.current?.offsetToPosition(offset);
    return { line: (p?.line ?? 0) + 1, column: (p?.column ?? 0) + 1 };
  };

  // Worker time for a literal and a regex query over the open document, from the JS side.
  const timeSearch = async () => {
    const api = editor.current;
    if (!api) return;
    const t0 = performance.now();
    const literal = await api.setSearch({ text: 'e' });
    const t1 = performance.now();
    const regex = await api.setSearch({ text: 'e.*e', regex: true });
    const t2 = performance.now();
    await api.clearSearch();
    setTiming(
      `literal ${literal.count.toLocaleString()} in ${Math.round(t1 - t0)} ms, regex ${regex.count.toLocaleString()} in ${Math.round(t2 - t1)} ms`,
    );
  };

  const goToLine = async (line: number) => {
    const api = editor.current;
    if (!api) return;
    const offset = api.positionToOffset({ line: line - 1, column: 0 });
    await api.setSelection({ anchor: offset, head: offset });
    await api.scrollToLine(line - 1, { animated: true });
  };

  const onStatus = useCallback((message: string) => setTiming(message), []);
  const patchSettings = (patch: Partial<Settings>) => setSettings((s) => ({ ...s, ...patch }));

  const items: MenuItem[] = [
    {
      id: 'undo',
      label: 'Undo',
      icon: ICONS.undo,
      disabled: !canUndo,
      onPress: () => void editor.current?.undo(),
    },
    {
      id: 'redo',
      label: 'Redo',
      icon: ICONS.redo,
      disabled: !canRedo,
      onPress: () => void editor.current?.redo(),
    },
    {
      id: 'selectAll',
      label: 'Select all',
      icon: ICONS.selectAll,
      onPress: () => void editor.current?.selectAll(),
    },
    {
      id: 'goToLine',
      label: 'Go to line',
      icon: ICONS.goToLine,
      onPress: () => setSheet('goToLine'),
    },
    {
      id: 'timeSearch',
      label: 'Time a search',
      icon: ICONS.timer,
      onPress: () => void timeSearch(),
    },
    {
      id: 'nested',
      label: 'Nested scroll demo',
      icon: ICONS.nested,
      onPress: () => {
        void editor.current?.blur();
        onNested();
      },
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: ICONS.settings,
      onPress: () => setSheet('settings'),
    },
  ];

  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <View
        style={[
          styles.chrome,
          findOpen && Platform.OS === 'ios' && { backgroundColor: chromeBand(scheme) },
        ]}
        pointerEvents="box-none"
        onLayout={(e) => setTopHeight(e.nativeEvent.layout.height)}
      >
        <TopBar
          scheme={scheme}
          background={theme.background}
          topInset={topInsetFor(safe.top)}
          groups={GROUPS}
          fileId={fileId}
          onFile={open}
          findOpen={findOpen}
          onFind={() => setFindOpen((v) => !v)}
          items={items}
          themes={THEMES}
          themeId={themeId}
          onTheme={onTheme}
        />
        {findOpen ? (
          // Keyed like the editor, so opening another file remounts the bar with no stale query or count.
          <FindBar
            key={`${fileId}:${openCount}`}
            scheme={scheme}
            editor={editor}
            onStatus={onStatus}
            onClose={() => setFindOpen(false)}
          />
        ) : null}
      </View>
      <View style={styles.body}>
        <CodeEditor
          key={`${fileId}:${openCount}`}
          ref={editor}
          onLayout={(e) => setEditorTop(e.nativeEvent.layout.y)}
          decorations={demo.items}
          decorationsRevision={demo.revision}
          onGapLayout={(e) => setNote(e.gaps[0]?.rect ?? null)}
          style={[styles.editor, { marginLeft: safe.left, marginRight: safe.right }]}
          initialValue={text}
          language={settings.highlight ? file.language : undefined}
          theme={theme}
          fontFamily={settings.jetBrainsMono ? 'JetBrainsMono_400Regular' : undefined}
          fontSize={settings.fontSize}
          softWrap={settings.softWrap}
          lineNumbers={settings.lineNumbers}
          highlightActiveLine={settings.activeLine}
          matchBrackets={settings.matchBrackets}
          autoCloseBrackets={settings.autoClose}
          completions={completionsFor(settings.list)}
          suggestions={settings.suggestions}
          readOnly={settings.readOnly}
          placeholder="Start typing"
          tabSize={2}
          avoidKeyboard
          contentInsets={insets}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onReady={onReady}
          onChange={() => {
            setCanUndo(editor.current?.canUndo() ?? false);
            setCanRedo(editor.current?.canRedo() ?? false);
            setLineCount(editor.current?.getLineCount() ?? 1);
          }}
          onSelectionChange={(s) =>
            setPosition(describeSelection(positionOf(s.anchor), positionOf(s.head)))
          }
        />
        {note && (
          <View
            pointerEvents="none"
            style={[
              styles.note,
              {
                top: editorTop + note.y,
                left: safe.left + note.x,
                width: note.width,
                height: note.height,
              },
            ]}
          >
            <Text style={[styles.noteText, { color: scheme === 'dark' ? '#F26B62' : '#C8322B' }]}>
              A note the app draws in the gap the editor opened under this line.
            </Text>
          </View>
        )}
        <BottomBar
          scheme={scheme}
          editor={editor}
          keyboardVisible={keyboardVisible}
          editorFocused={focused}
          bottomInset={safe.bottom}
          readOnly={settings.readOnly}
          selectMode={selectMode}
          onToggleSelect={() => setSelectMode((v) => !v)}
          canUndo={canUndo}
          canRedo={canRedo}
          position={position}
          language={file.language ? (LANGUAGE_NAMES[file.language] ?? file.language) : 'Plain text'}
          timing={timing}
          onPosition={() => setSheet('goToLine')}
          onHeight={setBarHeight}
        />
      </View>
      <SettingsSheet
        scheme={scheme}
        open={sheet === 'settings'}
        onClose={() => setSheet(null)}
        settings={settings}
        onChange={patchSettings}
      />
      <GoToLine
        scheme={scheme}
        open={sheet === 'goToLine'}
        lineCount={lineCount}
        onClose={() => setSheet(null)}
        onGo={(line) => void goToLine(line)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // iOS floats the top chrome over the editor, with room below it before the first line; Android
  // stacks it above like a Material app bar.
  chrome: Platform.select({
    ios: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1, paddingBottom: 8 },
    default: {},
  }) as object,
  screen: { flex: 1 },
  // Clips the gap note once its gap scrolls past the editor's edges.
  body: { flex: 1, overflow: 'hidden' },
  editor: { flex: 1 },
  note: { position: 'absolute', justifyContent: 'center', paddingHorizontal: 12 },
  noteText: { fontSize: 13, lineHeight: 18 },
});
