import { rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imageRepo = path.resolve(root, '..');
const destination = path.join(root, 'build/viewer-resources/viewers');
await rm(destination, { recursive: true, force: true });
const result = spawnSync(process.execPath, ['scripts/build-web.mjs', '--jetbrains'], {
  cwd: imageRepo, stdio: 'inherit',
});
if (result.status !== 0) throw new Error('JetBrains viewer build failed');
await import('./collect-notices.mjs');
