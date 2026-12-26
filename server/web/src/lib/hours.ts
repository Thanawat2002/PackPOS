import type { StaffHours } from '../types';

export function hoursText(seconds: number): string {
  const min = Math.floor(seconds / 60);
  const h = Math.floor(min / 60);
  const m = min % 60;
  return [h ? `${h} ชม.` : '', m || !h ? `${m} นาที` : ''].filter(Boolean).join(' ');
}

export const STATE_TH = { ok: 'นับแล้ว', open: 'กำลังทำงาน', review: 'ต้องตรวจสอบ' } as const;

// ใส่ ' นำหน้าข้อความที่ Excel จะอ่านเป็นสูตร
const cell = (v: string | number): string => {
  const s = String(v);
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

export function hoursCsv(staff: StaffHours[], nameOf: (username: string) => string = (u) => u): string {
  const rows: (string | number)[][] = [
    ['พนักงาน', 'ชื่อผู้ใช้', 'วันที่', 'สาขา', 'เข้า', 'ออก', 'ชั่วโมง', 'สถานะ', 'เหตุผลที่แก้เวลา'],
  ];
  for (const p of staff) {
    for (const s of p.shifts) {
      rows.push([
        nameOf(p.staff), p.staff, s.day, s.shop_name || '', s.opened_at, s.closed_at || '',
        (s.seconds / 3600).toFixed(2), STATE_TH[s.state], s.edit?.reason || '',
      ]);
    }
    rows.push([nameOf(p.staff), p.staff, `รวม ${p.days} วัน`, '', '', '', (p.seconds / 3600).toFixed(2), p.review ? `ต้องตรวจสอบ ${p.review} กะ` : '', '']);
  }
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}
