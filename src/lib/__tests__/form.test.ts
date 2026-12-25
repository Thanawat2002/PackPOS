import { describe, expect, test } from 'bun:test';
import { mergeEdits } from '../form';

describe('mergeEdits', () => {
  const base = { shop_name: 'A', phone: '1', footer: 'x' };

  test('ค่าที่กำลังแก้ไม่หาย ส่วนค่าที่ไม่ได้แตะใช้ค่าใหม่จาก sync', () => {
    const form = { ...base, shop_name: 'กำลังพิมพ์' };
    expect(mergeEdits(form, base, { shop_name: 'B', phone: '2', footer: 'x' })).toEqual({
      shop_name: 'กำลังพิมพ์', phone: '2', footer: 'x',
    });
  });

  test('ไม่ได้แก้อะไรเลย ใช้ค่าใหม่ทั้งหมด', () => {
    expect(mergeEdits(base, base, { ...base, phone: '9' })).toEqual({ ...base, phone: '9' });
  });
});
