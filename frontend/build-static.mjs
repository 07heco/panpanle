import { copyFile, mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const legacy = fileURLToPath(new URL('./legacy', import.meta.url));
const dist = fileURLToPath(new URL('./dist', import.meta.url));

async function copyDirectory(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) await copyDirectory(from, to);
    else await copyFile(from, to);
  }
}

await copyDirectory(legacy, dist);
await copyFile(join(legacy, 'index.html'), join(dist, 'terminal-shell.html'));
await copyFile(new URL('./password-hash.mjs', import.meta.url), join(dist, 'js', 'password-hash.mjs'));
const vueEntry = join(dist, 'data-center', 'index.html');
for (const route of ['terminal', 'history', 'account', 'market', 'community', 'returns']) {
  const directory = join(dist, route);
  await mkdir(directory, { recursive: true });
  await copyFile(vueEntry, join(directory, 'index.html'));
}
