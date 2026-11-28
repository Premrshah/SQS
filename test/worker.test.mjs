// Tests for the sign-in gate. Discord is faked; nothing here touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.js';

const ORIGIN = 'https://catalog.test';
const GUILD = '1559963543581753444';
const ROLE = '1562547362524831805';
const REAL_DIRECTORY = JSON.stringify({
  updated: '2026-11-28',
  source: { channelUrl: 'https://discord.com/channels/111/222', lastMessageId: '999' },
  optOut: ['3', 'left_by_handle'],
  students: [
    { id: '1', name: 'Older', discord: 'older', age: 17, intro: 'first', subjects: ['Physics'], posted: '2026-09-01', messageIds: ['501', '502'],
      links: [{ label: 'GitHub', url: 'https://example.com/a' }, { label: 'Bad', url: 'javascript:alert(1)' }],
      contact: [{ label: 'Email', value: 'older@example.com' }],
      matches: [{ id: '2', why: 'a reason meant only for Older' }] },
    { id: '2', name: 'Newer', discord: 'newer', intro: 'second', subjects: [], posted: '2026-11-01', messageIds: [] },
    { id: '3', name: 'Opted Out', discord: 'gone', intro: 'should never leave the server', posted: '2026-10-01' },
    { id: '4', name: 'Also Out', discord: 'left_by_handle', intro: 'should never leave the server', posted: '2026-10-02' },
  ],
});

function makeEnv(overrides = {}) {
  const assets = {
    '/index.html': '<h1>directory page</h1>',
    '/login.html': '<h1>sign-in page</h1>',
    '/demo.json': '{"demo":true,"students":[]}',
  };
  return {
    DISCORD_CLIENT_ID: 'client-id',
    DISCORD_CLIENT_SECRET: 'client-secret',
    DISCORD_GUILD_ID: GUILD,
    SESSION_SECRET: 's'.repeat(40),
    ASSETS: {
      fetch: async (url) => {
        const body = assets[new URL(url).pathname];
        return new Response(body ?? 'missing', { status: body ? 200 : 404 });
      },
    },
    DIRECTORY: { get: async (key) => (key === 'directory' ? REAL_DIRECTORY : null) },
    ...overrides,
  };
}

// Each OAuth `code` stands for a different kind of Discord account.
const ACCOUNTS = {
  member: { status: 200, body: { user: { id: '42', username: 'maya' }, pending: false, roles: ['700', ROLE] } },
  norole: { status: 200, body: { user: { id: '44', username: 'visitor' }, pending: false, roles: ['700'] } },
  pending: { status: 200, body: { user: { id: '43', username: 'newbie' }, pending: true } },
  stranger: { status: 404, body: { message: 'Unknown Guild', code: 10004 } },
  ratelimited: { status: 429, body: { message: 'You are being rate limited.' } },
};

function fakeDiscord(t) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = String(input);
    calls.push(url);
    const reply = (status, body) => new Response(JSON.stringify(body), { status });
    if (url === 'https://discord.com/api/v10/oauth2/token') {
      const form = new URLSearchParams(init.body);
      assert.equal(form.get('client_id'), 'client-id');
      assert.equal(form.get('client_secret'), 'client-secret');
      assert.equal(form.get('redirect_uri'), ORIGIN + '/auth/callback');
      if (form.get('code') === 'bad-code') return reply(400, { error: 'invalid_grant' });
      return reply(200, { access_token: 'token:' + form.get('code') });
    }
    if (url === `https://discord.com/api/v10/users/@me/guilds/${GUILD}/member`) {
      const account = ACCOUNTS[init.headers.Authorization.replace('Bearer token:', '')];
      return reply(account.status, account.body);
    }
    throw new Error('Unexpected request to ' + url);
  });
  return calls;
}

// A request as the catalog page makes it. Pass `headers` to imitate something else.
function get(env, path, cookies = '', headers = { 'X-Catalog-Page': '1', 'Sec-Fetch-Site': 'same-origin' }) {
  return worker.fetch(new Request(ORIGIN + path, { headers: { ...headers, ...(cookies ? { Cookie: cookies } : {}) } }), env);
}

function cookiesFrom(response) {
  return response.headers.getSetCookie()
    .map((line) => line.split(';')[0])
    .filter((pair) => !pair.endsWith('='))
    .join('; ');
}

// Runs the whole sign-in round trip for the given kind of account.
async function signIn(env, code) {
  const start = await get(env, '/auth/login');
  const state = new URL(start.headers.get('Location')).searchParams.get('state');
  const response = await get(env, `/auth/callback?code=${code}&state=${encodeURIComponent(state)}`, cookiesFrom(start));
  return { response, cookies: cookiesFrom(response) };
}

test('signed-out visitors only ever get the sign-in page', async () => {
  const env = makeEnv();
  const home = await get(env, '/');
  assert.equal(await home.text(), '<h1>sign-in page</h1>');

  const api = await get(env, '/api/directory');
  assert.equal(api.status, 401);
  assert.doesNotMatch(await api.text(), /Older|Newer/);
});

test('files are not reachable directly', async () => {
  const env = makeEnv();
  for (const path of ['/index.html', '/demo.json', '/login.html', '/worker.js', '/.dev.vars', '/private/directory.json']) {
    assert.equal((await get(env, path)).status, 404, path);
  }
});

test('the sign-in link asks Discord only for server membership', async () => {
  const start = await get(makeEnv(), '/auth/login');
  assert.equal(start.status, 302);
  const target = new URL(start.headers.get('Location'));
  assert.equal(target.origin + target.pathname, 'https://discord.com/oauth2/authorize');
  assert.equal(target.searchParams.get('client_id'), 'client-id');
  assert.equal(target.searchParams.get('scope'), 'guilds.members.read');
  assert.equal(target.searchParams.get('redirect_uri'), ORIGIN + '/auth/callback');
  assert.match(start.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax; Max-Age=600; Secure$/);
});

test('local aliases are sent to localhost, the one address registered with Discord', async () => {
  const env = makeEnv();
  for (const [from, to] of [
    ['http://127.0.0.1:8787/', 'http://localhost:8787/'],
    ['http://127.0.0.1:8787/auth/login', 'http://localhost:8787/auth/login'],
    ['http://[::1]:8787/?denied=failed', 'http://localhost:8787/?denied=failed'],
  ]) {
    const response = await worker.fetch(new Request(from), env);
    assert.equal(response.status, 302, from);
    assert.equal(response.headers.get('Location'), to);
    assert.deepEqual(response.headers.getSetCookie(), []);
  }

  const start = await worker.fetch(new Request('http://localhost:8787/auth/login'), env);
  const target = new URL(start.headers.get('Location'));
  assert.equal(target.searchParams.get('redirect_uri'), 'http://localhost:8787/auth/callback');
});

test('a server member gets in and sees the directory', async (t) => {
  fakeDiscord(t);
  const env = makeEnv();
  const { response, cookies } = await signIn(env, 'member');
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), '/');
  assert.match(cookies, /^sqs_session=/);

  assert.equal(await (await get(env, '/', cookies)).text(), '<h1>directory page</h1>');
  const api = await get(env, '/api/directory', cookies);
  assert.equal(api.status, 200);
  assert.equal(api.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual((await api.json()).students.map((student) => student.name), ['Newer', 'Older']);
});

test('the directory goes out trimmed to what the page shows', async (t) => {
  fakeDiscord(t);
  const env = makeEnv();
  const { cookies } = await signIn(env, 'member');
  const text = await (await get(env, '/api/directory', cookies)).text();
  const data = JSON.parse(text);

  // People who opted out, by id or by handle, are removed on the server.
  assert.doesNotMatch(text, /Opted Out|Also Out|should never leave/);
  // No sync bookkeeping, opt-out list, internal ids or dates.
  assert.deepEqual(Object.keys(data).sort(), ['demo', 'students', 'suggested']);
  assert.doesNotMatch(text, /optOut|lastMessageId|posted|2026-|"id"|messageIds|matches/);
  // Suggestions made to someone else are never sent to this viewer.
  assert.deepEqual(data.suggested, []);
  assert.doesNotMatch(text, /meant only for Older/);

  assert.deepEqual(data.students[1], {
    name: 'Older',
    discord: 'older',
    age: 17,
    location: null,
    subjects: ['Physics'],
    intro: 'first',
    links: [{ label: 'GitHub', url: 'https://example.com/a' }],
    contact: [{ label: 'Email', value: 'older@example.com' }],
    introUrl: 'https://discord.com/channels/111/222/501',
  });
  assert.equal(data.students[0].introUrl, null);
});

test('the directory is only handed to the catalog page itself', async (t) => {
  fakeDiscord(t);
  const env = makeEnv();
  const { cookies } = await signIn(env, 'member');

  const attempts = {
    'address typed into the browser': { 'Sec-Fetch-Site': 'none' },
    'a plain script with a copied cookie': {},
    'another website': { 'X-Catalog-Page': '1', 'Sec-Fetch-Site': 'cross-site' },
  };
  for (const [name, headers] of Object.entries(attempts)) {
    const response = await get(env, '/api/directory', cookies, headers);
    assert.equal(response.status, 403, name);
    assert.doesNotMatch(await response.text(), /Older|Newer/, name);
  }
  // Browsers too old to send Sec-Fetch-Site still work.
  assert.equal((await get(env, '/api/directory', cookies, { 'X-Catalog-Page': '1' })).status, 200);
});

test('each member can only load the directory so many times a minute', async (t) => {
  fakeDiscord(t);
  const log = t.mock.method(console, 'log', () => {});
  const counts = {};
  const env = makeEnv({
    RATE_LIMITER: { limit: async ({ key }) => ({ success: (counts[key] = (counts[key] || 0) + 1) <= 3 }) },
  });
  const { cookies } = await signIn(env, 'member');

  for (let i = 0; i < 3; i++) assert.equal((await get(env, '/api/directory', cookies)).status, 200);
  const blocked = await get(env, '/api/directory', cookies);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('Retry-After'), '60');
  assert.doesNotMatch(await blocked.text(), /Older|Newer/);

  // Counted per Discord account, and going over is logged with that account.
  assert.deepEqual(Object.keys(counts), ['directory:42']);
  assert.ok(log.mock.calls.some((call) => /Rate limit reached by Discord user 42/.test(call.arguments[0])));

  // Requests that are refused for other reasons do not use up the allowance.
  await get(env, '/api/directory');
  await get(env, '/api/directory', cookies, {});
  assert.equal(counts['directory:42'], 4);
});

test('crawlers are told to stay out', async () => {
  const response = await get(makeEnv(), '/robots.txt');
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'User-agent: *\nDisallow: /\n');
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex, nofollow');
});

test('someone who is not in the server is turned away', async (t) => {
  fakeDiscord(t);
  const env = makeEnv();
  const { response, cookies } = await signIn(env, 'stranger');
  assert.equal(response.headers.get('Location'), '/?denied=not_member');
  assert.equal(cookies, '');
  assert.equal((await get(env, '/api/directory', cookies)).status, 401);
});

test('someone who has not finished joining is turned away', async (t) => {
  fakeDiscord(t);
  const { response, cookies } = await signIn(makeEnv(), 'pending');
  assert.equal(response.headers.get('Location'), '/?denied=pending');
  assert.equal(cookies, '');
});

test('when a role is required, members without it are turned away', async (t) => {
  fakeDiscord(t);
  const env = makeEnv({ DISCORD_ROLE_ID: ROLE });

  const without = await signIn(env, 'norole');
  assert.equal(without.response.headers.get('Location'), '/?denied=no_role');
  assert.equal(without.cookies, '');

  const withRole = await signIn(env, 'member');
  assert.equal(withRole.response.headers.get('Location'), '/');
  assert.equal((await get(env, '/api/directory', withRole.cookies)).status, 200);

  // With no role configured, being in the server is enough.
  const open = await signIn(makeEnv(), 'norole');
  assert.equal(open.response.headers.get('Location'), '/');
});

test('changing the required role ends sessions issued under the old rule', async (t) => {
  fakeDiscord(t);
  const before = await signIn(makeEnv(), 'norole');
  assert.equal((await get(makeEnv(), '/api/directory', before.cookies)).status, 200);
  assert.equal((await get(makeEnv({ DISCORD_ROLE_ID: ROLE }), '/api/directory', before.cookies)).status, 401);

  const after = await signIn(makeEnv({ DISCORD_ROLE_ID: ROLE }), 'member');
  assert.equal((await get(makeEnv({ DISCORD_ROLE_ID: '999' }), '/api/directory', after.cookies)).status, 401);
});

test('the viewer is told which entry is theirs, and nothing else about who is who', async (t) => {
  fakeDiscord(t);
  const directoryWith = (students, extra = {}) => ({
    DIRECTORY: { get: async () => JSON.stringify({ students, ...extra }) },
  });
  const load = async (env) => {
    const { cookies } = await signIn(env, 'member'); // Discord id 42, handle "maya"
    const text = await (await get(env, '/api/directory', cookies)).text();
    assert.doesNotMatch(text, /"id"|"42"/);
    return JSON.parse(text).students;
  };

  const byId = await load(makeEnv(directoryWith([
    { id: '7', name: 'Someone Else', discord: 'else', intro: 'x' },
    { id: '42', name: 'Maya', discord: 'renamed_since', intro: 'x' },
  ])));
  assert.deepEqual(byId.map((student) => [student.name, student.you]), [['Someone Else', undefined], ['Maya', true]]);

  // An entry filed without a Discord id is matched by handle instead.
  const byHandle = await load(makeEnv(directoryWith([{ id: 'u:maya', name: 'Maya', discord: 'Maya', intro: 'x' }])));
  assert.equal(byHandle[0].you, true);

  // Someone with no entry, or who opted out, simply has none marked.
  assert.ok((await load(makeEnv(directoryWith([{ id: '7', name: 'Someone Else', intro: 'x' }])))).every((student) => !student.you));
  assert.deepEqual(await load(makeEnv(directoryWith([{ id: '42', name: 'Maya', intro: 'x' }], { optOut: ['42'] }))), []);

  // Demo data has nobody real in it, so its first entry stands in.
  const demo = await load(makeEnv(directoryWith([{ id: 'demo-01', name: 'First', intro: 'x' }, { id: 'demo-02', name: 'Second', intro: 'x' }], { demo: true })));
  assert.deepEqual(demo.map((student) => Boolean(student.you)), [true, false]);
});

test('the viewer gets their own suggested people, with reasons, and only theirs', async (t) => {
  fakeDiscord(t);
  const doc = {
    optOut: ['9'],
    students: [
      { id: '7', name: 'Good Match', intro: 'x', posted: '2026-01-03', matches: [{ id: '42', why: 'shown only to Good Match' }] },
      { id: '9', name: 'Opted Out', intro: 'x', posted: '2026-01-02' },
      { id: '42', name: 'Maya', intro: 'x', posted: '2026-01-01', matches: [
        { id: '9', why: 'points at someone who opted out' },
        { id: '42', why: 'points at themselves' },
        { id: 'nobody', why: 'points at nobody' },
        { id: '7', why: 'You both build small robots.' },
      ] },
    ],
  };
  const env = makeEnv({ DIRECTORY: { get: async () => JSON.stringify(doc) } });
  const { cookies } = await signIn(env, 'member'); // Discord id 42
  const text = await (await get(env, '/api/directory', cookies)).text();
  const data = JSON.parse(text);

  assert.deepEqual(data.suggested, [{ index: 0, why: 'You both build small robots.' }]);
  assert.equal(data.students[data.suggested[0].index].name, 'Good Match');
  assert.doesNotMatch(text, /shown only to Good Match|opted out|themselves|nobody/);
});

test('Discord errors never let anyone in', async (t) => {
  fakeDiscord(t);
  for (const code of ['ratelimited', 'bad-code']) {
    const { response, cookies } = await signIn(makeEnv(), code);
    assert.equal(response.headers.get('Location'), '/?denied=failed', code);
    assert.equal(cookies, '', code);
  }
});

test('a callback without the matching state is rejected before calling Discord', async (t) => {
  const calls = fakeDiscord(t);
  const env = makeEnv();
  const start = await get(env, '/auth/login');

  const wrongState = await get(env, '/auth/callback?code=member&state=forged', cookiesFrom(start));
  assert.equal(wrongState.headers.get('Location'), '/?denied=failed');
  const noCookie = await get(env, '/auth/callback?code=member&state=forged');
  assert.equal(noCookie.headers.get('Location'), '/?denied=failed');
  const cancelled = await get(env, '/auth/callback?error=access_denied', cookiesFrom(start));
  assert.equal(cancelled.headers.get('Location'), '/?denied=cancelled');
  assert.deepEqual(calls, []);
});

test('forged, tampered and foreign sessions are rejected', async (t) => {
  fakeDiscord(t);
  const env = makeEnv();
  const { cookies } = await signIn(env, 'member');
  const [payload, signature] = cookies.replace('sqs_session=', '').split('.');

  const forgedPayload = btoa(JSON.stringify({ id: '1', guild: GUILD, exp: Date.now() + 1e9 })).replace(/=+$/, '');
  const attempts = {
    'forged payload, old signature': `sqs_session=${forgedPayload}.${signature}`,
    'no signature': `sqs_session=${payload}`,
    'empty signature': `sqs_session=${payload}.`,
    garbage: 'sqs_session=not-a-session',
  };
  for (const [name, cookie] of Object.entries(attempts)) {
    assert.equal((await get(env, '/api/directory', cookie)).status, 401, name);
  }

  // A session signed with another secret, or issued for another server, is worthless here.
  assert.equal((await get(makeEnv({ SESSION_SECRET: 'x'.repeat(40) }), '/api/directory', cookies)).status, 401);
  assert.equal((await get(makeEnv({ DISCORD_GUILD_ID: '999' }), '/api/directory', cookies)).status, 401);
});

test('sessions expire after a week, forcing a fresh membership check', async (t) => {
  fakeDiscord(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-28T12:00:00Z') });
  const env = makeEnv();
  const { cookies } = await signIn(env, 'member');

  t.mock.timers.tick(6 * 24 * 60 * 60 * 1000);
  assert.equal((await get(env, '/api/directory', cookies)).status, 200);
  t.mock.timers.tick(2 * 24 * 60 * 60 * 1000);
  assert.equal((await get(env, '/api/directory', cookies)).status, 401);
  assert.equal(await (await get(env, '/', cookies)).text(), '<h1>sign-in page</h1>');
});

test('signing out clears the session', async (t) => {
  fakeDiscord(t);
  const env = makeEnv();
  await signIn(env, 'member');
  const out = await get(env, '/auth/logout');
  assert.equal(out.status, 302);
  assert.match(out.headers.getSetCookie()[0], /^sqs_session=; .*Max-Age=0/);
});

test('the demo entries show until real data is synced', async (t) => {
  fakeDiscord(t);
  const env = makeEnv({ DIRECTORY: { get: async () => null } });
  const { cookies } = await signIn(env, 'member');
  assert.deepEqual(await (await get(env, '/api/directory', cookies)).json(), { demo: true, students: [], suggested: [] });
});

test('a misconfigured deployment fails closed', async () => {
  for (const broken of [{ SESSION_SECRET: '' }, { SESSION_SECRET: 'short' }, { DISCORD_GUILD_ID: undefined }, { DISCORD_CLIENT_SECRET: undefined }]) {
    const response = await get(makeEnv(broken), '/');
    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /directory page|sign-in page/);
  }
});
