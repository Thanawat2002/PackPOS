// ชื่อที่แสดงของแต่ละบัญชี ข้อมูลที่บันทึกยังเป็น username เสมอ แปลงเฉพาะตอนแสดงผล
let names = new Map<string, string>();

const key = (s: string): string => s.trim().toLowerCase();

export function setNames(next: Record<string, string> | null | undefined): void {
  names = new Map(Object.entries(next || {}).map(([u, n]) => [key(u), n]));
}

export function nameOf(username: string | null | undefined): string {
  const raw = username || '';
  return names.get(key(raw)) || raw;
}
