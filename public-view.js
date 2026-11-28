// The only view of the directory that ever leaves the server: just the fields the page shows.
// People who opted out are removed here, and internal ids, dates and sync bookkeeping stay behind.
// The viewer's own entry is flagged `you`, which is how the page can put it first without ever
// being told anyone's Discord id.

const isHttp = (url) => /^https?:\/\//i.test(String(url || ''));

export function publicView(doc, viewer = {}) {
  doc = doc || {};
  const viewerName = String(viewer.username || '').toLowerCase();
  // Matched by Discord id; the handle is a fallback for entries filed without an id.
  const isViewer = (student) =>
    Boolean(viewer.id && student.id === viewer.id) ||
    Boolean(viewerName && String(student.discord || '').toLowerCase() === viewerName);
  const optOut = new Set(doc.optOut || []);
  const channel = String((doc.source && doc.source.channelUrl) || '');
  const channelUrl = /^https:\/\/discord\.com\/channels\/\d+\/\d+\/?$/.test(channel) ? channel.replace(/\/$/, '') : null;

  const kept = (doc.students || [])
    .filter((student) => student && !optOut.has(student.id) && !optOut.has(student.discord))
    // Newest first. The page keeps this order for "Newest", so no dates need to be sent.
    .sort((a, b) => String(b.posted || '').localeCompare(String(a.posted || '')));

  let mine = kept.findIndex(isViewer);
  // Demo data has nobody real in it, so the first demo entry stands in for the viewer.
  if (mine === -1 && doc.demo && kept.length) mine = 0;

  const students = kept.map((student, index) => {
    const firstMessage = String((student.messageIds || [])[0] || '');
    return {
      name: String(student.name || ''),
      discord: student.discord ? String(student.discord) : null,
      age: Number.isInteger(student.age) ? student.age : null,
      location: student.location ? String(student.location) : null,
      subjects: (student.subjects || []).map(String),
      intro: String(student.intro || ''),
      links: (student.links || [])
        .filter((link) => link && isHttp(link.url))
        .map((link) => ({ label: String(link.label || 'Link'), url: String(link.url) })),
      contact: (student.contact || [])
        .filter((item) => item && item.value)
        .map((item) => ({ label: item.label ? String(item.label) : '', value: String(item.value) })),
      introUrl: channelUrl && /^\d+$/.test(firstMessage) ? `${channelUrl}/${firstMessage}` : null,
      ...(index === mine ? { you: true } : {}),
    };
  });

  // The viewer's ranking: the people they are most likely to mesh with, best first, as positions
  // in `students`. It is worked out when the catalog is updated (scripts/mesh.mjs) and is only ever
  // sent to the person it belongs to: nobody can see who ranks highly for someone else.
  const position = new Map(kept.map((student, index) => [student.id, index]));
  const suggested = ((mine !== -1 && kept[mine].matches) || [])
    .filter((id) => position.has(id) && position.get(id) !== mine)
    .slice(0, 25)
    .map((id) => position.get(id));

  return { demo: Boolean(doc.demo), students, suggested };
}
