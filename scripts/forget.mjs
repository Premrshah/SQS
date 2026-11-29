// Removes one person from everything this project stores. This is what a deletion request runs.
//
//   npm run data:forget -- <Discord id>      the id is the safest way to name someone
//   npm run data:forget -- @handle           works when the handle points at exactly one person
//   npm run data:forget -- <id> --local      against the local store that `npm run dev` reads
//
// In this order it removes them from:
//   1. the live directory in KV: their entry and their place in everyone else's ranking. Their id
//      goes on the do-not-list list, so a later update cannot add them back.
//   2. every backup of the directory kept in KV.
//   3. the database of members' own additions: the links and contact details they added themselves.
//   4. this computer: the working copy in private/ and the saved Jev scores for pairs they were in.
//
// It cannot reach their own messages on Discord, or anything another company (TypeSafe AI,
// Anthropic) kept while it was processing their intro. It says so when it finishes.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { acquireMaintenanceLock } from './maintenance-lock.mjs';

const args = process.argv.slice(2);
const where = args.includes('--local') ? '--local' : '--remote';
const named = args.find((arg) => !arg.startsWith('--'));
if (!named) {
  console.error('Usage: npm run data:forget -- <Discord id or @handle> [--local]');
  process.exit(1);
}
const handle = /^\d+$/.test(named) || named.startsWith('u:') ? null : named.replace(/^@/, '').toLowerCase();
const ids = new Set(handle ? [] : [named]);
acquireMaintenanceLock(`forget ${named} ${where.slice(2)}`);

function kv(...parts) {
  return execFileSync('npx', ['wrangler', 'kv', 'key', ...parts, '--binding', 'DIRECTORY', where], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function read(key) {
  try {
    return JSON.parse(kv('get', key, '--text'));
  } catch (error) {
    if (/not found/i.test(String(error.stderr) + String(error.stdout))) return null;
    if (error instanceof SyntaxError) return undefined; // stored, but not readable as JSON
    throw new Error(`Could not read "${key}" from KV:\n${error.stderr || error.message}`);
  }
}

function write(key, doc) {
  mkdirSync('private', { recursive: true });
  const file = 'private/.forget.json';
  writeFileSync(file, JSON.stringify(doc));
  try {
    kv('put', key, '--path', file);
    const stored = read(key);
    if (!stored || JSON.stringify(stored) !== JSON.stringify(doc)) throw new Error(`KV did not verify the replacement of "${key}".`);
  } finally {
    rmSync(file, { force: true });
  }
}

const matchesHandle = (student) => handle && String(student.discord || '').toLowerCase() === handle;

// Takes the person out of one copy of the directory. Returns true if anything changed.
function scrub(doc) {
  if (!doc || !Array.isArray(doc.students)) return false;
  const before = JSON.stringify(doc);
  doc.students = doc.students.filter((student) => student && !ids.has(student.id));
  for (const student of doc.students) {
    if (Array.isArray(student.matches)) student.matches = student.matches.filter((id) => !ids.has(id));
  }
  doc.optOut = [...new Set([...(doc.optOut || []), ...ids])];
  return JSON.stringify(doc) !== before;
}

// ---------- find every copy ----------

const live = read('directory');
const backupKeys = JSON.parse(kv('list', '--prefix', 'backup:')).map((entry) => entry.name);
const backups = backupKeys.map((key) => ({ key, doc: read(key) }));
const localFile = 'private/directory.json';
let local = null;
if (existsSync(localFile)) {
  try {
    local = JSON.parse(readFileSync(localFile, 'utf8'));
  } catch {
    console.error(`${localFile} is not readable as JSON. Fix or delete it, then run this again.`);
    process.exit(1);
  }
}

// A handle is turned into ids by looking at every copy. If it has belonged to more than one
// Discord id, stop: the id is what identifies a person, and guessing would delete the wrong one.
if (handle) {
  for (const doc of [live, local, ...backups.map((backup) => backup.doc)]) {
    for (const student of (doc && doc.students) || []) if (student && matchesHandle(student)) ids.add(student.id);
  }
  if (ids.size > 1) {
    console.error(`@${handle} has belonged to more than one Discord id (${[...ids].join(', ')}). Run this again with the id of the person who asked.`);
    process.exit(1);
  }
  if (!ids.size) {
    console.error(`Nobody called @${handle} is in the directory, its backups or the local copy. If they should be kept out of future updates, run this again with their Discord id.`);
    process.exit(1);
  }
}

// ---------- remove them ----------

const report = [];
const failures = [];

if (live === undefined) {
  console.error('The live directory in KV is not readable as JSON, so nothing was changed. Fix that first.');
  process.exit(1);
}
const liveDoc = live || { updated: null, source: { channelUrl: null, lastMessageId: null }, optOut: [], students: [] };
const hadEntry = (liveDoc.students || []).some((student) => student && ids.has(student.id));
if (scrub(liveDoc)) write('directory', liveDoc);
report.push(`Live directory: ${hadEntry ? 'entry removed' : 'they had no entry'}; id is on the do-not-list list.`);

let cleaned = 0;
const unreadable = [];
for (const backup of backups) {
  if (backup.doc === undefined) {
    unreadable.push(backup.key);
    failures.push(`backup ${backup.key} is not readable as JSON`);
  } else if (backup.doc && scrub(backup.doc)) {
    write(backup.key, backup.doc);
    cleaned++;
  }
}
report.push(`Backups in KV: ${backups.length} checked, ${cleaned} rewritten without them.`);

// What they added themselves lives in D1, one row per member.
let additions = 'nothing there';
for (const id of ids) {
  // The id goes into a command, so only the shapes an id can have are let through.
  if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) continue;
  try {
    execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', where, '--command', `DELETE FROM additions WHERE member_id = '${id}'`], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
    });
    const checked = execFileSync('npx', ['wrangler', 'd1', 'execute', 'DB', where, '--json', '--command', `SELECT COUNT(*) AS count FROM additions WHERE member_id = '${id}'`], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024,
    });
    const result = JSON.parse(checked);
    const count = Number(result && result[0] && result[0].results && result[0].results[0] && result[0].results[0].count);
    if (count !== 0) throw new Error(`D1 still has ${count} row(s) for ${id}`);
    additions = 'removed';
  } catch (error) {
    const text = String(error.stderr) + String(error.stdout);
    if (/no such table/i.test(text)) additions = 'nobody has added anything yet';
    else {
      additions = 'COULD NOT BE CHECKED: ' + (text.split('\n').find((line) => /error/i.test(line)) || error.message).trim().slice(0, 160);
      failures.push(`D1: ${additions}`);
    }
  }
}
report.push(`Their own added links and contact details (D1): ${additions}.`);

if (local && scrub(local)) {
  writeFileSync(localFile, JSON.stringify(local, null, 2) + '\n');
  report.push(`${localFile}: removed.`);
}
let pairs = 0;
for (const name of existsSync('private') ? readdirSync('private') : []) {
  if (!/^mesh-scores.*\.json$/.test(name)) continue;
  const file = 'private/' + name;
  const scores = JSON.parse(readFileSync(file, 'utf8'));
  for (const key of Object.keys(scores)) {
    if (key.split('|').some((id) => ids.has(id))) {
      delete scores[key];
      pairs++;
    }
  }
  writeFileSync(file, JSON.stringify(scores));
}
report.push(`Saved Jev scores on this computer: ${pairs} pairs removed.`);

// Production erasure also removes every local Wrangler emulator snapshot. These are disposable
// development copies; the next local run starts from the fictional demo data until data is pushed.
if (where === '--remote' && existsSync('.wrangler/state')) {
  rmSync('.wrangler/state', { recursive: true, force: true });
  report.push('Local Wrangler emulator snapshots: removed.');
}

console.log(`${failures.length ? 'Deletion incomplete for' : 'Forgot'} ${[...ids].join(', ')} (${where.slice(2)}).\n- ` + report.join('\n- '));
if (unreadable.length) {
  console.log(`\nThese backups could not be read as JSON and were left alone. Check them by hand:\n- ` + unreadable.join('\n- '));
}
console.log(`
The site stops showing them within about a minute, as Cloudflare's copies refresh.
Not covered, because this project does not hold it:
- their own messages in Discord
- whatever TypeSafe AI kept from scoring requests (ask TypeSafe to delete it, or turn on zero data retention)
- whatever the assistant that files intros kept in its own records of that work
- Cloudflare's own recoverable history of the additions database, which runs out by itself (7 days on the free plan, 30 on paid)`);
if (failures.length) {
  console.error(`\nDeletion was not completed:\n- ` + failures.join('\n- '));
  process.exitCode = 1;
}
