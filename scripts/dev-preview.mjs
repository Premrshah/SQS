// Local-only preview adapter: fictional records, an isolated SQLite file, no cloud credentials.
// This file is never imported by or deployed with the Cloudflare Worker.
import { createServer } from 'node:http';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import worker from '../worker.js';
import { catalogSchema } from '../catalog-storage.js';
import { profileKey } from '../profile-identity.js';
import { d1Adapter } from './sqlite-adapter.mjs';
import { previewBanner, previewRequestAllowed } from './preview-http.mjs';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
mkdirSync('private', { recursive: true });
const sqlite = new DatabaseSync('private/preview.sqlite');
for (const sql of catalogSchema) sqlite.exec(sql);
if (!sqlite.prepare('PRAGMA table_info(profile_updates)').all().some(column => column.name === 'kind')) {
  sqlite.exec(readFileSync('migrations/0001_member_projects.sql', 'utf8'));
}
const db = d1Adapter(sqlite);

const directory = JSON.parse(readFileSync('public/demo.json', 'utf8'));
const identifiers = new Map(directory.students.map((person, index) => [person.id, String(900000000000000001n + BigInt(index))]));
directory.demo = false; // Allow editing only inside this isolated adapter.
directory.students.forEach(person => {
  person.id = identifiers.get(person.id);
  person.matches = (person.matches || []).map(id => identifiers.get(id));
});
const first = directory.students[0], second = directory.students[1];
const seed = sqlite.prepare('INSERT OR IGNORE INTO member_projects (member_id, title, description, links) VALUES (?, ?, ?, ?)');
seed.run(first.id, 'Making neural networks a little less mysterious', 'I’m building a small, visual guide to what happens inside a neural network. The goal: help someone understand a feature before they have to read the paper.\n\nThis week I’m turning my interpretability experiments into a demo people can actually try.', JSON.stringify([{ label: 'Project notes', url: 'https://docs.google.com/' }, { label: 'Code & experiments', url: 'https://github.com/' }]));
seed.run(second.id, 'A backyard window into space', 'A low-cost astrophotography setup, built and documented one clear night at a time.', JSON.stringify([{ label: 'Observation notebook', url: 'https://drive.google.com/' }]));
const note = sqlite.prepare('INSERT OR IGNORE INTO profile_updates (member_id, request_id, day, body, kind) VALUES (?, ?, ?, ?, ?)');
// A sentinel prevents sample posts from being restored after you delete them in the preview.
sqlite.exec('CREATE TABLE IF NOT EXISTS preview_seed (version INTEGER PRIMARY KEY)');
if (!sqlite.prepare('SELECT version FROM preview_seed WHERE version = 1').get()) {
  note.run(first.id, 'preview-legacy', '11/20/26', 'A small personal update: started a paper-reading group. Looking for people who like asking too many questions!', 'legacy');
  note.run(first.id, 'preview-first', '11/25/26', 'First milestone: reproduced the toy-model experiment! I can now track a feature through the network instead of guessing what it means.\n\nKeeping my research notes here: https://docs.google.com/\n\nNext up: make the visual explanation work for someone seeing this for the first time.', 'project');
  note.run(second.id, 'preview-space', '11/27/26', 'Finally got a clear night. The new mount is much steadier, and I’m putting together a side-by-side comparison for the notebook.', 'project');
  note.run(first.id, 'preview-latest', '11/28/26', 'The first interactive prototype is ready for feedback. You can follow a single feature from input to output, step by step.\n\nI learned that the explanation needs to be simpler than the experiment. Trying a new diagram this weekend.\n\nDemo and code: https://github.com/', 'project');
  sqlite.prepare('INSERT INTO preview_seed VALUES (1)').run();
}

const secret = randomBytes(32).toString('hex');
const env = {
  DISCORD_CLIENT_ID: 'local-fictional-preview', DISCORD_CLIENT_SECRET: 'unused-local-preview',
  DISCORD_GUILD_ID: 'local-preview', SESSION_SECRET: secret, DB: db,
  DIRECTORY: { get: async key => key === 'directory' ? JSON.stringify(directory) : null },
  ASSETS: { fetch: async input => {
    const path = new URL(input).pathname;
    if (!['/index.html', '/profile.html', '/login.html', '/privacy.html', '/demo.json', '/embed.png', '/profile.js', '/catalog-client.js'].includes(path)) return new Response(null, { status: 404 });
    return new Response(readFileSync('public' + path));
  } },
};
function session(person) {
  const payload = Buffer.from(JSON.stringify({ id: person.id, name: person.discord, sid: randomBytes(24).toString('base64url'), guild: env.DISCORD_GUILD_ID, role: '', exp: Date.now() + 86400000 })).toString('base64url');
  return payload + '.' + createHmac('sha256', secret).update(payload).digest('base64url');
}
const port = Number(process.env.PORT || 8787);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer between 1 and 65535.');
const origin = 'http://localhost:' + port;
const server = createServer(async (incoming, outgoing) => {
  try {
    if (incoming.headers.host === '127.0.0.1:' + port && incoming.method === 'GET') {
      outgoing.writeHead(308, { Location: origin + incoming.url }).end();
      return;
    }
    if (!previewRequestAllowed(incoming.headers, origin)) {
      outgoing.writeHead(403).end('Local preview only.');
      return;
    }
    const url = new URL(incoming.url, origin);
    const previewIndex = /^\/__preview\/as\/(\d+)$/.exec(url.pathname);
    if (previewIndex) {
      const index = Number(previewIndex[1]);
      if (!directory.students[index]) { outgoing.writeHead(404).end(); return; }
      const requested = url.searchParams.get('return') || '/';
      const destination = /^\/profile#[0-9a-f]{64}$/.test(requested) ? requested : '/';
      outgoing.writeHead(302, { 'Set-Cookie': 'sqs_preview_member=' + index + '; HttpOnly; SameSite=Lax; Path=/', Location: destination }).end(); return;
    }
    const selected = Number(/(?:^|;\s*)sqs_preview_member=(\d+)/.exec(incoming.headers.cookie || '')?.[1] || 0);
    const person = directory.students[selected] || first;
    const headers = new Headers(incoming.headers);
    headers.set('Cookie', 'sqs_session=' + session(person));
    const chunks = []; let length = 0;
    for await (const chunk of incoming) { length += chunk.length; if (length > 128 * 1024) { outgoing.writeHead(413).end(); return; } chunks.push(chunk); }
    const request = new Request(url, { method: incoming.method, headers, ...(['GET', 'HEAD'].includes(incoming.method) ? {} : { body: Buffer.concat(chunks) }) });
    const response = await worker.fetch(request, env, { waitUntil(promise) { promise.catch(console.error); } });
    let body = Buffer.from(await response.arrayBuffer());
    if ((response.headers.get('Content-Type') || '').startsWith('text/html')) {
      const nonce = /'nonce-([^']+)'/.exec(response.headers.get('Content-Security-Policy') || '')?.[1] || '';
      const banner = previewBanner(directory.students, person.id, nonce);
      body = Buffer.from(body.toString().replace('<body>', '<body>' + banner));
    }
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(body);
  } catch (error) { console.error(error); outgoing.writeHead(500).end('Local preview error.'); }
});
server.listen(port, '127.0.0.1', async () => {
  console.log('Fictional local preview: ' + origin);
  console.log('Maya’s project: ' + origin + '/profile#' + await profileKey(first.id));
  console.log('Local edits persist in private/preview.sqlite. No Discord or Cloudflare connection is used.');
});
