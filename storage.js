// Only used by the SQLite bridge for synchronous, fully consumed statements.
// Body writes, migration cursors and directory arrays keep their original lifetimes.
export function storageStatements() {
  const connections = new WeakMap();
  return function prepareStorageStatement(db, sql) {
    if (!db?.isOpen || typeof sql !== "string" || sql.length > 512 ||
        !/^(?:SELECT |DELETE FROM )/i.test(sql) || /body|json_each|[;']/i.test(sql)) return;
    let cache = connections.get(db);
    if (!cache) connections.set(db, cache = new Map());
    let stmt = cache.get(sql);
    if (stmt) {
      cache.delete(sql);
      // A DatabaseSync object can be closed and reopened with the same identity.
      try { void stmt.sourceSQL; } catch { cache.clear(); stmt = undefined; }
    }
    if (!stmt) stmt = db.prepare(sql);
    if (cache.size >= 24) cache.delete(cache.keys().next().value);
    cache.set(sql, stmt);
    return stmt;
  };
}
