// A small D1 stand-in on node:sqlite: prepare/bind/run/first/all, and batch() in one transaction.
import { DatabaseSync } from "node:sqlite";

export function d1(schema) {
  const db = new DatabaseSync(":memory:");
  if (schema) db.exec(schema);
  const isRead = (sql) => /^\s*select/i.test(sql);
  const exec = (sql, args) => {
    const st = db.prepare(sql);
    if (isRead(sql)) return { results: st.all(...args).map((r) => ({ ...r })), success: true, meta: {} };
    const r = st.run(...args);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  const stmt = (sql, args = []) => ({
    sql,
    args,
    bind: (...a) => stmt(sql, a),
    run: async () => exec(sql, args),
    all: async () => exec(sql, args),
    first: async (col) => {
      const r = db.prepare(sql).get(...args);
      return r == null ? null : col ? r[col] : { ...r };
    },
  });
  return {
    db,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      db.exec("BEGIN");
      try {
        const out = list.map((s) => exec(s.sql, s.args));
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
