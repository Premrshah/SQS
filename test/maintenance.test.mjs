import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireMaintenanceLock } from '../scripts/maintenance-lock.mjs';

test('directory maintenance commands cannot overlap', () => {
  const original = process.cwd();
  const temporary = mkdtempSync(join(tmpdir(), 'sqs-maintenance-'));
  try {
    process.chdir(temporary);
    const release = acquireMaintenanceLock('first command');
    assert.equal(existsSync('private/.maintenance.lock'), true);
    assert.match(readFileSync('private/.maintenance.lock', 'utf8'), /first command; pid \d+/);
    assert.throws(() => acquireMaintenanceLock('second command'), /already running.*first command/s);
    release();
    assert.equal(existsSync('private/.maintenance.lock'), false);
  } finally {
    process.chdir(original);
    rmSync(temporary, { recursive: true, force: true });
  }
});
