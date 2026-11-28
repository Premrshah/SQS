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

  // Who the viewer is likely to work well with. These are chosen when the catalog is updated and
  // are only ever sent to the person they are for: nobody can see who was suggested to someone else.
  const position = new Map(kept.map((student, index) => [student.id, index]));
  const suggested = ((mine !== -1 && kept[mine].matches) || [])
    .filter((match) => match && position.has(match.id) && position.get(match.id) !== mine)
    .slice(0, 4)
    .map((match) => ({ index: position.get(match.id), why: String(match.why || '') }));

  return { demo: Boolean(doc.demo), students, suggested };
}
