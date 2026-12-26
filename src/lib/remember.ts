// จำเฉพาะชื่อผู้ใช้ในเครื่องนี้ ไม่เก็บรหัสผ่าน · คนที่ login ล่าสุดอยู่หน้าสุด
const KEY = 'packpos_remember_users';
const MAX_USERS = 8;

export interface Remembered {
  users: string[];
  remember: boolean; // ค่าติ๊กล่าสุด ใช้เป็นค่าเริ่มต้นครั้งหน้า
}

export function loadRemembered(): Remembered {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || '{}');
    const users = Array.isArray(d.users) ? d.users.filter((u: unknown) => typeof u === 'string' && u) : [];
    return { users, remember: d.remember !== false };
  } catch {
    return { users: [], remember: true };
  }
}

const without = (users: string[], name: string) => users.filter((u) => u.toLowerCase() !== name.toLowerCase());

/** ไม่ติ๊กจำ = ลบเฉพาะชื่อนี้ ชื่อของคนอื่นยังอยู่ */
export function saveRemembered(username: string, remember: boolean): void {
  const name = username.trim();
  const rest = without(loadRemembered().users, name);
  const users = remember && name ? [name, ...rest].slice(0, MAX_USERS) : rest;
  localStorage.setItem(KEY, JSON.stringify({ users, remember }));
}

export function forgetUser(username: string): string[] {
  const { users, remember } = loadRemembered();
  const next = without(users, username);
  localStorage.setItem(KEY, JSON.stringify({ users: next, remember }));
  return next;
}
