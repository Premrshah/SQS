import { find as findLinks } from 'linkifyjs';
import { labelFor } from './public-view.js';
import { updateColumns } from './update-schema.js';

// These features become available only after the owner applies the SQL migration.
const ready = new WeakSet();
export async function projectsAvailable(db) {
  if (!db) return false;
  if (ready.has(db)) return true;
  const columns = await updateColumns(db);
  if (!['kind', 'revision', 'deleted'].every(name => columns.has(name))) return false;
  const table = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'member_projects'").first();
  if (!table) return false;
  ready.add(db);
  return true;
}

export function linkedUpdate(update) {
  const links = findLinks(update.body, 'url', { defaultProtocol: 'https' })
    .filter(link => /^https?:\/\//i.test(link.href))
    .map(({ start, end, href }) => ({ start, end, href }));
  return links.length ? { ...update, links } : update;
}

function readProject(row) {
  if (!row) return null;
  return { title: row.title, description: row.description, links: JSON.parse(row.links), revision: row.revision };
}

export async function projectFor(db, memberId) {
  return readProject(await db.prepare('SELECT title, description, links, revision FROM member_projects WHERE member_id = ?').bind(memberId).first());
}

export async function projectPreviews(db, memberIds) {
  const found = new Map();
  if (!memberIds.length) return found;
  const marks = memberIds.map(() => '?').join(',');
  const { results } = await db.prepare(`SELECT p.member_id, p.title,
    (SELECT day FROM profile_updates u WHERE u.member_id = p.member_id AND u.kind = 'project' AND u.deleted = 0 ORDER BY seq DESC LIMIT 1) AS latest
    FROM member_projects p WHERE p.member_id IN (${marks})
    AND NOT EXISTS (SELECT 1 FROM catalog_omissions o WHERE o.member_id = p.member_id)`).bind(...memberIds).all();
  for (const row of results) found.set(row.member_id, { title: row.title, latest: row.latest });
  return found;
}

export async function projectFeed(db, memberId, before = null) {
  if (before !== null && (!/^[1-9]\d*$/.test(String(before)) || !Number.isSafeInteger(Number(before)))) return { status: 400, message: 'Invalid update cursor.' };
  const { results } = await db.prepare(`SELECT seq AS id, day, body, revision FROM profile_updates
    WHERE member_id = ? AND kind = 'project' AND deleted = 0 ${before === null ? '' : 'AND seq < ?'} ORDER BY seq DESC LIMIT 21`)
    .bind(...(before === null ? [memberId] : [memberId, Number(before)])).all();
  const updates = results.slice(0, 20).map(linkedUpdate);
  return { updates, next: results.length > 20 ? updates.at(-1).id : null };
}

const conflict = { status: 409, message: 'This changed in another tab. Reload before saving again.' };
const textOf = post => typeof post?.text === 'string' ? post.text.trim() : '';
const validText = body => body.length > 0 && body.length <= 4000;

export async function saveProject(db, memberId, input) {
  const title = typeof input?.title === 'string' ? input.title.trim() : '';
  const description = typeof input?.description === 'string' ? input.description.trim() : '';
  if (!title || title.length > 120 || description.length > 4000) return { status: 400, message: 'Add a project title (up to 120 characters) and a description of up to 4,000 characters.' };
  if (!Number.isSafeInteger(input.revision) || input.revision < 0) return conflict;
  if (!Array.isArray(input.links) || input.links.length > 6) return { status: 400, message: 'Add up to six project links.' };
  const links = [];
  for (const value of input.links) {
    if (typeof value !== 'string' || value.length > 2048) return { status: 400, message: 'Use complete http or https project links.' };
    let url;
    try { url = new URL(value.trim()); } catch { return { status: 400, message: 'Use complete http or https project links.' }; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return { status: 400, message: 'Use complete http or https project links without passwords.' };
    if (!links.some(link => link.url === url.href)) links.push({ label: labelFor(url.href), url: url.href });
  }
  const result = input.revision === 0
    ? await db.prepare(`INSERT INTO member_projects (member_id, title, description, links)
        SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM catalog_omissions WHERE member_id = ?)
        ON CONFLICT(member_id) DO NOTHING`).bind(memberId, title, description, JSON.stringify(links), memberId).run()
    : await db.prepare(`UPDATE member_projects SET title = ?, description = ?, links = ?, revision = revision + 1
        WHERE member_id = ? AND revision = ? AND NOT EXISTS (SELECT 1 FROM catalog_omissions WHERE member_id = ?)`)
      .bind(title, description, JSON.stringify(links), memberId, input.revision, memberId).run();
  if (Number(result.meta.changes) !== 1) return conflict;
  return { status: 200, project: await projectFor(db, memberId) };
}

const pacificDate = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'numeric', day: 'numeric', year: '2-digit' });
export async function postProjectUpdate(db, memberId, input) {
  const body = textOf(input);
  if (!validText(body)) return { status: 400, message: 'Write an update of 1 to 4,000 characters.' };
  if (typeof input?.requestId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.requestId)) return { status: 400, message: 'Reload and try again.' };
  await db.prepare(`INSERT INTO profile_updates (member_id, request_id, day, body, kind)
    SELECT ?, ?, ?, ?, 'project' WHERE EXISTS (SELECT 1 FROM member_projects WHERE member_id = ?)
    AND NOT EXISTS (SELECT 1 FROM catalog_omissions WHERE member_id = ?) ON CONFLICT(member_id, request_id) DO NOTHING`)
    .bind(memberId, input.requestId, pacificDate.format(new Date()), body, memberId, memberId).run();
  const saved = await db.prepare(`SELECT seq AS id, day, body, revision, kind, deleted FROM profile_updates WHERE member_id = ? AND request_id = ?
    AND NOT EXISTS (SELECT 1 FROM catalog_omissions WHERE member_id = ?)`).bind(memberId, input.requestId, memberId).first();
  if (!saved) return { status: 403, message: 'Set up your project before posting. This entry may also be unavailable.' };
  if (saved.deleted || saved.kind !== 'project' || saved.body !== body) return conflict;
  const { kind, deleted, ...update } = saved;
  return { status: 200, update: linkedUpdate(update) };
}

export async function changeUpdate(db, memberId, id, input, deleting) {
  if (!Number.isSafeInteger(Number(id)) || Number(id) < 1) return { status: 400, message: 'Invalid update.' };
  if (!Number.isSafeInteger(input?.revision) || input.revision < 1) return conflict;
  const body = deleting ? '' : textOf(input);
  if (!deleting && !validText(body)) return { status: 400, message: 'Write an update of 1 to 4,000 characters.' };
  // Retain only a content-free tombstone so retrying a deleted post cannot recreate it.
  const result = await db.prepare(`UPDATE profile_updates SET body = ?, deleted = ?, revision = revision + 1
    WHERE seq = ? AND member_id = ? AND revision = ? AND deleted = 0
    AND NOT EXISTS (SELECT 1 FROM catalog_omissions WHERE member_id = ?)`)
    .bind(body, deleting ? 1 : 0, Number(id), memberId, input.revision, memberId).run();
  if (Number(result.meta.changes) !== 1) return conflict;
  if (deleting) return { status: 200, ok: true };
  const update = await db.prepare(`SELECT seq AS id, day, body, revision FROM profile_updates
    WHERE seq = ? AND member_id = ? AND deleted = 0
    AND NOT EXISTS (SELECT 1 FROM catalog_omissions WHERE member_id = ?)`)
    .bind(Number(id), memberId, memberId).first();
  if (!update) return conflict;
  return { status: 200, update: linkedUpdate(update) };
}
