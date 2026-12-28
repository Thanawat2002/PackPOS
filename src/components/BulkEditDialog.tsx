import { useMemo, useState, type FormEvent } from 'react';
import { ListChecks, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import {
  buildPatches,
  draftOf,
  fieldError,
  FIELD_LABEL,
  isChanged,
  type DraftField,
  type Edits,
  type ProductDraft,
} from '@/lib/bulkEdit';
import { sortProducts } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Product } from '@/types';

const FIELDS: DraftField[] = ['price', 'unit', 'min_qty', 'category', 'active'];
const KEEP = '__keep__';
const NO_BULK: ProductDraft = { price: '', unit: '', min_qty: '', category: KEEP, active: KEEP };
const CELL = 'h-8 w-full px-2 text-sm';

interface BulkEditDialogProps {
  /** ชื่อหมวด หรือ null = สินค้าทุกหมวด */
  category: string | null;
  /** แก้เฉพาะสินค้าที่เลือกมา (ติ๊กไว้ให้ทุกตัว) */
  selected?: ReadonlySet<string>;
  products: Product[];
  categories: string[];
  readOnly: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export function BulkEditDialog({
  category,
  selected,
  products,
  categories,
  readOnly,
  onClose,
  onSaved,
}: BulkEditDialogProps) {
  // จำรายการตอนเปิด สินค้าที่เพิ่งเปลี่ยนหมวดระหว่าง sync จะได้ไม่หายจากตารางกลางคัน
  const [ids] = useState(
    () =>
      new Set(
        products
          .filter((p) => (selected ? selected.has(p.id) : category === null || (p.category || '').trim() === category))
          .map((p) => p.id)
      )
  );
  const [edits, setEdits] = useState<Edits>({});
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(selected ? ids : []));
  const [bulk, setBulk] = useState<ProductDraft>(NO_BULK);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);

  const rows = useMemo(() => products.filter((p) => ids.has(p.id)).sort(sortProducts), [products, ids]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((p) => !q || `${p.name} ${p.size} ${p.barcode} ${p.category || ''}`.toLowerCase().includes(q));
  }, [rows, search]);
  const { patches, counts, error } = useMemo(() => buildPatches(rows, edits), [rows, edits]);

  const targets = rows.filter((p) => ticked.has(p.id));
  const shownTicked = shown.filter((p) => ticked.has(p.id)).length;
  const bulkFields = FIELDS.filter((f) => (f === 'category' || f === 'active' ? bulk[f] !== KEEP : bulk[f].trim() !== ''));

  function setCell(id: string, field: DraftField, value: string) {
    setEdits((prev) => ({ ...prev, [id]: { ...prev[id], [field]: value } }));
  }

  function tick(list: Product[], on: boolean) {
    setTicked((prev) => {
      const next = new Set(prev);
      for (const p of list) {
        if (on) next.add(p.id);
        else next.delete(p.id);
      }
      return next;
    });
  }

  function applyBulk(e: FormEvent) {
    e.preventDefault();
    const bad = bulkFields.map((f) => fieldError(f, bulk[f])).find(Boolean);
    if (bad) {
      toast.error(bad);
      return;
    }
    const values = Object.fromEntries(bulkFields.map((f) => [f, bulk[f]]));
    setEdits((prev) => {
      const next = { ...prev };
      for (const p of targets) next[p.id] = { ...next[p.id], ...values };
      return next;
    });
    setBulk(NO_BULK);
  }

  async function requestClose() {
    if (busy) return;
    if (patches.length && !(await api.confirm(`ทิ้งการแก้ไขสินค้า ${patches.length} รายการ?`, 'ยังไม่ได้บันทึก'))) return;
    onClose();
  }

  async function handleSave() {
    if (error) {
      toast.error(error);
      return;
    }
    setBusy(true);
    try {
      await api.updateProducts(patches);
      toast.success(`แก้ไขสินค้าแล้ว ${patches.length} รายการ`);
      onSaved();
      onClose();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  const categoryOptions = (
    <>
      <option value="">ไม่มีหมวด</option>
      {categories.map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </>
  );
  const locked = readOnly || busy;

  return (
    <Dialog open onOpenChange={(o) => !o && requestClose()}>
      <DialogContent
        className="flex max-h-[95vh] w-[min(980px,96vw)] flex-col"
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>
            แก้ไขสินค้า{selected ? 'ที่เลือก' : category === null ? 'ทุกหมวด' : `ในหมวด "${category}"`} ({rows.length})
          </DialogTitle>
          <DialogDescription>
            แก้ในตารางได้ทีละตัว หรือติ๊กหลายตัวแล้วใส่ค่าเดียวกันจากแถบสีเขียว ข้อมูลจะเปลี่ยนเมื่อกดบันทึก
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={applyBulk}
          className="mb-3 grid shrink-0 grid-cols-2 items-end gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 sm:grid-cols-3 lg:grid-cols-[1fr_1fr_1fr_1.4fr_1.2fr_auto]"
        >
          {FIELDS.map((f) => (
            <label key={f} className="grid gap-1 text-xs font-medium text-slate-700">
              {FIELD_LABEL[f]}
              {f === 'category' || f === 'active' ? (
                <Select
                  className={CELL}
                  value={bulk[f]}
                  disabled={locked}
                  onChange={(e) => setBulk({ ...bulk, [f]: e.target.value })}
                >
                  <option value={KEEP}>คงเดิม</option>
                  {f === 'category' ? (
                    categoryOptions
                  ) : (
                    <>
                      <option value="1">เปิดขาย</option>
                      <option value="0">ปิดขาย</option>
                    </>
                  )}
                </Select>
              ) : (
                <Input
                  className={cn(CELL, 'bg-white')}
                  type={f === 'unit' ? 'text' : 'number'}
                  min={0}
                  step={f === 'price' ? '0.01' : '1'}
                  placeholder="คงเดิม"
                  value={bulk[f]}
                  disabled={locked}
                  onChange={(e) => setBulk({ ...bulk, [f]: e.target.value })}
                />
              )}
            </label>
          ))}
          <Button type="submit" size="sm" disabled={locked || !targets.length || !bulkFields.length}>
            <ListChecks className="h-3.5 w-3.5" />
            {targets.length ? `ใส่ให้ ${targets.length} ตัวที่ติ๊ก` : 'ติ๊กสินค้าก่อน'}
          </Button>
        </form>

        <div className="relative mb-2 shrink-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาชื่อสินค้า / ขนาด / บาร์โค้ด..."
            aria-label="ค้นหาสินค้า"
            className="pl-9"
          />
        </div>

        <div className="min-h-24 flex-1 overflow-auto rounded-xl border border-border">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="sticky top-0 z-10 bg-slate-100 text-left text-xs text-slate-600">
              <tr>
                <th className="w-10 px-3 py-2">
                  <Checkbox
                    aria-label="เลือกทั้งหมดที่แสดง"
                    checked={shown.length > 0 && shownTicked === shown.length}
                    onCheckedChange={(v) => tick(shown, v === true)}
                  />
                </th>
                <th className="px-2 py-2">สินค้า</th>
                {FIELDS.map((f) => (
                  <th key={f} className="px-1.5 py-2">
                    {FIELD_LABEL[f]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((p) => {
                const label = [p.name, p.size].filter(Boolean).join(' · ');
                const base = draftOf(p);
                const cell = (f: DraftField) => {
                  const value = edits[p.id]?.[f] ?? base[f];
                  const changed = isChanged(p, f, value);
                  return {
                    value,
                    disabled: locked,
                    'aria-label': `${FIELD_LABEL[f]} ${label}`,
                    title: changed ? `เดิม: ${f === 'active' ? (p.active ? 'เปิดขาย' : 'ปิดขาย') : base[f] || '-'}` : undefined,
                    onChange: (e: { target: { value: string } }) => setCell(p.id, f, e.target.value),
                    className: cn(
                      CELL,
                      changed && 'border-amber-400 bg-amber-50 font-semibold',
                      changed && fieldError(f, value) && 'border-red-500 bg-red-50'
                    ),
                  };
                };
                return (
                  <tr key={p.id} className={ticked.has(p.id) ? 'bg-emerald-50/50' : undefined}>
                    <td className="px-3 py-1.5">
                      <Checkbox
                        aria-label={`เลือก ${label}`}
                        checked={ticked.has(p.id)}
                        onCheckedChange={(v) => tick([p], v === true)}
                      />
                    </td>
                    <td className="min-w-36 px-2 py-1.5 font-medium">{label}</td>
                    <td className="w-28 px-1.5 py-1.5">
                      <Input type="number" min={0} step="0.01" {...cell('price')} />
                    </td>
                    <td className="w-24 px-1.5 py-1.5">
                      <Input {...cell('unit')} />
                    </td>
                    <td className="w-24 px-1.5 py-1.5">
                      <Input type="number" min={0} step="1" {...cell('min_qty')} />
                    </td>
                    <td className="w-40 px-1.5 py-1.5">
                      <Select {...cell('category')}>{categoryOptions}</Select>
                    </td>
                    <td className="w-28 px-1.5 py-1.5">
                      <Select {...cell('active')}>
                        <option value="1">เปิดขาย</option>
                        <option value="0">ปิดขาย</option>
                      </Select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!shown.length && <div className="py-8 text-center text-sm text-muted-foreground">ไม่พบสินค้า</div>}
        </div>

        <div className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="text-xs text-slate-600">
            {patches.length ? (
              <>
                จะแก้ <b className="text-slate-900">{patches.length}</b> รายการ:{' '}
                {FIELDS.filter((f) => counts[f])
                  .map((f) => `${FIELD_LABEL[f]} ${counts[f]}`)
                  .join(' · ')}
              </>
            ) : (
              'ยังไม่มีการแก้ไข'
            )}
            {error && <div className="text-red-700">{error}</div>}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={requestClose}>
              ยกเลิก
            </Button>
            <Button
              type="button"
              className="bg-emerald-600 text-white hover:bg-emerald-700"
              disabled={locked || !patches.length || Boolean(error)}
              onClick={handleSave}
            >
              {busy ? 'กำลังบันทึก...' : 'บันทึกทั้งหมด'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
