const indexes = new WeakMap();

export async function profileKey(memberId) {
  const bytes = new TextEncoder().encode('sqs-profile:' + memberId);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Cache the in-flight promise too, so concurrent requests share one hashing pass.
// A new directory document gets a new index; no stale identity mappings survive imports.
export function profileIndex(doc) {
  let index = indexes.get(doc);
  if (!index) {
    index = Promise.all(doc.students.map(async member => [member.id, await profileKey(member.id)]))
      .then(entries => ({
        byMember: new Map(entries),
        byKey: new Map(entries.map(([id, key]) => [key, id])),
      }));
    indexes.set(doc, index);
    index.catch(() => indexes.delete(doc));
  }
  return index;
}
