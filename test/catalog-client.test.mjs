import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseHTML } from 'linkedom';
import { externalLink, requestJSON, updateCard } from '../public/catalog-client.js';
import { previewBanner, previewRequestAllowed } from '../scripts/preview-http.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));

function browser(t, html = '<!doctype html><html><body></body></html>') {
  const { window } = parseHTML(html);
  const globals = {
    document: window.document,
    window,
    location: { pathname: '/profile', hash: '#' + 'a'.repeat(64), reload() {} },
    sessionStorage: { setItem() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  return window;
}

function action(node, label) {
  const control = [...node.querySelectorAll('button')].find(button => button.textContent === label);
  assert.ok(control, 'Missing button: ' + label);
  control.click();
}

const initial = { id: 2, day: '11/1/26', body: 'Original note', revision: 1 };

test('member text cannot inject HTML, and link rendering rejects executable schemes', t => {
  browser(t);
  const body = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  const card = updateCard({ ...initial, body });
  assert.equal(card.querySelector('img,script'), null);
  assert.ok(card.textContent.includes(body));
  assert.equal(card.querySelector('button'), null);
  assert.equal(externalLink('Bad', 'javascript:alert(1)').tagName, 'SPAN');
  const safe = externalLink('Docs', 'https://docs.google.com/');
  assert.equal(safe.rel, 'noopener noreferrer');
  assert.equal(safe.target, '_blank');
});

test('editing uses one request and preserves a draft in another open editor', async t => {
  const window = browser(t);
  const changes = [];
  const first = updateCard(initial, { editable: true, onChange: update => changes.push(update) });
  const second = updateCard({ ...initial, id: 3 }, { editable: true });
  document.body.append(first, second);
  action(first, 'Edit'); action(second, 'Edit');
  first.querySelector('textarea').value = 'Corrected note';
  second.querySelector('textarea').value = 'Unsubmitted draft';
  const fetch = t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/me/updates/2'); assert.equal(options.method, 'PATCH');
    assert.deepEqual(JSON.parse(options.body), { text: 'Corrected note', revision: 1 });
    return Response.json({ update: { ...initial, body: 'Corrected note', revision: 2 } });
  });
  first.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await flush();
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(changes[0].revision, 2);
  assert.match(first.textContent, /Corrected note/);
  assert.equal(second.querySelector('textarea').value, 'Unsubmitted draft');
});

test('a rejected edit retains its draft and restores controls for retry', async t => {
  const window = browser(t);
  const card = updateCard(initial, { editable: true });
  document.body.append(card); action(card, 'Edit');
  card.querySelector('textarea').value = 'Keep this draft';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Reload before saving.' }, { status: 409 }));
  card.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await flush();
  assert.equal(card.querySelector('textarea').value, 'Keep this draft');
  assert.equal(card.querySelector('textarea').disabled, false);
  assert.match(card.querySelector('[role="alert"]').textContent, /Reload before saving/);
});

test('deleting requires explicit confirmation and sends the current revision', async t => {
  browser(t);
  let deleted = false;
  const card = updateCard(initial, { editable: true, onChange: value => { deleted = value === null; } });
  document.body.append(card);
  const fetch = t.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(options.method, 'DELETE');
    assert.deepEqual(JSON.parse(options.body), { revision: 1 });
    return Response.json({ ok: true });
  });
  action(card, 'Delete'); assert.equal(fetch.mock.callCount(), 0);
  action(card, 'Cancel'); assert.equal(fetch.mock.callCount(), 0);
  action(card, 'Delete'); action(card, 'Delete update'); await flush();
  assert.equal(fetch.mock.callCount(), 1); assert.equal(deleted, true); assert.equal(card.isConnected, false);
});

test('non-JSON server failures display a useful error instead of a parsing exception', async t => {
  browser(t);
  t.mock.method(globalThis, 'fetch', async () => new Response('Internal error', { status: 500 }));
  await assert.rejects(requestJSON('/api/profile'), /request could not be completed/);
});

test('posting and saving a project preserve drafts in other open forms', async t => {
  const window = browser(t, readFileSync(new URL('../public/profile.html', import.meta.url), 'utf8'));
  const project = { title: 'Test project', description: '', links: [], revision: 1 };
  const page = { person: { name: 'Test member', subjects: [], links: [], contact: [], intro: 'Intro', you: true },
    project, updates: [initial], legacyUpdates: [], next: null, canEdit: true, projectsAvailable: true };
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/api/profile') return Response.json(page);
    if (path === '/api/me/project/updates') return Response.json({ update: { ...initial, id: 3, body: JSON.parse(options.body).text } });
    if (path === '/api/me/project') return Response.json({ project: { ...project, title: JSON.parse(options.body).title, revision: 2 } });
    throw new Error('Unexpected request: ' + path);
  });
  await import('../public/profile.js?test=' + randomUUID());
  await flush();
  const originalCard = document.querySelector('[data-update-id="2"]');
  action(originalCard, 'Edit');
  originalCard.querySelector('textarea').value = 'Unsubmitted edit';
  document.getElementById('add-update').click();
  document.getElementById('update-text').value = 'New milestone';
  document.getElementById('compose').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await flush();
  assert.deepEqual([...document.querySelectorAll('#feed article')].map(node => node.dataset.updateId), ['3', '2']);
  assert.equal(originalCard.querySelector('textarea').value, 'Unsubmitted edit');
  document.getElementById('add-update').click();
  document.getElementById('update-text').value = 'Another draft';
  action(document.getElementById('project-actions'), 'Edit project');
  document.getElementById('project-title').value = 'Updated title';
  document.getElementById('project-form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await flush();
  assert.equal(document.getElementById('compose').hidden, false);
  assert.equal(document.getElementById('update-text').value, 'Another draft');
  assert.equal(originalCard.querySelector('textarea').value, 'Unsubmitted edit');
});

test('the local preview refuses foreign origins, DNS-rebinding hosts and cross-site requests', () => {
  const origin = 'http://localhost:8787';
  assert.equal(previewRequestAllowed({ host: 'localhost:8787' }, origin), true);
  assert.equal(previewRequestAllowed({ host: 'localhost:8787', origin, 'sec-fetch-site': 'same-origin' }, origin), true);
  assert.equal(previewRequestAllowed({ host: 'attacker.example:8787' }, origin), false);
  assert.equal(previewRequestAllowed({ host: 'localhost:8787', origin: 'https://attacker.example' }, origin), false);
  assert.equal(previewRequestAllowed({ host: 'localhost:8787', 'sec-fetch-site': 'cross-site' }, origin), false);
  const { document } = parseHTML(previewBanner([{ id: '1', name: '<script>bad</script>' }], '1', 'random-nonce'));
  assert.equal(document.querySelectorAll('script').length, 1);
  assert.equal(document.querySelector('script').getAttribute('nonce'), 'random-nonce');
  assert.equal(document.querySelector('option').textContent, '<script>bad</script>');
});
