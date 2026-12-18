import type { HostInstance } from 'react-native';

// React Native's record of the focused text field, read by Keyboard.dismiss and ScrollView's keyboardShouldPersistTaps.
type TextInputStateModule = {
  registerInput(host: HostInstance): void;
  unregisterInput(host: HostInstance): void;
  focusInput(host: HostInstance): void;
  blurInput(host: HostInstance): void;
  currentlyFocusedInput(): HostInstance | null;
  blurTextInput(host: HostInstance): void;
};

const KEYS = [
  'registerInput',
  'unregisterInput',
  'focusInput',
  'blurInput',
  'currentlyFocusedInput',
  'blurTextInput',
] as const;
const noop = () => {};
const detached: TextInputStateModule = {
  registerInput: noop,
  unregisterInput: noop,
  focusInput: noop,
  blurInput: noop,
  currentlyFocusedInput: () => null,
  blurTextInput: noop,
};

function load(): TextInputStateModule {
  try {
    // Outside React Native's public API: a reshaped module leaves the editor untracked, as before.
    const mod = require('react-native/Libraries/Components/TextInput/TextInputState');
    const state = mod?.default ?? mod;
    if (state && KEYS.every((key) => typeof state[key] === 'function')) return state;
  } catch {}
  return detached;
}

export const textInputState: TextInputStateModule = load();
