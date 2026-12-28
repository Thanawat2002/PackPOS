import { useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import { ChevronDown, Crop, Download, ImagePlus, Pencil, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { BulkEditDialog } from '@/components/BulkEditDialog';
import { ImageCropDialog } from '@/components/ImageCropDialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { int, money, sortProducts, todayStr } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Product } from '@/types';

const UNIT_PRESETS = ['ชิ้น', 'อัน', 'กล่อง', 'แพ็ค', 'ขวด', 'แก้ว', 'ซอง', 'ใบ', 'ม้วน', 'กก.'];

interface ProductFormState {
  id?: string;
  name: string;
  size: string;
  unit: string;
  price: string;
  min_qty: string;
  sort_order: string;
  barcode: string;
  category: string;
  image: string;
}

function ComboInput({
  value,
  onChange,
  options,
  placeholder,
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder?: string;
  required?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [filterMode, setFilterMode] = useState(false);
  const [hi, setHi] = useState(-1);

  const shown = useMemo(() => {
    const q = filterMode ? value.trim().toLowerCase() : '';
    return q ? options.filter((o) => o.toLowerCase().includes(q)) : options;
  }, [options, value, filterMode]);

  function pick(v: string) {
    onChange(v);
    setOpen(false);
    setFilterMode(false);
    setHi(-1);
  }

  const hasOptions = options.length > 0;

  return (
    <div className="relative">
      <Input
        value={value}
        placeholder={placeholder}
        required={required}
        autoComplete="off"
        className={hasOptions ? 'pr-8' : undefined}
        onClick={() => {
          if (!hasOptions) return;
          setFilterMode(false);
          setOpen(true);
          setHi(-1);
        }}
        onBlur={() => {
          setOpen(false);
          setFilterMode(false);
          setHi(-1);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          if (hasOptions) {
            setFilterMode(true);
            setOpen(true);
          }
          setHi(-1);
        }}
        onKeyDown={(e) => {
          if (!hasOptions) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) setOpen(true);
            setHi((prev) => Math.min(prev + 1, shown.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHi((prev) => Math.max(prev - 1, 0));
          } else if (e.key === 'Enter' && open && hi >= 0 && shown[hi]) {
            e.preventDefault();
            pick(shown[hi]);
          } else if (e.key === 'Escape' && open) {
            e.stopPropagation();
            setOpen(false);
            setHi(-1);
          }
        }}
      />
      {hasOptions && (
        <button
          type="button"
          tabIndex={-1}
          aria-label="แสดงตัวเลือก"
          onMouseDown={(e) => {
            e.preventDefault();
            setFilterMode(false);
            setOpen((v) => !v);
            setHi(-1);
          }}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 cursor-pointer"
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      )}
      {open && shown.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
          {shown.map((opt, idx) => (
            <button
              key={opt}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                pick(opt);
              }}
              className={`block w-full px-3 py-1.5 text-left text-sm cursor-pointer ${
                idx === hi
                  ? 'bg-emerald-50 font-medium text-emerald-800'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {opt}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface ProductsPageProps {
  products: Product[];
  categories: string[];
  canEdit: boolean;
  readOnly: boolean;
  onRefresh: () => void;
}

export function ProductsPage({
  products,
  categories,
  canEdit,
  readOnly,
  onRefresh,
}: ProductsPageProps) {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ProductFormState | null>(null);
  const [cropSrc, setCropSrc] = useState('');
  const [busy, setBusy] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);

  const nameOptions = useMemo(
    () => [...new Set(products.map((p) => p.name).filter(Boolean))],
    [products]
  );

  const unitOptions = useMemo(
    () => [...new Set([...UNIT_PRESETS, ...products.map((p) => p.unit).filter(Boolean)])],
    [products]
  );

  const categoryOptions = useMemo(
    () => [
      ...new Set([
        ...categories.map((c) => c.trim()).filter(Boolean),
        ...products.map((p) => (p.category || '').trim()).filter(Boolean),
      ]),
    ],
    [categories, products]
  );

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...products]
      .filter(
        (p) => !q || `${p.name} ${p.size} ${p.barcode} ${p.category || ''}`.toLowerCase().includes(q)
      )
      .sort(sortProducts);
  }, [products, search]);

  // นับจากสินค้าที่ยังมีอยู่ เพราะตัวที่ติ๊กไว้อาจถูกลบจากเครื่องอื่น
  const tickedCount = products.filter((p) => ticked.has(p.id)).length;
  const shownTicked = list.filter((p) => ticked.has(p.id)).length;
  const allShownTicked = list.length > 0 && shownTicked === list.length;

  function tick(items: Product[], on: boolean) {
    setTicked((prev) => {
      const next = new Set(prev);
      for (const p of items) {
        if (on) next.add(p.id);
        else next.delete(p.id);
      }
      return next;
    });
  }

  function openEdit(p: Product) {
    setEditing({
      id: p.id,
      name: p.name || '',
      size: p.size || '',
      unit: p.unit || 'ชิ้น',
      price: String(p.price ?? 0),
      min_qty: String(p.min_qty ?? 0),
      sort_order: String(p.sort_order ?? 0),
      barcode: p.barcode || '',
      category: p.category || '',
      image: p.image || '',
    });
  }

  function handleImagePick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editing) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error('ไฟล์รูปต้องมีขนาดไม่เกิน 10 MB');
      return;
    }
    setCropSrc(URL.createObjectURL(file));
  }

  function closeCrop() {
    if (cropSrc.startsWith('blob:')) URL.revokeObjectURL(cropSrc);
    setCropSrc('');
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    try {
      await api.saveProduct({
        id: editing.id,
        name: editing.name.trim(),
        size: editing.size.trim(),
        unit: editing.unit.trim() || 'ชิ้น',
        price: Number(editing.price) || 0,
        min_qty: Number(editing.min_qty) || 0,
        sort_order: Number(editing.sort_order) || 0,
        barcode: editing.barcode.trim(),
        category: editing.category.trim(),
        image: editing.image || '',
      });
      setEditing(null);
      toast.success('บันทึกสินค้าแล้ว');
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(p: Product) {
    try {
      await api.setProductActive(p.id, p.active === 0);
      toast.success(p.active ? 'ปิดใช้งานสินค้าแล้ว' : 'เปิดใช้งานสินค้าแล้ว');
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function handleDelete(p: Product) {
    const label = [p.name, p.size].filter(Boolean).join(' ');
    if (
      !(await api.confirm(
        `ลบสินค้า "${label}" ถาวร?\n(ประวัติบิลขายเดิมจะยังคงอยู่ แต่สินค้านี้จะหายจากหน้าร้านและหน้าเว็บทั้งหมด)`,
        'ลบสินค้า'
      ))
    ) {
      return;
    }
    try {
      await api.deleteProduct(p.id);
      toast.success(`ลบสินค้า "${label}" แล้ว`);
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function handleExport() {
    try {
      const saved = await api.exportCsv(
        `packpos-stock-${todayStr()}.csv`,
        ['สินค้า', 'หมวดหมู่', 'ขนาด', 'บาร์โค้ด', 'หน่วย', 'ราคาขาย', 'คงเหลือ', 'แจ้งเตือนเมื่อ <=', 'สถานะ'],
        list.map((p) => [
          p.name,
          p.category || '',
          p.size,
          p.barcode || '',
          p.unit,
          p.price,
          p.stock_qty,
          p.min_qty,
          p.active ? 'ใช้งาน' : 'ปิดใช้งาน',
        ])
      );
      if (saved) toast.success('ส่งออก CSV แล้ว');
    } catch (err) {
      toast.error(String(err));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-lg font-bold text-slate-900">สินค้า ({list.length})</h1>
          <p className="text-xs text-slate-500">จัดการรายการสินค้า ราคา และบาร์โค้ด</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาชื่อ / หมวดหมู่ / บาร์โค้ด"
            className="h-10 flex-1 rounded-xl bg-white sm:w-56 sm:flex-none"
          />
          <Button variant="outline" size="sm" className="h-10 rounded-xl bg-white" onClick={handleExport}>
            <Download className="h-4 w-4" />
            CSV
          </Button>
          {canEdit && (
            <Button
              size="sm"
              className="h-10 rounded-xl bg-emerald-600 px-3.5 text-white hover:bg-emerald-700"
              disabled={readOnly}
              onClick={() =>
                setEditing({
                  name: '',
                  size: '',
                  unit: 'ชิ้น',
                  price: '',
                  min_qty: '0',
                  sort_order: '0',
                  barcode: '',
                  category: '',
                  image: '',
                })
              }
            >
              <Plus className="h-4 w-4" />
              เพิ่มสินค้า
            </Button>
          )}
        </div>
      </div>

      {canEdit && tickedCount > 0 && (
        <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-sm text-emerald-900 shadow-sm">
          <span role="status">
            เลือกแล้ว <b>{tickedCount}</b> รายการ
            {tickedCount > shownTicked && ` (ไม่อยู่ในผลค้นหานี้ ${tickedCount - shownTicked})`}
          </span>
          <span className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setTicked(new Set())}>
              ยกเลิกที่เลือก
            </Button>
            <Button
              size="sm"
              className="bg-emerald-600 text-white hover:bg-emerald-700"
              disabled={readOnly}
              onClick={() => setBulkOpen(true)}
            >
              <Pencil className="h-3.5 w-3.5" />
              แก้ไข {tickedCount} รายการ
            </Button>
          </span>
        </div>
      )}

      {bulkOpen && (
        <BulkEditDialog
          category={null}
          selected={ticked}
          products={products}
          categories={categoryOptions}
          readOnly={readOnly}
          onClose={() => setBulkOpen(false)}
          onSaved={() => {
            setTicked(new Set());
            onRefresh();
          }}
        />
      )}

      {/* Mobile Card List (< md) */}
      <div className="space-y-2 md:hidden">
        {canEdit && list.length > 0 && (
          <label className="flex w-fit items-center gap-2 px-1 py-1.5 text-sm text-slate-600">
            <Checkbox checked={allShownTicked} onCheckedChange={(v) => tick(list, v === true)} />
            เลือกทั้งหมดที่แสดง
          </label>
        )}
        {list.map((p, idx) => {
          const out = p.stock_qty <= 0;
          const low = !out && p.min_qty > 0 && p.stock_qty <= p.min_qty;
          return (
            <div
              key={p.id}
              className={`rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs ${!p.active ? 'opacity-60' : ''}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2.5">
                  {canEdit && (
                    <label className="-m-2 p-2.5">
                      <Checkbox
                        aria-label={`เลือก ${[p.name, p.size].filter(Boolean).join(' ')}`}
                        checked={ticked.has(p.id)}
                        onCheckedChange={(v) => tick([p], v === true)}
                      />
                    </label>
                  )}
                  {p.image && (
                    <img
                      src={p.image}
                      alt={p.name}
                      className="h-11 w-11 shrink-0 rounded-xl border border-slate-200 object-cover bg-slate-50"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900">
                      <span className="mr-1.5 font-mono text-xs font-normal text-slate-400">
                        #{idx + 1}
                      </span>
                      {p.name}
                      {p.size ? ` · ${p.size}` : ''}
                    </div>
                    {p.category && (
                      <div className="mt-0.5 text-xs text-emerald-700">{p.category}</div>
                    )}
                    {p.barcode && (
                      <div className="mt-0.5 font-mono text-xs text-slate-400">{p.barcode}</div>
                    )}
                  </div>
                </div>
                <Badge variant={p.active ? 'ok' : 'off'}>
                  {p.active ? 'ใช้งาน' : 'ปิดขาย'}
                </Badge>
              </div>
              <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2.5">
                <div className="flex items-baseline gap-3">
                  <span className="text-base font-extrabold tabular-nums text-emerald-700">
                    {money(p.price)} ฿
                  </span>
                  <Badge variant={out ? 'void' : low ? 'warn' : 'off'}>
                    คงเหลือ {int(p.stock_qty)} {p.unit}
                  </Badge>
                </div>
                <div className="flex items-center gap-1">
                  {canEdit && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-8 rounded-lg"
                        disabled={readOnly}
                        onClick={() => openEdit(p)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        แก้
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 rounded-lg px-2 text-xs"
                        disabled={readOnly}
                        onClick={() => toggleActive(p)}
                      >
                        {p.active ? 'ปิด' : 'เปิด'}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 rounded-lg text-red-600 hover:bg-red-50 hover:text-red-700"
                        title="ลบสินค้า"
                        disabled={readOnly}
                        onClick={() => handleDelete(p)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {!list.length && (
          <div className="rounded-2xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-400">
            ยังไม่มีสินค้า
          </div>
        )}
      </div>

      {/* Desktop Table (>= md) */}
      <Card className="hidden overflow-hidden rounded-2xl border-slate-200 md:block">
        <CardContent className="p-0">
          {list.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  {canEdit && (
                    <TableHead className="w-10 p-0">
                      <label className="flex cursor-pointer items-center justify-center p-3">
                        <Checkbox
                          aria-label="เลือกทั้งหมดที่แสดง"
                          checked={allShownTicked}
                          onCheckedChange={(v) => tick(list, v === true)}
                        />
                      </label>
                    </TableHead>
                  )}
                  <TableHead className="w-12 text-center">#</TableHead>
                  <TableHead>ชื่อสินค้า</TableHead>
                  <TableHead>หมวดหมู่</TableHead>
                  <TableHead>ขนาด</TableHead>
                  <TableHead>บาร์โค้ด</TableHead>
                  <TableHead>หน่วย</TableHead>
                  <TableHead className="text-right">ราคาขาย</TableHead>
                  <TableHead className="text-right">คงเหลือ</TableHead>
                  <TableHead className="text-right">จุดสั่งซื้อ</TableHead>
                  <TableHead>สถานะ</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((p, idx) => (
                  <TableRow
                    key={p.id}
                    className={cn(!p.active && 'opacity-60', ticked.has(p.id) && 'bg-emerald-50/60')}
                  >
                    {canEdit && (
                      <TableCell className="p-0">
                        <label className="flex cursor-pointer items-center justify-center p-3">
                          <Checkbox
                            aria-label={`เลือก ${[p.name, p.size].filter(Boolean).join(' ')}`}
                            checked={ticked.has(p.id)}
                            onCheckedChange={(v) => tick([p], v === true)}
                          />
                        </label>
                      </TableCell>
                    )}
                    <TableCell className="text-center font-mono text-xs tabular-nums text-muted-foreground">
                      {idx + 1}
                    </TableCell>
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-2.5">
                        {p.image && (
                          <img
                            src={p.image}
                            alt={p.name}
                            className="h-9 w-9 shrink-0 rounded-lg border border-slate-200 object-cover bg-slate-50"
                          />
                        )}
                        <span>{p.name}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs text-slate-600">{p.category || '-'}</TableCell>
                    <TableCell>{p.size || '-'}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {p.barcode || '-'}
                    </TableCell>
                    <TableCell>{p.unit}</TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {money(p.price)}
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {int(p.stock_qty)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{int(p.min_qty)}</TableCell>
                    <TableCell>
                      <Badge variant={p.active ? 'ok' : 'off'}>
                        {p.active ? 'ใช้งาน' : 'ปิดขาย'}
                      </Badge>
                    </TableCell>
                    <TableCell className="space-x-1.5 text-right">
                      {canEdit && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={readOnly}
                            onClick={() => openEdit(p)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            แก้ไข
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={readOnly}
                            onClick={() => toggleActive(p)}
                          >
                            {p.active ? 'ปิดขาย' : 'เปิดขาย'}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-red-600 hover:bg-red-50 hover:text-red-700"
                            disabled={readOnly}
                            onClick={() => handleDelete(p)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            ลบ
                          </Button>
                        </>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-10 text-center text-sm text-muted-foreground">ยังไม่มีสินค้า</div>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(editing)} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing?.id ? 'แก้ไขสินค้า' : 'เพิ่มสินค้าใหม่'}</DialogTitle>
          </DialogHeader>
          {editing && (
            <form onSubmit={handleSave} className="grid gap-3">
              {/* Product Image Picker */}
              <div className="flex items-center gap-3">
                {editing.image ? (
                  <div className="relative h-16 w-24 shrink-0">
                    <img
                      src={editing.image}
                      alt="รูปสินค้า"
                      className="h-16 w-24 rounded-xl border border-slate-200 object-cover bg-slate-50"
                    />
                    <button
                      type="button"
                      onClick={() => setEditing({ ...editing, image: '' })}
                      className="absolute -right-1.5 -top-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-slate-800 text-white shadow hover:bg-red-600"
                      title="ลบรูป"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ) : (
                  <div className="flex h-16 w-24 shrink-0 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 text-slate-400">
                    <ImagePlus className="h-6 w-6" />
                  </div>
                )}
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-xs font-medium text-slate-600">รูปสินค้า (ไม่บังคับ)</div>
                  <Input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={handleImagePick}
                    className="h-9 text-xs"
                  />
                  {editing.image && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setCropSrc(editing.image)}
                    >
                      <Crop className="h-3.5 w-3.5" />
                      ปรับตำแหน่ง
                    </Button>
                  )}
                </div>
              </div>

              <label className="grid gap-1 text-xs font-medium text-slate-600">
                ชื่อสินค้า
                <ComboInput
                  value={editing.name}
                  onChange={(v) => setEditing({ ...editing, name: v })}
                  options={nameOptions}
                  placeholder="ระบุชื่อสินค้า"
                  required
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                หมวดหมู่
                <ComboInput
                  value={editing.category}
                  onChange={(v) => setEditing({ ...editing, category: v })}
                  options={categoryOptions}
                  placeholder="ไม่บังคับ เช่น เครื่องดื่ม, ขนม"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  ขนาด / เบอร์
                  <Input
                    value={editing.size}
                    onChange={(e) => setEditing({ ...editing, size: e.target.value })}
                    placeholder="ไม่บังคับ เช่น S, M, L"
                  />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  หน่วย
                  <ComboInput
                    value={editing.unit}
                    onChange={(v) => setEditing({ ...editing, unit: v })}
                    options={unitOptions}
                    placeholder="เลือกหรือพิมพ์ เช่น ชิ้น"
                  />
                </label>
              </div>
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                บาร์โค้ด / SKU (ยิงสแกนเนอร์ใส่ช่องนี้ได้)
                <Input
                  value={editing.barcode}
                  onChange={(e) => setEditing({ ...editing, barcode: e.target.value })}
                  placeholder="ไม่บังคับ เช่น 8851234567890"
                  className="font-mono"
                />
              </label>
              <div className="grid grid-cols-3 gap-2">
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  ราคาขาย (฿)
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    placeholder="0"
                    value={editing.price}
                    onChange={(e) => setEditing({ ...editing, price: e.target.value })}
                    required
                  />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  แจ้งเตือนเมื่อ &lt;=
                  <Input
                    type="number"
                    min={0}
                    placeholder="0"
                    value={editing.min_qty}
                    onChange={(e) => setEditing({ ...editing, min_qty: e.target.value })}
                  />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  ลำดับแสดง
                  <Input
                    type="number"
                    placeholder="0"
                    value={editing.sort_order}
                    onChange={(e) => setEditing({ ...editing, sort_order: e.target.value })}
                  />
                </label>
              </div>
              <div className="mt-1 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                  ยกเลิก
                </Button>
                <Button type="submit" disabled={busy}>
                  บันทึก
                </Button>
              </div>
            </form>
          )}
          {cropSrc && (
            <ImageCropDialog
              src={cropSrc}
              onCancel={closeCrop}
              onDone={(image) => {
                setEditing((prev) => (prev ? { ...prev, image } : prev));
                closeCrop();
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
