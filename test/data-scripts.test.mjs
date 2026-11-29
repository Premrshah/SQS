import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const DATA = fileURLToPath(new URL('../scripts/data.mjs', import.meta.url));
const FORGET = fileURLToPath(new URL('../scripts/forget.mjs', import.meta.url));
const DIRECTORY = { updated: '2026-11-28', source: {}, optOut: [], students: [{ id: '1', name: 'One', intro: 'Hello', subjects: [] }] };

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'sqs-data-'));
  const bin = join(root, 'bin');
  mkdirSync(join(root, 'private'), { recursive: true });
  mkdirSync(bin);
  const npx = join(bin, 'npx');
  writeFileSync(npx, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const stateFile = 'kv-state.json';
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
if (args[0] !== 'wrangler') process.exit(2);
if (args[1] === 'kv') {
  const action = args[3];
  if (action === 'get') {
    const key = args[4];
    if (!(key in state)) { console.error('not found'); process.exit(1); }
    process.stdout.write(state[key]);
  } else if (action === 'list') {
    const prefix = args[args.indexOf('--prefix') + 1] || '';
    process.stdout.write(JSON.stringify(Object.keys(state).filter((key) => key.startsWith(prefix)).map((name) => ({ name }))));
  } else if (action === 'put') {
    const key = args[4];
    if (process.env.FAIL_BACKUP && key.startsWith('backup:')) { console.error('backup upload error'); process.exit(1); }
    state[key] = fs.readFileSync(args[args.indexOf('--path') + 1], 'utf8');
    save();
  } else process.exit(2);
  process.exit(0);
}
if (args[1] === 'd1') {
  if (process.env.FAIL_D1) { console.error('D1 unavailable error'); process.exit(1); }
  const sql = args[args.indexOf('--command') + 1] || '';
  if (/^SELECT COUNT/.test(sql)) process.stdout.write(JSON.stringify([{ results: [{ count: 0 }] }]));
  process.exit(0);
}
process.exit(2);
`);
  chmodSync(npx, 0o755);
  const run = (script, args, extra = {}) => spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: bin + delimiter + process.env.PATH, ...extra },
  });
  return { root, run, state: (value) => writeFileSync(join(root, 'kv-state.json'), JSON.stringify(value)), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('a push aborts instead of replacing corrupt stored JSON', () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.root, 'private/directory.json'), JSON.stringify(DIRECTORY));
    box.state({ directory: '{broken' });
    const result = box.run(DATA, ['push']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not readable as JSON.*Nothing was changed/s);
    assert.equal(JSON.parse(readFileSync(join(box.root, 'kv-state.json'), 'utf8')).directory, '{broken');
    assert.equal(existsSync(join(box.root, 'private/.maintenance.lock')), false);
  } finally { box.cleanup(); }
});

test('a failed backup upload removes its temporary private copy', () => {
  const box = sandbox();
  try {
    writeFileSync(join(box.root, 'private/directory.json'), JSON.stringify({ ...DIRECTORY, updated: 'new' }));
    box.state({ directory: JSON.stringify(DIRECTORY) });
    const result = box.run(DATA, ['push'], { FAIL_BACKUP: '1' });
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(join(box.root, 'private/.previous.json')), false);
    assert.equal(existsSync(join(box.root, 'private/.maintenance.lock')), false);
  } finally { box.cleanup(); }
});

test('an incomplete erasure exits unsuccessfully and clears local Wrangler snapshots', () => {
  const box = sandbox();
  try {
    box.state({ directory: JSON.stringify(DIRECTORY) });
    const snapshot = join(box.root, '.wrangler/state/v3/kv/blobs/copy');
    mkdirSync(join(snapshot, '..'), { recursive: true });
    writeFileSync(snapshot, JSON.stringify(DIRECTORY));
    const result = box.run(FORGET, ['1'], { FAIL_D1: '1' });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /Deletion incomplete for 1 \(remote\)/);
    assert.doesNotMatch(result.stdout, /^Forgot 1/m);
    assert.match(result.stderr, /Deletion was not completed.*D1/s);
    assert.equal(existsSync(join(box.root, '.wrangler/state')), false);
    assert.equal(existsSync(join(box.root, 'private/.maintenance.lock')), false);
  } finally { box.cleanup(); }
});
