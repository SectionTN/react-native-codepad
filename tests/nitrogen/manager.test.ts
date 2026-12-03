import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
// @ts-expect-error plain JavaScript script without types
import { patchManager } from '../../scripts/sync-view-config.mjs';

const MANAGER = new URL(
  '../../nitrogen/generated/android/kotlin/com/margelo/nitro/codepad/views/HybridCodeEditorViewManager.kt',
  import.meta.url,
);

// A bare nitrogen run drops the forwarder, and Keyboard.dismiss then leaves an Android editor focused, with no error.
test('the committed Android view manager forwards view commands to the editor', () => {
  const source = readFileSync(MANAGER, 'utf8');
  assert.equal(patchManager(source), source, 'run yarn nitrogen, not nitrogen alone');
});
