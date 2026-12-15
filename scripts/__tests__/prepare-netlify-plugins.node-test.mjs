import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

for (const cached of [false, true]) {
  test(`pins the separate Netlify npm project (${cached ? 'cached' : 'fresh'})`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'bof-plugin-pin-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, 'scripts'));
    const script = join(root, 'scripts/prepare-netlify-plugins.mjs');
    await copyFile(new URL('../prepare-netlify-plugins.mjs', import.meta.url), script);
    await writeFile(join(root, 'package.json'), JSON.stringify({ overrides: { ansis: '4.1.0' } }));
    const manifestPath = join(root, '.netlify/plugins/package.json');
    const original = {
      name: 'netlify-local-plugins', version: '1.0.0', private: true,
      dependencies: { 'neon-buildhooks': 'file:/cached/extension.tgz' },
      overrides: { ansis: '4.5.1', other: '1.0.0' },
    };
    if (cached) {
      await mkdir(join(root, '.netlify/plugins'), { recursive: true });
      await writeFile(manifestPath, JSON.stringify(original));
    }
    execFileSync(process.execPath, [script]);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.equal(manifest.overrides.ansis, '4.1.0');
    assert.equal(manifest.private, true);
    if (cached) {
      assert.deepEqual(manifest.dependencies, original.dependencies);
      assert.equal(manifest.overrides.other, '1.0.0');
    }
    execFileSync(process.execPath, [script]);
    assert.deepEqual(JSON.parse(await readFile(manifestPath, 'utf8')), manifest);
  });
}
