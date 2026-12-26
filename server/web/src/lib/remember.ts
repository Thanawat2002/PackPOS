// จำเฉพาะชื่อผู้ใช้ ไม่เก็บรหัสผ่าน · ค่าว่าง = ผู้ใช้เลือกไม่ให้จำ, ไม่มีค่า = ยังไม่เคยเลือก
const KEY = 'packpos_remember_user';

export function loadRemembered(): { username: string; remember: boolean } {
  const saved = localStorage.getItem(KEY);
  return { username: saved || '', remember: saved !== '' };
}

export function saveRemembered(username: string, remember: boolean): void {
  localStorage.setItem(KEY, remember ? username.trim() : '');
}
