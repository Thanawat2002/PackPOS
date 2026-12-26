import { describe, expect, test } from 'bun:test';
import { forgetUser, loadRemembered, saveRemembered } from '../remember';

describe('จำชื่อผู้ใช้', () => {
  const reset = () => {
    const store = new Map<string, string>();
    Object.assign(globalThis, {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
    });
  };

  test('ครั้งแรกติ๊กจำไว้ให้ แต่ยังไม่มีชื่อ', () => {
    reset();
    expect(loadRemembered()).toEqual({ users: [], remember: true });
  });

  test('จำได้หลายชื่อ คนล่าสุดอยู่หน้าสุด และชื่อเดิมไม่ซ้ำ', () => {
    reset();
    for (const u of [' james ', 'supansa44', 'James']) saveRemembered(u, true);
    expect(loadRemembered()).toEqual({ users: ['James', 'supansa44'], remember: true });
  });

  test('ไม่ติ๊กจำ ลบเฉพาะชื่อนั้น และครั้งต่อไปไม่ติ๊กให้', () => {
    reset();
    saveRemembered('james', true);
    saveRemembered('supansa44', true);
    saveRemembered('supansa44', false);
    expect(loadRemembered()).toEqual({ users: ['james'], remember: false });
  });

  test('ลบชื่อออกจากรายการได้ โดยค่าติ๊กเดิมไม่เปลี่ยน', () => {
    reset();
    saveRemembered('james', true);
    saveRemembered('supansa44', true);
    expect(forgetUser('james')).toEqual(['supansa44']);
    expect(loadRemembered()).toEqual({ users: ['supansa44'], remember: true });
  });

  test('เกิน 8 ชื่อ ตัดคนที่ไม่ได้ใช้นานสุด', () => {
    reset();
    for (let i = 1; i <= 9; i++) saveRemembered(`u${i}`, true);
    expect(loadRemembered().users).toEqual(['u9', 'u8', 'u7', 'u6', 'u5', 'u4', 'u3', 'u2']);
  });

  test('ข้อมูลที่เก็บไว้เสีย ยังเปิดหน้า login ได้', () => {
    reset();
    localStorage.setItem('packpos_remember_users', '{พัง');
    expect(loadRemembered()).toEqual({ users: [], remember: true });
    localStorage.setItem('packpos_remember_users', '{"users":[1,"","james"]}');
    expect(loadRemembered()).toEqual({ users: ['james'], remember: true });
  });
});
