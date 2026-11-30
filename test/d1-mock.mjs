// 테스트용 가짜 D1: Node에 들어 있는 SQLite(node:sqlite)로 D1과 같은 모양의 함수를 흉내 내요.
import { DatabaseSync } from 'node:sqlite';

export function makeD1() {
  const db = new DatabaseSync(':memory:');
  const plain = (r) => (r ? { ...r } : r);
  const stmt = (sql, args = []) => ({
    sql,
    args,
    bind: (...a) => {
      if (a.some((x) => x === undefined)) throw new Error('D1_TYPE_ERROR: undefined 값은 넣을 수 없어요');
      return stmt(sql, a);
    },
    first: async (col) => {
      const r = db.prepare(sql).get(...args);
      if (r === undefined) return null;
      return col ? r[col] : plain(r);
    },
    all: async () => ({ success: true, results: db.prepare(sql).all(...args).map(plain) }),
    run: async () => {
      const r = db.prepare(sql).run(...args);
      return { success: true, meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  return {
    _db: db,
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of list) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
