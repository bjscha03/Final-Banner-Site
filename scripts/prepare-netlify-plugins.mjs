import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

// Netlify installs UI plugins and extensions in a separate npm project. Root
// overrides do not apply there. Seed its manifest before Netlify Build starts;
// Netlify preserves an existing manifest when installing its managed plugins.
const root = fileURLToPath(new URL('../', import.meta.url));
const { overrides } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const directory = join(root, '.netlify', 'plugins');
const manifestPath = join(directory, 'package.json');
let manifest;
try {
  manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  manifest = { name: 'netlify-local-plugins', version: '1.0.0', private: true };
}

manifest.overrides = { ...manifest.overrides, ansis: overrides.ansis };
await mkdir(directory, { recursive: true });
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Netlify plugin dependency pin: ansis@${overrides.ansis}`);
