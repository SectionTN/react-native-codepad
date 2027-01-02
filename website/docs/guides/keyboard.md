---
title: Keyboard
description: How to keep the caret visible when the keyboard opens, and how to put a toolbar above the keyboard.
sidebar_position: 3
---

To keep the caret visible while the soft keyboard is up, turn on `avoidKeyboard`, set `contentInsets` for anything you draw over the editor, and pin your toolbar to the keyboard. The example app's key row does all three.

## `avoidKeyboard`

```tsx
<CodeEditor style={{ flex: 1 }} avoidKeyboard />
```

The editor measures how much the keyboard covers it on every frame of the keyboard animation and adds that to its bottom inset. The text slides up with the keyboard and back down when it closes. A keyboard opened for another field on the screen moves the text too. An editor that grows with its text inside a page scrolls the page instead, as described in [Inside a page that scrolls](#inside-a-page-that-scrolls).

On Android the prop does nothing in two window modes, which you set with `android:windowSoftInputMode`:

- `adjustPan`: Android moves the whole window up, and an inset would move the text a second time.
- `adjustResize` without edge-to-edge: the window already got smaller. New React Native apps are edge-to-edge since 0.87, where the template sets `edgeToEdgeEnabled=true` in `gradle.properties`.

On iPad, the editor follows only a keyboard docked at the bottom of the screen. A floating or undocked keyboard can cover the caret.

`onContentSizeChange` never includes the keyboard. The prop is off by default on both platforms.

## Inside a page that scrolls

With `scrollEnabled={false}`, the editor grows with its text and the page around it does the scrolling. `avoidKeyboard` then scrolls the nearest parent that scrolls vertically, such as a `ScrollView`, by the least amount that keeps the caret's row above the keyboard. On the web, that parent is the nearest scrolling element, or the window.

The editor checks the caret when it takes the focus, when the keyboard opens or gets taller, when the caret moves, and when the parent gets shorter. It also checks when the editor changes width: always on Android and iOS, and on the web only when the lines wrap differently. A scroll you make by hand holds until one of those happens. Closing the keyboard or giving the parent more room leaves the page where it is. The one exception is a page the editor couldn't scroll far enough: it scrolls again once it can. With no keyboard on screen, such as with a hardware keyboard or in a desktop browser, the editor keeps the caret's row inside the visible part of the parent.

When the editor is the last thing on the page and the page is at its end, the page can't scroll any further. The last lines then stay under the keyboard. Give the page room as the keyboard opens:

- On Android and iOS, wrap the `ScrollView` in a `KeyboardAvoidingView` with `behavior="padding"`. The `ScrollView` gets shorter as the keyboard rises, and the caret rides up with it.
- On the web in Chrome, add `interactive-widget=resizes-content` to the page's viewport meta tag. The page then gets shorter as the keyboard rises.
- iOS Safari has no such setting. Leave space under the editor, for example with a `paddingBottom` on the `ScrollView` content, so the page can still scroll its last lines up.

This page uses the `KeyboardAvoidingView` from react-native-keyboard-controller, which needs its `KeyboardProvider` at the root of your app:

```tsx title="SnippetPage.tsx"
import { useState } from 'react';
import { ScrollView } from 'react-native';
import { CodeEditor } from 'react-native-codepad';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';

export function SnippetPage() {
  const [height, setHeight] = useState(120);
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <CodeEditor
          style={{ height }}
          language="javascript"
          scrollEnabled={false}
          avoidKeyboard
          onContentSizeChange={(e) => setHeight(Math.ceil(e.height))}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
```

Use `avoidKeyboard` or the `KeyboardAwareScrollView` from react-native-keyboard-controller, not both. Both scroll the same page to the caret.

## `keyboardOffset`

A toolbar that rides on the keyboard covers the lines just above it. `keyboardOffset` raises the keyboard's top by the toolbar's height while the keyboard is up. The caret then stays above the toolbar too. It's in dp on Android, points on iOS and CSS pixels on the web, and it needs `avoidKeyboard`:

```tsx
<CodeEditor scrollEnabled={false} avoidKeyboard keyboardOffset={toolbarHeight} />
```

When the editor ends the page, also leave the toolbar's height as space under the editor, for example with a `paddingBottom` on the `ScrollView` content. The page can then scroll the last line above the toolbar.

A toolbar laid out below the `ScrollView`, inside the `KeyboardAvoidingView`, doesn't need an offset, because the `ScrollView` already ends above it.

## `contentInsets`

The editor ignores padding in `style`. `contentInsets` is the padding instead: space inside the scrollable area, in dp on Android and points on iOS. A bottom inset keeps the caret above a toolbar or a floating button.

```tsx
// Object props are compared by reference, so define them outside the component.
const INSETS = { bottom: 56 };

<CodeEditor style={{ flex: 1 }} contentInsets={INSETS} avoidKeyboard />;
```

With `avoidKeyboard` on, the editor adds the part of itself the keyboard covers on top of `contentInsets.bottom`. You pass the toolbar height, and the editor handles the keyboard.

## A toolbar on the keyboard

For a toolbar that stays on top of the keyboard, use [react-native-keyboard-controller](https://kirillzyusko.github.io/react-native-keyboard-controller/). Its `KeyboardStickyView` keeps the bar on the keyboard through the whole animation. The example app pins its key row and status bar that way. The editor takes the bar's height as its bottom inset. While the keyboard is closed, the bar is above the home indicator, and the inset covers that space too.

```tsx title="ToolbarScreen.tsx"
import { useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { CodeEditor, type CodeEditorRef } from 'react-native-codepad';
import { KeyboardStickyView, useKeyboardState } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EditorToolbar } from './EditorToolbar';

export function ToolbarScreen() {
  const editor = useRef<CodeEditorRef>(null);
  const [toolbarHeight, setToolbarHeight] = useState(0);
  const keyboardVisible = useKeyboardState((s) => s.isVisible);
  const safe = useSafeAreaInsets();
  // The editor adds the part the keyboard covers itself. The home indicator only matters while the keyboard is closed.
  const lift = keyboardVisible ? 0 : safe.bottom;
  const insets = useMemo(() => ({ bottom: toolbarHeight + lift }), [toolbarHeight, lift]);
  const offset = useMemo(() => ({ closed: -safe.bottom, opened: 0 }), [safe.bottom]);
  return (
    <View style={styles.screen}>
      <CodeEditor
        ref={editor}
        style={styles.editor}
        language="javascript"
        avoidKeyboard
        contentInsets={insets}
      />
      <KeyboardStickyView offset={offset} style={styles.sticky}>
        <EditorToolbar
          editor={editor}
          onLayout={(e) => setToolbarHeight(e.nativeEvent.layout.height)}
        />
      </KeyboardStickyView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  editor: { flex: 1 },
  sticky: { position: 'absolute', left: 0, right: 0, bottom: 0 },
});
```

If you build the key row with a React Native `ScrollView`, set `keyboardShouldPersistTaps="always"` so that tapping a key doesn't close the keyboard. Each key calls the ref:

| Key | Call |
| --- | --- |
| Arrows, Home, End | `moveCaret(direction, { select })` |
| Tab, Untab | `indent()`, `outdent()` |
| Enter | `typeText('\n')` |
| Symbols such as `{` or `"` | `typeText(symbol)` |
| Backspace | `deleteBackward()` |
| Undo, Redo | `undo()`, `redo()` |
| Hide | `blur()` |

Read `canUndo()` and `canRedo()` in `onChange` to turn the Undo and Redo keys on and off.

`typeText()` and `deleteBackward()` behave like the keyboard. Brackets close on their own, Enter indents the new line, typing groups into one undo step, and `onChange` reports the origin `input`. They do nothing when `readOnly` is on. `insertText()` inserts the text exactly as given. The example's key row is in the repository under `example/src/chrome/KeyRow.ios.tsx` and `KeyRow.android.tsx`, and `BottomBar.tsx` next to them pins it to the keyboard.

## Suggestions and focus

`suggestions` controls what the keyboard offers. `off`, the default, asks the keyboard for no suggestions. `forceOff` goes further on Android: most keyboards then type each letter straight into the editor, without an underlined word in progress. `on` allows suggestions and autocorrect. Code wants `off`, and a Markdown editor might want `on`. On iOS, `forceOff` is the same as `off`. Keyboards that build characters from several keys, such as Japanese and Chinese, work in every mode.

`autoFocus` focuses the editor and opens the keyboard when the editor first appears. `focus()` and `blur()` do it on demand. When `readOnly` is on, `focus()` doesn't open the keyboard.

The editor counts as a text field for React Native, like a `TextInput`. `Keyboard.dismiss()` closes its keyboard on every platform. A focused editor that unmounts blurs first, as a `TextInput` does, so its keyboard closes and no other field takes the focus. On iOS and Android, a tap outside the editor inside a `ScrollView` also closes the keyboard. With the default `keyboardShouldPersistTaps`, a button under that tap doesn't respond, so set `keyboardShouldPersistTaps="handled"` on a `ScrollView` that holds buttons.
