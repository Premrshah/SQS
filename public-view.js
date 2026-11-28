// Everything about the directory that is allowed to leave the server is produced here:
// a page of summaries for the list, and one person's full intro and contact details on request.
// Discord ids, dates, the opt-out list, sync bookkeeping and other people's rankings never go out.
// It also checks and merges the links and contact details members add to their own entries.

export const PAGE_SIZE = 20;

// An intro at least this much longer than its opening is cut, and the rest is fetched on request.
const EXCERPT_MIN = 140;
const EXCERPT_MAX = 420;
const WORTH_HIDING = 80;

const isHttp = (url) => /^https?:\/\//i.test(String(url || ''));
const hasDiscordId = (student) => /^\d+$/.test(String(student.id || ''));

// Lowercase and strip accents, so "sofia" finds "Sofía".
const fold = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

// A cheap fingerprint of the stored directory. The page sends it back when it asks for one person's
// details, so a position in the list can never be mistaken for someone else after an update.
export function versionOf(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

// The opening of an intro: its first paragraph. A first paragraph that is only a greeting pulls in
// the next one, and a wall of text is cut at a sentence. Returns null when the intro is short
// enough to show whole.
export function excerptOf(text) {
  const paragraphs = text.split(/\n\s*\n/);
  let out = paragraphs.shift();
  while (out.length < EXCERPT_MIN && paragraphs.length) out += '\n\n' + paragraphs.shift();
  let ellipsis = false;
  if (out.length > EXCERPT_MAX) {
    const cut = out.slice(0, EXCERPT_MAX);
    const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('\n'));
    if (stop >= EXCERPT_MAX / 2) {
      out = cut.slice(0, stop + 1).trimEnd();
    } else {
      out = cut.slice(0, Math.max(cut.lastIndexOf(' '), EXCERPT_MAX / 2)).trimEnd();
      ellipsis = true;
    }
  }
  if (text.length - out.length < WORTH_HIDING) return null;
  return { text: out, ellipsis };
}

// The people who may be shown, newest first, and which of them (if any) is the viewer.
function prepare(doc, viewer) {
  doc = doc || {};
  viewer = viewer || {};
  const optOut = new Set(doc.optOut || []);
  const kept = (doc.students || [])
    .filter((student) => student && !optOut.has(student.id) && !optOut.has(student.discord))
    .sort((a, b) => String(b.posted || '').localeCompare(String(a.posted || '')));

  // The Discord id decides whose entry is whose, and it does not change when someone renames
  // themselves. The handle is only a fallback for entries filed without an id, so a renamed or
  // reused handle can never claim an entry that belongs to a different id.
  const viewerName = String(viewer.username || '').toLowerCase();
  let mine = viewer.id ? kept.findIndex((student) => student.id === viewer.id) : -1;
  if (mine === -1 && viewerName) {
    mine = kept.findIndex((student) => !hasDiscordId(student) && String(student.discord || '').toLowerCase() === viewerName);
  }
  // Demo data has nobody real in it, so the first demo entry stands in for the viewer.
  const standIn = mine === -1 && Boolean(doc.demo) && kept.length > 0;
  if (standIn) mine = 0;

  const channel = String((doc.source && doc.source.channelUrl) || '');
  const channelUrl = /^https:\/\/discord\.com\/channels\/\d+\/\d+\/?$/.test(channel) ? channel.replace(/\/$/, '') : null;
  return { doc, kept, mine, standIn, channelUrl };
}

// The Discord id of the viewer's own entry, or null if they have none. This is what a member's own
// additions are stored under, so the demo stand-in does not count.
export function ownEntryId(doc, viewer) {
  const { kept, mine, standIn } = prepare(doc, viewer);
  return mine !== -1 && !standIn ? kept[mine].id : null;
}

// ---------- links and contact details members add themselves ----------

export const MAX_ADDED_LINKS = 8;
export const MAX_ADDED_CONTACT = 5;
export const CONTACT_KINDS = ['Email', 'Instagram', 'X', 'Telegram', 'Phone', 'Other'];

const SITES = [
  [/(^|\.)github\.com$/, 'GitHub'], [/(^|\.)linkedin\.com$/, 'LinkedIn'], [/(^|\.)(x|twitter)\.com$/, 'X'],
  [/(^|\.)instagram\.com$/, 'Instagram'], [/(^|\.)(youtube\.com|youtu\.be)$/, 'YouTube'], [/(^|\.)substack\.com$/, 'Substack'],
  [/(^|\.)tiktok\.com$/, 'TikTok'], [/(^|\.)tumblr\.com$/, 'Tumblr'], [/^scholar\.google\.com$/, 'Google Scholar'],
  [/(^|\.)medium\.com$/, 'Medium'], [/(^|\.)devpost\.com$/, 'Devpost'], [/(^|\.)huggingface\.co$/, 'Hugging Face'],
  [/(^|\.)bsky\.app$/, 'Bluesky'], [/(^|\.)linktr\.ee$/, 'Linktree'],
];
// What a link is called on the page: the site's name if it is a well-known one, otherwise its address.
export function labelFor(url) {
  const host = new URL(url).hostname.toLowerCase();
  const known = SITES.find(([pattern]) => pattern.test(host));
  return known ? known[1] : host.replace(/^www\./, '');
}
const linkKey = (url) => String(url).replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').toLowerCase();

// Checks what a member sent (or what was stored) and returns it in a known-good shape:
// { value: { links: [{ label, url }], contact: [{ label, value }] } }, or { error } saying why not.
export function cleanAdditions(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Nothing to save.' };
  const rawLinks = Array.isArray(input.links) ? input.links : [];
  const rawContact = Array.isArray(input.contact) ? input.contact : [];
  if (rawLinks.length > MAX_ADDED_LINKS) return { error: `You can add up to ${MAX_ADDED_LINKS} links.` };
  if (rawContact.length > MAX_ADDED_CONTACT) return { error: `You can add up to ${MAX_ADDED_CONTACT} contact details.` };

  const links = [];
  for (const item of rawLinks) {
    let text = String(typeof item === 'string' ? item : (item && item.url) || '').trim();
    if (!text) continue;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = 'https://' + text;   // "example.com/me" is fine
    let url;
    try { url = new URL(text); } catch { return { error: 'That link is not a web address.' }; }
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.') || url.username || url.password || text.length > 300) {
      return { error: 'Links have to be ordinary web addresses, like https://example.com/you.' };
    }
    const href = url.toString();
    if (!links.some((link) => linkKey(link.url) === linkKey(href))) links.push({ label: labelFor(href), url: href });
  }

  const contact = [];
  for (const item of rawContact) {
    const label = item && CONTACT_KINDS.includes(item.label) ? item.label : null;
    const value = String((item && item.value) || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
    if (!label || !value) return { error: 'Each contact detail needs a kind and a value.' };
    if (value.length > 100) return { error: 'A contact detail can be at most 100 characters.' };
    if (label === 'Email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { error: 'That email address does not look right.' };
    if (!contact.some((other) => other.value.toLowerCase() === value.toLowerCase())) contact.push({ label, value });
  }
  return { value: { links, contact } };
}

const NOTHING_ADDED = { links: [], contact: [] };
// What someone added, read defensively: anything stored that no longer passes the checks is dropped.
const addedBy = (extra) => (extra && cleanAdditions(extra).value) || NOTHING_ADDED;
const mergeLinks = (own, added) => [...own, ...added.filter((link) => !own.some((other) => linkKey(other.url) === linkKey(link.url)))];
const mergeContact = (own, added) => [...own, ...added.filter((item) => !own.some((other) => other.value.toLowerCase() === item.value.toLowerCase()))];

// A label the person who runs the catalog gives an entry, such as "Academy Staff". It is not a
// subject: it is never sent for matching, only shown and searchable.
const badgeOf = (student) => (typeof student.badge === 'string' ? student.badge.trim().slice(0, 40) : '');

const contactOf = (student) =>
  (student.contact || [])
    .filter((item) => item && item.value)
    .map((item) => ({ label: item.label ? String(item.label) : '', value: String(item.value) }));

const linksOf = (student) =>
  (student.links || [])
    .filter((link) => link && isHttp(link.url))
    .map((link) => ({ label: String(link.label || 'Link'), url: String(link.url) }));

// One page of the list: who matches the search, in the order asked for, as summaries.
// query: { q, subject, sort: 'you' | 'new' | 'az', page }
export function listView(doc, viewer, query = {}) {
  const { kept, mine, channelUrl } = prepare(doc, viewer);

  // The viewer's own ranking, best first, as positions. It is only ever used for (and so only
  // ever shapes what is sent to) the person it belongs to.
  const position = new Map(kept.map((student, index) => [student.id, index]));
  const ranked = ((mine !== -1 && kept[mine].matches) || [])
    .filter((id) => position.has(id) && position.get(id) !== mine)
    .map((id) => position.get(id));
  const place = new Map(ranked.map((index, at) => [index, at]));
  const canRank = ranked.length > 0;

  const asked = String(query.sort || '');
  const sort = asked === 'az' || asked === 'new' ? asked : canRank ? 'you' : 'new';
  const terms = fold(query.q).split(/\s+/).filter(Boolean).slice(0, 8);
  const subject = String(query.subject || '');

  const counts = {};
  for (const student of kept) for (const name of student.subjects || []) counts[name] = (counts[name] || 0) + 1;

  let found = [];
  kept.forEach((student, index) => {
    if (subject && !(student.subjects || []).includes(subject)) return;
    if (terms.length) {
      // Contact details are deliberately left out: searching must not reveal who has which address.
      const everything = fold([student.name, student.discord, student.location, (student.subjects || []).join(' '),
        student.intro, linksOf(student).map((link) => link.label).join(' '), badgeOf(student)].join(' '));
      if (!terms.every((term) => everything.includes(term))) return;
    }
    found.push(index);
  });

  const rank = (index) => (place.has(index) ? place.get(index) : ranked.length + index);
  if (sort === 'az') found.sort((a, b) => String(kept[a].name).localeCompare(String(kept[b].name)));
  if (sort === 'you') found.sort((a, b) => rank(a) - rank(b));
  // The viewer's own entry always leads, whatever the order.
  if (found.includes(mine)) found = [mine, ...found.filter((index) => index !== mine)];

  const page = Math.max(0, Math.floor(Number(query.page) || 0));
  const slice = found.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const around = {
    demo: Boolean(doc && doc.demo),
    total: kept.length,
    matched: found.length,
    subjects: Object.keys(counts).sort((a, b) => a.localeCompare(b)).map((name) => [name, counts[name]]),
    canRank,
    listed: mine !== -1,
    sort,
    page,
    more: (page + 1) * PAGE_SIZE < found.length,
  };
  return {
    // The Discord ids of the people on this page, for the server to look up what they added to
    // their entries. These stay on the server.
    memberIds: slice.map((index) => kept[index].id),
    // additions: Map of Discord id -> { links, contact } that the member added themselves.
    build(additions = new Map()) {
      return {
        ...around,
        entries: slice.map((index) => summary(kept[index], index, channelUrl, terms, index === mine, addedBy(additions.get(kept[index].id)))),
      };
    },
  };
}

function summary(student, index, channelUrl, terms, isViewer, added) {
  const intro = String(student.intro || '').trim();
  const cut = excerptOf(intro);
  const shown = cut ? cut.text : intro;
  const links = mergeLinks(linksOf(student), added.links);
  const firstMessage = String((student.messageIds || [])[0] || '');
  const badge = badgeOf(student);
  const visible = fold([student.name, student.discord, student.location, (student.subjects || []).join(' '),
    shown, links.map((link) => link.label).join(' '), badge].join(' '));
  return {
    key: index,
    name: String(student.name || ''),
    discord: student.discord ? String(student.discord) : null,
    age: Number.isInteger(student.age) ? student.age : null,
    location: student.location ? String(student.location) : null,
    subjects: (student.subjects || []).map(String),
    excerpt: shown + (cut && cut.ellipsis ? '…' : ''),
    more: Boolean(cut),
    // Something that was searched for is only in the part of the intro that is not shown yet.
    hit: Boolean(cut) && terms.some((term) => !visible.includes(term)),
    links,
    introUrl: channelUrl && /^\d+$/.test(firstMessage) ? `${channelUrl}/${firstMessage}` : null,
    hasContact: contactOf(student).length + added.contact.length > 0,
    ...(badge ? { badge } : {}),
    // Only on the viewer's own entry: what they added themselves, so they can change it.
    ...(isViewer ? { you: true, added } : {}),
  };
}

// One person's full intro and contact details, fetched only when a reader asks for them.
export function detailView(doc, viewer, key) {
  const { kept } = prepare(doc, viewer);
  const student = Number.isInteger(key) ? kept[key] : null;
  if (!student) return null;
  return {
    memberId: student.id,   // for the server only
    build(extra) {
      return { intro: String(student.intro || '').trim(), contact: mergeContact(contactOf(student), addedBy(extra).contact) };
    },
  };
}

// What the viewer's own entry shows once their additions are merged in. Used to answer a save.
export function ownSummary(doc, viewer, extra) {
  const { kept, mine, standIn } = prepare(doc, viewer);
  if (mine === -1 || standIn) return null;
  const added = addedBy(extra);
  return {
    added,
    links: mergeLinks(linksOf(kept[mine]), added.links),
    hasContact: contactOf(kept[mine]).length + added.contact.length > 0,
  };
}
