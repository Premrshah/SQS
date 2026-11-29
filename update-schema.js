const migrated = new WeakMap();
const required = ['kind', 'revision', 'deleted'];

export async function updateColumns(db) {
  if (!db) return new Set();
  if (migrated.has(db)) return migrated.get(db);
  const { results } = await db.prepare('PRAGMA table_info(profile_updates)').all();
  const columns = new Set(results.map(column => column.name));
  // Do not cache the old schema: the owner's migration can take effect without a restart.
  if (required.every(name => columns.has(name))) migrated.set(db, columns);
  return columns;
}

export function legacyUpdateFilter(columns) {
  return (columns.has('kind') ? " AND kind = 'legacy'" : '')
    + (columns.has('deleted') ? ' AND deleted = 0' : '');
}
