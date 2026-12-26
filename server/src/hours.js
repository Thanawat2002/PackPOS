// ชั่วโมงทำงานรายเดือน คิดจากเวลาเปิด-ปิดกะ (คำนวณตอนอ่าน ไม่เก็บลงฐานข้อมูล)
// วันของกะ = วันที่รอบทำงานเริ่ม กติกาเดียวกับหน้าเข้า-ออกงาน (ดู rounds.js)
import { assignRounds, ms } from './rounds.js';

export const MAX_SHIFT_SECONDS = 16 * 3600; // ยาวกว่านี้ถือว่าลืมปิดกะ ต้องให้เจ้าของตรวจก่อน

export const secondsBetween = (from, to) => (ms(to) - ms(from)) / 1000;

const stateOf = (s, now) => {
  if (s.edit) return 'ok';
  const len = secondsBetween(s.opened_at, s.closed_at || now);
  if (len > MAX_SHIFT_SECONDS || (s.closed_at && !(len >= 0))) return 'review';
  return s.closed_at ? 'ok' : 'open';
};

// shifts ต้องเป็นทุกกะ ไม่ใช่เฉพาะเดือนที่ขอ ไม่งั้นรอบที่ข้ามเดือนจะถูกตัด · edits = Map(shift_id → เวลาที่เจ้าของแก้)
export function staffHours(shifts, edits, month, now) {
  const rows = shifts.map((s) => {
    const e = edits.get(s.id);
    return {
      id: s.id, shop_id: s.shop_id, device_no: s.device_no, staff: String(s.staff).trim(),
      raw_opened_at: s.opened_at, raw_closed_at: s.closed_at,
      opened_at: e?.opened_at ?? s.opened_at, closed_at: e?.closed_at ?? s.closed_at,
      edit: e ? { reason: e.reason, edited_by: e.edited_by, edited_at: e.edited_at } : null,
    };
  }).sort((a, b) => (a.opened_at + a.id < b.opened_at + b.id ? -1 : 1));
  const rounds = assignRounds(rows);

  const people = new Map();
  const countedTo = new Map(); // เวลาล่าสุดที่นับไปแล้วของแต่ละคน กันนับซ้ำเมื่อเปิดหลายเครื่องพร้อมกัน
  for (const r of rows) {
    const key = r.staff.toLowerCase();
    const state = stateOf(r, now);
    let seconds = 0;
    if (state === 'ok') {
      const done = countedTo.get(key) || '';
      seconds = Math.max(0, secondsBetween(done > r.opened_at ? done : r.opened_at, r.closed_at));
      if (r.closed_at > done) countedTo.set(key, r.closed_at);
    }
    const day = rounds.get(r.id).round_day;
    if (!day.startsWith(`${month}-`)) continue;
    if (!people.has(key)) people.set(key, { staff: r.staff, seconds: 0, days: 0, review: 0, open: 0, shifts: [] });
    const p = people.get(key);
    p.seconds += seconds;
    if (state !== 'ok') p[state] += 1;
    p.shifts.push({ ...r, day, state, seconds });
  }
  for (const p of people.values()) p.days = new Set(p.shifts.filter((s) => s.seconds > 0).map((s) => s.day)).size;
  return [...people.values()].sort((a, b) => a.staff.localeCompare(b.staff, 'th'));
}
