// D1 จำลองบน bun:sqlite สำหรับ test: รัน SQL จริงกับ schema จริง ไม่ต้องลง wrangler
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DB_DIR = join(import.meta.dir, '../../db');
const MAX_VALUE_BYTES = 2_000_000; // D1 จำกัดขนาด string/BLOB ต่อค่า

export const readSql = (file) => readFileSync(join(DB_DIR, file), 'utf8');

class Statement {
  constructor(db, sql, args = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...args) {
    return new Statement(this.db, this.sql, args);
  }
  exec() {
    for (const a of this.args) {
      if (typeof a === 'string' && Buffer.byteLength(a) > MAX_VALUE_BYTES) {
        throw new Error('D1_ERROR: string or blob too big: SQLITE_TOOBIG');
      }
    }
    const before = this.db.query('SELECT total_changes() AS n').get().n;
    const results = this.db.query(this.sql).all(...this.args);
    const changes = this.db.query('SELECT total_changes() AS n').get().n - before;
    return { results, meta: { changes } };
  }
  // await ก่อนรันทุกครั้ง เพื่อให้ request ที่ยิงพร้อมกันสลับกันทำงานเหมือน D1 จริง
  async all() {
    await Bun.sleep(0);
    return this.exec();
  }
  async run() {
    return this.all();
  }
  async first() {
    return (await this.all()).results[0] ?? null;
  }
}

export function createD1(sql = readSql('schema.sql')) {
  const db = new Database(':memory:');
  db.exec(sql);
  return {
    raw: db,
    prepare: (q) => new Statement(db, q),
    batch: async (stmts) => {
      await Bun.sleep(0);
      return db.transaction(() => stmts.map((s) => s.exec()))();
    },
  };
}
