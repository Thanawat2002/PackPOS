import { describe, expect, test } from 'bun:test';
import { money, r2, sortProducts, isLongShift } from '@/lib/format';
import type { Product } from '@/types';

const mkProd = (over: Partial<Product>): Product => ({
  id: '1',
  name: 'สินค้า',
  size: '',
  unit: 'ชิ้น',
  price: 10,
  sort_order: 0,
  min_qty: 0,
  active: 1,
  stock_qty: 5,
  barcode: '',
  category: '',
  has_image: false,
  updated_at: '',
  ...over,
});

describe('format helpers', () => {
  test('r2 rounds accurately to 2 decimals', () => {
    expect(r2(0.1 + 0.2)).toBe(0.3);
    expect(r2(19.995)).toBe(20);
    expect(r2(12.344)).toBe(12.34);
  });

  test('money formats Thai currency with 2 decimals', () => {
    expect(money(1234.5)).toBe('1,234.50');
    expect(money(0)).toBe('0.00');
    expect(money(null)).toBe('0.00');
  });

  test('sortProducts respects sort_order, name, and size', () => {
    const list = [
      mkProd({ id: 'a', name: 'Coke', size: '2 ลิตร', sort_order: 2 }),
      mkProd({ id: 'b', name: 'Coke', size: '500 มล.', sort_order: 1 }),
      mkProd({ id: 'c', name: 'กล่อง', size: '2B', sort_order: 1 }),
      mkProd({ id: 'd', name: 'กล่อง', size: 'AA', sort_order: 1 }),
    ];
    list.sort(sortProducts);
    // In Thai locale ('th'), Thai characters ('กล่อง') sort before Latin ('Coke'), and AA sorts before 2B
    expect(list.map((p) => p.id)).toEqual(['d', 'c', 'b', 'a']);
  });
});

describe('isLongShift', () => {
  test('เตือนเมื่อเปิดกะเกิน 16 ชม.', () => {
    expect(isLongShift('2026-12-25 10:00:00', '2026-12-26 02:00:00')).toBe(false);
    expect(isLongShift('2026-12-25 10:00:00', '2026-12-26 02:00:01')).toBe(true);
  });
});
