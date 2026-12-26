import { describe, expect, test } from 'bun:test';
import { buildPatches } from '@/lib/bulkEdit';
import type { Product } from '@/types';

const product = (id: string, extra: Partial<Product> = {}): Product => ({
  id, name: id, size: '', unit: 'ขวด', price: 10, sort_order: 0, min_qty: 2, active: 1, stock_qty: 5,
  barcode: '', category: 'น้ำ', has_image: false, updated_at: '', ...extra,
});

describe('buildPatches', () => {
  test('ส่งเฉพาะช่องที่เปลี่ยนจริง', () => {
    const r = buildPatches([product('a'), product('b'), product('c')], {
      a: { price: '15.50', unit: ' ขวด ' },
      b: { price: '10.00', min_qty: '2' },
      c: { active: '0', category: '', min_qty: '0' },
      gone: { price: '1' },
    });
    expect(r.patches).toEqual([
      { id: 'a', price: 15.5 },
      { id: 'c', active: false, category: '', min_qty: 0 },
    ]);
    expect(r.counts).toEqual({ price: 1, active: 1, category: 1, min_qty: 1 });
    expect(r.error).toBe('');
  });

  test('ค่าที่ผิดบอกชื่อสินค้า', () => {
    const err = (e: object) => buildPatches([product('a', { size: 'L' })], { a: e }).error;
    expect(err({ price: '' })).toContain('a L: ราคา');
    for (const e of [{ price: '-1' }, { min_qty: '1.5' }, { min_qty: '' }, { unit: ' ' }]) expect(err(e)).not.toBe('');
  });
});
