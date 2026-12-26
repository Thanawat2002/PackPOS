// รอบทำงาน = กะต่อเนื่องของพนักงานคนเดียวกันบนเครื่องเดียวกัน ยอดทั้งรอบนับเป็นของวันที่รอบเริ่ม
// คำนวณตอนอ่านรายงาน ไม่เก็บลงฐานข้อมูล · กติกาต้องตรงกับ src-tauri/src/rounds.rs (ทดสอบด้วย shared/round-cases.json)
const HOUR = 3600_000;
const MAX_GAP = 2 * HOUR;
const MAX_ROUND = 16 * HOUR;

// เวลาในฐานข้อมูลเป็นเวลาท้องถิ่นของร้าน แปลงเป็นตัวเลขเพื่อหาผลต่างเท่านั้น
export const ms = (s) => Date.parse(`${s.replace(' ', 'T')}Z`);

export function assignRounds(shifts) {
  const sorted = [...shifts].sort((a, b) => (a.opened_at + a.id < b.opened_at + b.id ? -1 : 1));
  const last = new Map(); // กะล่าสุดของแต่ละเครื่อง
  const out = new Map();
  for (const sh of sorted) {
    const device = `${sh.shop_id}|${sh.device_no}`;
    const staff = String(sh.staff).trim().toLowerCase();
    const prev = last.get(device);
    const joins = prev && prev.closed_at && prev.staff === staff
      && ms(sh.opened_at) - ms(prev.closed_at) <= MAX_GAP
      && ms(sh.opened_at) - ms(prev.round.round_started_at) <= MAX_ROUND;
    const round = joins
      ? prev.round
      : { round_id: sh.id, round_started_at: sh.opened_at, round_day: sh.opened_at.slice(0, 10) };
    out.set(sh.id, round);
    last.set(device, { staff, closed_at: sh.closed_at, round });
  }
  return out;
}

// เอาเฉพาะรอบที่เริ่มในช่วง [from, to] ผู้เรียกต้องเผื่อวันก่อนหน้าไว้ เพราะบิลหลังเที่ยงคืนอาจเป็นของรอบเมื่อวาน
export const roundMapJson = (rounds, from, to) =>
  JSON.stringify([...rounds]
    .filter(([, r]) => r.round_day >= from && r.round_day <= to)
    .map(([id, r]) => ({ id, s: r.round_started_at })));

// ใช้คู่กัน: s = sales, ผูก roundMapJson() กับ ? ของ ROUND_JOIN_SQL
// ต้องมีทั้ง CAST และ LIMIT -1 ไม่งั้น SQLite ไม่สร้าง index ให้ และไล่อ่านทุกกะซ้ำต่อหนึ่งบิล
export const ROUND_JOIN_SQL = `LEFT JOIN (
  SELECT CAST(json_extract(value, '$.id') AS TEXT) AS id, json_extract(value, '$.s') AS s FROM json_each(?) LIMIT -1
) rm ON rm.id = s.shift_id`;

// บิลที่ขายเกิน 24 ชม. หลังรอบเริ่ม (ลืมปิดกะ) ใช้วันที่ของบิล ไม่งั้นยอดวันนี้จะไปอยู่วันเก่า
export const BILL_DAY_SQL = `CASE WHEN rm.s IS NOT NULL AND s.created_at < datetime(rm.s, '+24 hours')
  THEN substr(rm.s, 1, 10) ELSE substr(s.created_at, 1, 10) END`;
