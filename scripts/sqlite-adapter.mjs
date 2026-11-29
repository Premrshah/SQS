// Match the small D1 interface used by the app in local previews and SQLite tests.
export function d1Adapter(sqlite) {
  return {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let bindings = [];
      const query = {
        bind(...values) { bindings = values; return query; },
        async all() { return { results: statement.all(...bindings) }; },
        async first() { return statement.get(...bindings) || null; },
        async run() { return { meta: { changes: Number(statement.run(...bindings).changes) } }; },
      };
      return query;
    },
  };
}
