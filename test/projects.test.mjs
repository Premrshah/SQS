import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
const sqliteModule = await import('node:sqlite').catch(() => null);
const DatabaseSync = sqliteModule?.DatabaseSync;
const projectTest = (name, run) => test(name, { skip: !DatabaseSync }, run);
import worker from '../worker.js';
import { catalogSchema, updatesFor, updateDates } from '../catalog-storage.js';
import { d1Adapter } from '../scripts/sqlite-adapter.mjs';
import { projectsAvailable } from '../projects.js';
import { profileIndex, profileKey } from '../profile-identity.js';

const migration = readFileSync(new URL('../migrations/0001_member_projects.sql', import.meta.url), 'utf8');
const origin = 'https://catalog.test';

function fixture(t, migrate = true) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const sql of catalogSchema) sqlite.exec(sql);
  sqlite.prepare('INSERT INTO profile_updates (member_id, request_id, day, body) VALUES (?, ?, ?, ?)')
    .run('42', 'old-note', '11/1/26', 'An earlier personal note. https://example.org/old');
  if (migrate) sqlite.exec(migration);
  const db = d1Adapter(sqlite);
  const doc = { optOut: [], students: [
    { id: '42', name: 'One', discord: 'one', intro: 'My original introduction.', subjects: ['Robotics'], posted: '2026-11-01' },
    { id: '44', name: 'Two', discord: 'two', intro: 'Another introduction.', subjects: [], posted: '2026-11-02' },
  ] };
  const env = { DISCORD_CLIENT_ID: 'client', DISCORD_CLIENT_SECRET: 'secret', DISCORD_GUILD_ID: 'guild',
    SESSION_SECRET: 's'.repeat(40), DB: db, DIRECTORY: { get: async () => JSON.stringify(doc) },
    ASSETS: { fetch: async input => new Response(readFileSync(new URL('../public' + new URL(input).pathname, import.meta.url))) } };
  function cookie(memberId) {
    const payload = Buffer.from(JSON.stringify({ id: memberId, name: memberId === '42' ? 'one' : 'two', sid: randomBytes(24).toString('base64url'), guild: 'guild', role: '', exp: Date.now() + 3600000 })).toString('base64url');
    return payload + '.' + createHmac('sha256', env.SESSION_SECRET).update(payload).digest('base64url');
  }
  const sessions = new Map(['42', '44', '99'].map(id => [id, cookie(id)]));
  async function request(path, { member = '42', method = 'GET', body, query, headers = {} } = {}) {
    const response = await worker.fetch(new Request(origin + path, { method,
      headers: { 'X-Catalog-Page': '1', 'Sec-Fetch-Site': 'same-origin',
        ...(member ? { Cookie: 'sqs_session=' + sessions.get(member) } : {}),
        ...(query ? { 'X-Catalog-Query': new URLSearchParams(query).toString() } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env);
    return { status: response.status, body: (response.headers.get('Content-Type') || '').includes('application/json') ? await response.json() : await response.text() };
  }
  const project = (body = {}, member = '42') => request('/api/me/project', { member, method: 'POST', body: { title: 'A useful robot', description: 'Building in public.', links: ['https://docs.google.com/document/d/example'], revision: 0, ...body } });
  const post = (body = {}, member = '42') => request('/api/me/project/updates', { member, method: 'POST', body: { text: 'First milestone https://example.org/demo', requestId: randomUUID(), ...body } });
  const profile = async (member = '42', viewer = '42') => request('/api/profile', { member: viewer, query: { key: await profileKey(member) } });
  return { sqlite, db, doc, env, request, project, post, profile };
}

projectTest('migration preserves legacy posts and is never applied by an HTTP request', async t => {
  const f = fixture(t, false);
  assert.equal((await f.profile()).status, 200);
  assert.equal((await f.profile()).body.projectsAvailable, false);
  assert.equal((await f.project()).status, 503);
  assert.deepEqual(f.sqlite.prepare('PRAGMA table_info(profile_updates)').all().map(c => c.name), ['seq', 'member_id', 'request_id', 'day', 'body']);
  assert.equal(f.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'member_projects'").get(), undefined);
  f.sqlite.exec(migration);
  assert.equal(await projectsAvailable(f.db), true);
  const old = f.sqlite.prepare('SELECT * FROM profile_updates').get();
  assert.equal(old.kind, 'legacy'); assert.equal(old.body, 'An earlier personal note. https://example.org/old');
  assert.equal(old.day, '11/1/26'); assert.equal(old.revision, 1);
  assert.equal((await f.project()).status, 200);
});

projectTest('profile pages and APIs require membership and same-page data requests', async t => {
  const f = fixture(t);
  const signedOut = await f.request('/profile', { member: null });
  assert.match(signedOut.body, /Sign in with Discord/); assert.doesNotMatch(signedOut.body, /id="project-form"/);
  assert.equal((await f.request('/api/profile', { member: null })).status, 401);
  assert.equal((await f.request('/api/profile', { headers: { 'X-Catalog-Page': '' } })).status, 403);
  assert.equal((await f.request('/api/profile', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await f.project({}, '99')).status, 403);
  const unavailable = await f.request('/api/profile', { query: { key: 'a'.repeat(64) } });
  assert.equal(unavailable.status, 404);
});

projectTest('projects validate input, belong to the session owner, and use revision checks', async t => {
  const f = fixture(t);
  assert.equal((await f.project({ title: '' })).status, 400);
  assert.equal((await f.project({ title: 'a'.repeat(121) })).status, 400);
  assert.equal((await f.project({ links: ['javascript:alert(1)'] })).status, 400);
  assert.equal((await f.project({ links: ['https://user:pass@example.org'] })).status, 400);
  assert.equal((await f.project({ links: Array(7).fill('https://example.org/') })).status, 400);
  assert.equal((await f.project({ memberId: '44' })).status, 200);
  assert.equal((await f.profile('44')).body.project, null);
  assert.equal((await f.project()).status, 409);
  const saved = await f.project({ revision: 1, title: 'A better robot' });
  assert.equal(saved.body.project.revision, 2);
  assert.equal((await f.project({ revision: 1 })).status, 409);
  const view = await f.profile('42', '44');
  assert.equal(view.body.project.title, 'A better robot'); assert.equal(view.body.canEdit, false);
});

projectTest('new project posts are separate from introductions and visible to other members', async t => {
  const f = fixture(t);
  assert.equal((await f.post()).status, 403);
  await f.project();
  assert.equal((await f.post({ text: '' })).status, 400);
  assert.equal((await f.post({ text: 'x'.repeat(4001) })).status, 400);
  const requestId = randomUUID();
  const posted = await f.post({ requestId, memberId: '44', day: '1/1/90' });
  assert.equal(posted.status, 200); assert.notEqual(posted.body.update.day, '1/1/90');
  assert.equal((await f.post({ requestId })).body.update.id, posted.body.update.id);
  assert.equal((await f.post({ requestId, text: 'Different content' })).status, 409);
  const profile = await f.profile('42', '44');
  assert.equal(profile.body.updates.length, 1); assert.equal(profile.body.legacyUpdates.length, 1);
  assert.equal(profile.body.person.intro, 'My original introduction.');
  assert.equal(profile.body.updates[0].links[0].href, 'https://example.org/demo');
  const listing = await f.request('/api/directory');
  const card = listing.body.entries.find(p => p.you);
  assert.equal(card.project.title, 'A useful robot'); assert.deepEqual(card.updateDates, ['11/1/26']);
  assert.doesNotMatch(JSON.stringify(listing.body), /First milestone/);
  const detail = await f.request('/api/entry', { query: { key: card.key, v: listing.body.version } });
  assert.equal(detail.body.updates.length, 1); assert.match(detail.body.updates[0].body, /earlier personal note/);
  assert.equal((await f.request('/api/me/updates', { method: 'POST', body: {} })).status, 409);
});

projectTest('only owners can edit or delete posts; stale edits cannot overwrite or resurrect them', async t => {
  const f = fixture(t); await f.project();
  const requestId = randomUUID();
  const { body: { update } } = await f.post({ requestId });
  const path = '/api/me/updates/' + update.id;
  assert.equal((await f.request(path, { member: '44', method: 'PATCH', body: { revision: 1, text: 'Hijack' } })).status, 409);
  assert.equal((await f.request(path, { method: 'PATCH', body: { revision: 1, text: 'Updated https://drive.google.com/' } })).status, 200);
  assert.equal((await f.request(path, { method: 'PATCH', body: { revision: 1, text: 'Stale' } })).status, 409);
  const edited = (await f.profile()).body.updates[0];
  assert.equal(edited.revision, 2); assert.equal(edited.id, update.id); assert.equal(edited.day, update.day);
  assert.equal((await f.request(path, { member: '44', method: 'DELETE', body: { revision: 2 } })).status, 409);
  assert.equal((await f.request(path, { method: 'DELETE', body: { revision: 2 } })).status, 200);
  assert.equal((await f.profile()).body.updates.length, 0);
  assert.equal((await f.post({ requestId })).status, 409);
  assert.equal(f.sqlite.prepare('SELECT body FROM profile_updates WHERE seq = ?').get(update.id).body, '');
  const legacy = (await f.profile()).body.legacyUpdates[0];
  assert.equal((await f.request('/api/me/updates/' + legacy.id, { method: 'PATCH', body: { revision: legacy.revision, text: 'Corrected personal note' } })).status, 200);
  assert.equal((await f.profile()).body.legacyUpdates[0].body, 'Corrected personal note');
});

projectTest('project pages paginate by original posting order, including after edits and deletions', async t => {
  const f = fixture(t); await f.project();
  for (let i = 0; i < 24; i++) await f.post({ text: 'Note ' + i });
  const page = (await f.profile()).body;
  assert.equal(page.updates.length, 20); assert.equal(page.updates[0].body, 'Note 23');
  const oldestOnPage = page.updates.at(-1);
  await f.request('/api/me/updates/' + oldestOnPage.id, { method: 'DELETE', body: { revision: 1 } });
  const older = await f.request('/api/project-updates', { query: { key: await profileKey('42'), before: page.next } });
  assert.deepEqual(older.body.updates.map(u => u.body), ['Note 3', 'Note 2', 'Note 1', 'Note 0']);
  assert.equal(older.body.next, null);
  assert.equal((await f.request('/api/project-updates', { query: { key: await profileKey('42'), before: 'oops' } })).status, 400);
});

projectTest('profiles stay stable through imports and renames, and respect redactions and opt-outs', async t => {
  const f = fixture(t); await f.project(); await f.post();
  const originalKey = (await f.request('/api/directory')).body.entries.find(p => p.you).catalogProfileUrl;
  f.doc.students[0].name = 'Renamed'; f.doc.students[0].discord = 'new_handle';
  f.doc.students[0].intro = 'A refreshed introduction.'; f.doc.students.reverse();
  const view = (await f.profile()).body;
  assert.equal(view.person.name, 'Renamed'); assert.equal(view.project.title, 'A useful robot'); assert.equal(view.updates.length, 1);
  assert.equal((await f.request('/api/directory')).body.entries.find(p => p.you).catalogProfileUrl, originalKey);
  f.doc.students.find(p => p.id === '42').age = 17;
  f.doc.students.find(p => p.id === '42').intro = 'I am 17. Building things.';
  f.doc.students.find(p => p.id === '42').cuts = { age: [['I am 17. ', '']] };
  f.sqlite.prepare("INSERT INTO additions (member_id, links, contact, hide) VALUES ('42', '[]', '[]', '[\"age\"]')").run();
  const hidden = (await f.profile('42', '44')).body;
  assert.equal(hidden.person.age, null); assert.doesNotMatch(hidden.person.intro, /17/);
  f.doc.optOut.push('42'); assert.equal((await f.profile()).status, 404);
});

projectTest('omission records block all project writes and reads even with a stale directory', async t => {
  const f = fixture(t); await f.project(); const requestId = randomUUID(); const note = await f.post({ requestId });
  f.sqlite.prepare("INSERT INTO catalog_omissions VALUES ('42')").run();
  assert.equal((await f.profile()).status, 404);
  assert.notEqual((await f.project({ revision: 1 })).status, 200);
  assert.equal((await f.post()).status, 403);
  assert.equal((await f.post({ requestId })).status, 403);
  assert.notEqual((await f.request('/api/me/updates/' + note.body.update.id, { method: 'PATCH', body: { text: 'No', revision: 1 } })).status, 200);
});

projectTest('malformed writes, cross-origin requests, and unsafe cursors are refused', async t => {
  const f = fixture(t);
  const path = '/api/me/project';
  assert.equal((await f.request(path, { method: 'POST', body: {}, headers: { Origin: 'https://another.example' } })).status, 403);
  assert.equal((await f.request(path, { method: 'POST', body: {}, headers: { Origin: 'null' } })).status, 403);
  assert.equal((await f.request(path, { method: 'POST', body: {}, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  for (const body of [null, [], 'text', 1]) {
    assert.equal((await f.request(path, { method: 'POST', body })).status, 400);
  }
  await f.project();
  for (const requestId of [[randomUUID()], {}, 42]) assert.equal((await f.post({ requestId })).status, 400);
  assert.equal((await f.request('/api/project-updates', { query: { key: await profileKey('42'), before: '9007199254740993' } })).status, 400);
  assert.equal((await f.request('/api/me/updates/9007199254740993', { method: 'DELETE', body: { revision: 1 } })).status, 400);
  assert.equal((await f.project({ description: 'x'.repeat(25 * 1024) })).status, 413);
});

projectTest('legacy reads remain filtered if project metadata is missing', async t => {
  const f = fixture(t);
  // Simulate schema drift before any feature-availability cache has been populated.
  f.sqlite.exec('DROP TABLE member_projects');
  f.sqlite.prepare("INSERT INTO profile_updates (member_id, request_id, day, body, kind) VALUES ('42', 'project', '11/2/26', 'Project only', 'project')").run();
  f.sqlite.prepare("INSERT INTO profile_updates (member_id, request_id, day, body, kind, deleted) VALUES ('42', 'deleted', '11/3/26', '', 'legacy', 1)").run();
  assert.equal(await projectsAvailable(f.db), false);
  assert.equal((await updatesFor(f.db, '42')).length, 1);
  assert.deepEqual([...(await updateDates(f.db, ['42'])).values()], [['11/1/26']]);
  assert.equal((await f.profile()).body.legacyUpdates.length, 1);
});

projectTest('HTML scripts use fresh nonces and browser modules remain behind authentication', async t => {
  const f = fixture(t);
  const html = await f.request('/profile');
  assert.match(html.body, /<script nonce="[A-Za-z0-9_-]+"/);
  for (const path of ['/profile.js', '/catalog-client.js']) {
    assert.equal((await f.request(path, { member: null })).status, 401);
    assert.equal((await f.request(path)).status, 200);
  }
  const first = await worker.fetch(new Request(origin + '/'), f.env);
  const second = await worker.fetch(new Request(origin + '/'), f.env);
  const policy = first.headers.get('Content-Security-Policy');
  const scriptPolicy = /script-src ([^;]+)/.exec(policy)[1];
  assert.doesNotMatch(scriptPolicy, /unsafe-inline/);
  const nonce = /'nonce-([^']+)'/.exec(scriptPolicy)[1];
  assert.match(await first.text(), new RegExp('<script nonce="' + nonce + '"'));
  assert.notEqual(policy, second.headers.get('Content-Security-Policy'));
});

test('concurrent profile lookups share one immutable-document index', async () => {
  const doc = { students: [{ id: '42' }, { id: '44' }] };
  const first = profileIndex(doc);
  assert.equal(profileIndex(doc), first);
  const index = await first;
  assert.equal(index.byKey.get(index.byMember.get('42')), '42');
  assert.notEqual(profileIndex({ students: doc.students }), first);
});
