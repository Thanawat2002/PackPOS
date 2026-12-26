import type { Product, ProductPatch } from '@/types';

/** ค่าที่แก้ค้างไว้ในตาราง เก็บเป็นข้อความตามที่พิมพ์ */
export interface ProductDraft {
  price: string;
  unit: string;
  min_qty: string;
  category: string;
  active: string;
}
export type DraftField = keyof ProductDraft;
export type Edits = Record<string, Partial<ProductDraft>>;

export const FIELD_LABEL: Record<DraftField, string> = {
  price: 'ราคาขาย',
  unit: 'หน่วย',
  min_qty: 'แจ้งเตือน',
  category: 'หมวดหมู่',
  active: 'สถานะขาย',
};

export const draftOf = (p: Product): ProductDraft => ({
  price: String(p.price),
  unit: p.unit,
  min_qty: String(p.min_qty),
  category: (p.category || '').trim(),
  active: p.active ? '1' : '0',
});

export function fieldError(field: DraftField, value: string): string {
  const v = value.trim();
  const n = Number(v);
  if (field === 'price' && (!v || !Number.isFinite(n) || n < 0)) return 'ราคาต้องเป็นตัวเลขตั้งแต่ 0';
  if (field === 'min_qty' && (!v || !Number.isSafeInteger(n) || n < 0)) return 'จุดแจ้งเตือนต้องเป็นจำนวนเต็มตั้งแต่ 0';
  if (field === 'unit' && !v) return 'กรุณาใส่หน่วย';
  return '';
}

const NUMERIC: DraftField[] = ['price', 'min_qty'];

/** ค่าที่พิมพ์ต่างจากค่าปัจจุบันจริงไหม (15 กับ 15.00 ถือว่าเท่ากัน) */
export function isChanged(p: Product, field: DraftField, value: string | undefined): boolean {
  if (value === undefined) return false;
  const now = draftOf(p)[field];
  const v = value.trim();
  if (NUMERIC.includes(field) && v) return Number(v) !== Number(now);
  return v !== now;
}

/** ส่งเฉพาะช่องที่เปลี่ยน เพื่อไม่ทับค่าที่เครื่องอื่นแก้ระหว่างเปิดหน้าต่างนี้ */
export function buildPatches(products: Product[], edits: Edits) {
  const patches: ProductPatch[] = [];
  const counts: Partial<Record<DraftField, number>> = {};
  let error = '';
  for (const p of products) {
    const patch: ProductPatch = { id: p.id };
    for (const [key, value] of Object.entries(edits[p.id] || {})) {
      const field = key as DraftField;
      if (!isChanged(p, field, value)) continue;
      const bad = fieldError(field, value);
      if (bad && !error) error = `${[p.name, p.size].filter(Boolean).join(' ')}: ${bad}`;
      counts[field] = (counts[field] || 0) + 1;
      const v = value.trim();
      if (field === 'price') patch.price = Number(v);
      else if (field === 'min_qty') patch.min_qty = Number(v);
      else if (field === 'active') patch.active = v === '1';
      else patch[field] = v;
    }
    if (Object.keys(patch).length > 1) patches.push(patch);
  }
  return { patches, counts, error };
}
