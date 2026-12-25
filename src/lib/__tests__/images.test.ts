import { describe, expect, test } from 'bun:test';
import { createImageLoader } from '../images';

const row = (id: string, updated_at = 't1', has_image = true) => ({ id, updated_at, has_image });

function setup() {
  const asked: string[][] = [];
  const store: Record<string, string> = { a: 'img-a', b: 'img-b' };
  const load = createImageLoader(async (ids) => {
    asked.push(ids);
    return Object.fromEntries(ids.filter((id) => store[id]).map((id) => [id, store[id]]));
  });
  return { asked, store, load };
}

describe('createImageLoader', () => {
  test('โหลดรูปครั้งแรกครั้งเดียว ครั้งต่อไปใช้ของเดิม', async () => {
    const { asked, load } = setup();
    const first = await load([row('a'), row('b'), row('c', 't1', false)]);
    expect(first.map((p) => p.image)).toEqual(['img-a', 'img-b', '']);
    const second = await load([row('a'), row('b'), row('c', 't1', false)]);
    expect(second.map((p) => p.image)).toEqual(['img-a', 'img-b', '']);
    expect(asked).toEqual([['a', 'b']]);
  });

  test('โหลดใหม่เฉพาะสินค้าที่ถูกแก้', async () => {
    const { asked, store, load } = setup();
    await load([row('a'), row('b')]);
    store.a = 'img-a2';
    const next = await load([row('a', 't2'), row('b')]);
    expect(next.map((p) => p.image)).toEqual(['img-a2', 'img-b']);
    expect(asked[1]).toEqual(['a']);
  });

  test('ลบรูปแล้วต้องไม่แสดงรูปเก่า', async () => {
    const { load } = setup();
    await load([row('a')]);
    expect((await load([row('a', 't2', false)]))[0].image).toBe('');
  });

  test('โหลดรูปไม่สำเร็จต้องแจ้ง error ไม่ใช่คืนรูปว่าง เพราะบันทึกสินค้าแล้วรูปจะหาย', async () => {
    let fail = true;
    const load = createImageLoader(async () => {
      if (fail) throw new Error('DB lock error');
      return { a: 'img-a' };
    });
    await expect(load([row('a')])).rejects.toThrow('DB lock error');
    fail = false;
    expect((await load([row('a')]))[0].image).toBe('img-a');
  });
});
