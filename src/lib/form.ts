/** รวมค่าใหม่จาก sync เข้ากับฟอร์ม โดยไม่ทับช่องที่ผู้ใช้แก้ไว้แล้วแต่ยังไม่บันทึก */
export function mergeEdits<T extends object>(form: T, base: T, next: T): T {
  const merged = { ...next };
  for (const key of Object.keys(form) as (keyof T)[]) {
    if (form[key] !== base[key]) merged[key] = form[key];
  }
  return merged;
}
