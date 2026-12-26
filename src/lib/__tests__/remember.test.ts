import { describe, expect, test } from 'bun:test';
import { loadRemembered, saveRemembered } from '../remember';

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
    expect(loadRemembered()).toEqual({ username: '', remember: true });
  });

  test('จำชื่อที่ login ล่าสุด', () => {
    reset();
    saveRemembered(' james ', true);
    expect(loadRemembered()).toEqual({ username: 'james', remember: true });
  });

  test('ไม่ให้จำแล้วชื่อเดิมถูกลบ และครั้งต่อไปไม่ติ๊กให้', () => {
    reset();
    saveRemembered('james', true);
    saveRemembered('james', false);
    expect(loadRemembered()).toEqual({ username: '', remember: false });
  });
});
