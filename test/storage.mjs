import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { storageStatements } from "../storage.js";

test("statements isolate connections, rebind, respect rollback, bounded eviction and reopen", t => {
  const prepare = storageStatements();
  const db = new DatabaseSync(":memory:"), other = new DatabaseSync(":memory:");
  t.after(() => { db.close(); other.close(); });
  const sql = "SELECT ? AS n";
  const first = prepare(db, sql);
  assert.equal(first.get(1).n, 1);
  assert.equal(prepare(db, sql), first);
  assert.equal(first.get(2).n, 2);
  assert.notEqual(prepare(other, sql), first);
  db.exec("CREATE TABLE archives (dir, name); INSERT INTO archives VALUES(1, 2); BEGIN IMMEDIATE");
  const del = "DELETE FROM archives WHERE dir = ? AND name = ?";
  assert.equal(prepare(db, del).run(1, 2).changes, 1);
  db.exec("ROLLBACK");
  assert.equal(prepare(db, del).run(1, 2).changes, 1);
  for (let i = 0; i < 25; i++) prepare(db, `SELECT ${i}`);
  const second = prepare(db, sql); assert.notEqual(second, first);
  db.close(); assert.equal(prepare(db, sql), undefined); db.open();
  assert.equal(prepare(db, sql).get(3).n, 3);
  for (const q of ["INSERT INTO raws(body) VALUES (?)", "SELECT body FROM decisions", "SELECT * FROM json_each(?)"])
    assert.equal(prepare(db, q), undefined);
});
