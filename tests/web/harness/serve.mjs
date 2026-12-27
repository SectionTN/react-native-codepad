import { readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { copyWebAssets } from '../../../lib/cli/web-assets.js';

export const root = path.join(import.meta.dirname, '..', '..', '..');
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};

// Copies the web assets, with the core of a build folder when given, for the harness page to load.
export function copyAssets(to, core) {
  copyWebAssets(path.join(root, 'example'), to, core && path.join(root, core));
}

// Serves the harness page. Each test file has an assets folder of its own, since node runs the files side by side.
export async function serve(assets, fill) {
  const out = path.join(root, assets);
  rmSync(out, { recursive: true, force: true });
  fill(out);
  // The folders the page loads from: itself, the built modules and the copied assets.
  const served = ['tests/web/harness', 'lib', assets].map(
    (dir) => path.join(realpathSync(root), dir) + path.sep,
  );
  const server = createServer((req, res) => {
    const file = path.resolve(
      root,
      `.${decodeURIComponent(new URL(req.url, 'http://x').pathname)}`,
    );
    try {
      // The real path, so a symlink cannot lead out of the served folders.
      const real = realpathSync(file);
      if (!served.some((dir) => real.startsWith(dir))) throw new Error('not served');
      const body = readFileSync(real);
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}
