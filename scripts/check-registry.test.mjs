import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-registry.mjs', import.meta.url));
let folder;

before(() => {
  folder = mkdtempSync(join(tmpdir(), 'check-registry-'));
});
after(() => {
  rmSync(folder, { recursive: true, force: true });
});

function check(packages) {
  const lockfile = join(folder, 'package-lock.json');
  writeFileSync(lockfile, JSON.stringify({ lockfileVersion: 3, packages }));
  return spawnSync(process.execPath, [script, lockfile], { encoding: 'utf8' });
}

const publicPackage = { resolved: 'https://registry.npmjs.org/a/-/a-1.0.0.tgz' };

test('passes for public packages, workspaces and bundled packages', () => {
  const result = check({
    '': { name: 'root' },
    'apps/api': { name: 'api' },
    'node_modules/api': { resolved: 'apps/api', link: true },
    'node_modules/a': publicPackage,
    'node_modules/a/node_modules/b': { inBundle: true },
  });
  assert.equal(result.status, 0, result.stderr);
});

test('fails for another registry, and prints the host but not the full URL', () => {
  const result = check({
    'node_modules/a': publicPackage,
    'node_modules/bad': { resolved: 'https://registry.example.com/bad.tgz?token=abc123' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /node_modules\/bad comes from registry\.example\.com/);
  assert.doesNotMatch(result.stderr, /abc123/);
});

test('fails for a host that only starts like the public registry', () => {
  const result = check({
    'node_modules/bad': { resolved: 'https://registry.npmjs.org.example.com/bad.tgz' },
  });
  assert.equal(result.status, 1);
});

test('fails for a package without a download URL', () => {
  const result = check({ 'node_modules/a': { version: '1.0.0' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /has no download URL/);
});

test('fails when the lockfile does not exist', () => {
  const result = spawnSync(process.execPath, [script, join(folder, 'missing.json')], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot read/);
});
