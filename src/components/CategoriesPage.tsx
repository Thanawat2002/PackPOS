import { useMemo, useState, type FormEvent } from 'react';
import { FolderOpen, ListChecks, Pencil, Plus, Search, TableProperties, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { BulkEditDialog } from '@/components/BulkEditDialog';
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
import { money, sortProducts } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { Product } from '@/types';

interface CategoriesPageProps {
  categories: string[];
  products: Product[];
  canDelete: boolean;
  readOnly: boolean;
  onRefresh: () => void;
}

type AssignFilter = 'all' | 'selected' | 'uncategorized';

export function CategoriesPage({
  categories,
  products,
  canDelete,
  readOnly,
  onRefresh,
}: CategoriesPageProps) {
  const [newName, setNewName] = useState('');
  const [renaming, setRenaming] = useState<{ oldName: string; value: string } | null>(null);
  const [assignCat, setAssignCat] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [assignSearch, setAssignSearch] = useState('');
  const [assignFilter, setAssignFilter] = useState<AssignFilter>('all');
  const [bulkEdit, setBulkEdit] = useState<{ category: string | null } | null>(null);
  const [busy, setBusy] = useState(false);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) {
      const c = (p.category || '').trim();
      if (c) map.set(c, (map.get(c) || 0) + 1);
    }
    return map;
  }, [products]);

  const sortedProducts = useMemo(() => [...products].sort(sortProducts), [products]);

  const filteredAssignProducts = useMemo(() => {
    const q = assignSearch.trim().toLowerCase();
    return sortedProducts.filter((p) => {
      if (assignFilter === 'selected' && !selectedIds.has(p.id)) return false;
      if (assignFilter === 'uncategorized' && (p.category || '').trim() !== '') return false;
      return !q || `${p.name} ${p.size} ${p.barcode} ${p.category || ''}`.toLowerCase().includes(q);
    });
  }, [sortedProducts, assignSearch, assignFilter, selectedIds]);

  function openAssignModal(cat: string) {
    const initial = new Set(
      products.filter((p) => (p.category || '').trim() === cat).map((p) => p.id)
    );
    setSelectedIds(initial);
    setAssignSearch('');
    setAssignFilter('all');
    setAssignCat(cat);
  }

  function toggleProduct(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const p of filteredAssignProducts) next.add(p.id);
      return next;
    });
  }

  function clearVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const p of filteredAssignProducts) next.delete(p.id);
      return next;
    });
  }

  async function handleSaveAssign() {
    if (!assignCat) return;
    setBusy(true);
    try {
      await api.setCategoryProducts(assignCat, [...selectedIds]);
      toast.success(`บันทึกสินค้าในหมวด "${assignCat}" แล้ว (${selectedIds.size} รายการ)`);
      setAssignCat(null);
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    if (categories.includes(name)) {
      toast.error(`มีหมวดหมู่ "${name}" อยู่แล้ว`);
      return;
    }
    setBusy(true);
    try {
      await api.saveCategories([...categories, name]);
      setNewName('');
      toast.success(`เพิ่มหมวดหมู่ "${name}" แล้ว`);
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRename(e: FormEvent) {
    e.preventDefault();
    if (!renaming) return;
    const next = renaming.value.trim();
    if (!next) return;
    if (next === renaming.oldName) {
      setRenaming(null);
      return;
    }
    setBusy(true);
    try {
      await api.renameCategory(renaming.oldName, next);
      setRenaming(null);
      toast.success(`เปลี่ยนชื่อหมวดหมู่เป็น "${next}" แล้ว`);
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(name: string) {
    const cnt = counts.get(name) || 0;
    const msg =
      cnt > 0
        ? `ลบหมวดหมู่ "${name}"?\nสินค้า ${cnt} รายการในหมวดนี้จะยังคงอยู่ (ถูกย้ายเป็นไม่มีหมวดหมู่)`
        : `ลบหมวดหมู่ "${name}"?`;
    if (!(await api.confirm(msg, 'ลบหมวดหมู่'))) return;
    setBusy(true);
    try {
      await api.deleteCategory(name);
      toast.success(`ลบหมวดหมู่ "${name}" แล้ว`);
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-lg font-bold text-slate-900">หมวดหมู่สินค้า ({categories.length})</h1>
          <p className="text-xs text-slate-500">
            สร้างหมวดหมู่และติ๊กเลือกสินค้าเข้าหมวด เพื่อให้เลือกขายหน้าร้านได้รวดเร็ว
          </p>
        </div>
        {canDelete && (
          <Button
            variant="outline"
            className="h-10 rounded-xl bg-white"
            disabled={readOnly || busy || !products.length}
            onClick={() => setBulkEdit({ category: null })}
          >
            <TableProperties className="h-4 w-4" />
            แก้ไขสินค้าทุกหมวด
          </Button>
        )}
      </div>

      {bulkEdit && (
        <BulkEditDialog
          category={bulkEdit.category}
          products={products}
          categories={categories}
          readOnly={readOnly}
          onClose={() => setBulkEdit(null)}
          onSaved={onRefresh}
        />
      )}

      {/* Add Category Bar */}
      <Card className="rounded-2xl border-slate-200">
        <CardContent className="p-3.5">
          <form onSubmit={handleAdd} className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="พิมพ์ชื่อหมวดหมู่ใหม่ เช่น เครื่องดื่ม, ขนม, ของใช้..."
              className="h-10 flex-1 rounded-xl bg-white"
              disabled={readOnly || busy}
            />
            <Button
              type="submit"
              className="h-10 rounded-xl bg-emerald-600 px-4 text-white hover:bg-emerald-700"
              disabled={readOnly || busy || !newName.trim()}
            >
              <Plus className="h-4 w-4" />
              เพิ่มหมวดหมู่
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Category List */}
      <Card className="overflow-hidden rounded-2xl border-slate-200">
        <CardContent className="p-0">
          {categories.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12 text-center">#</TableHead>
                  <TableHead>ชื่อหมวดหมู่</TableHead>
                  <TableHead className="text-right">จำนวนสินค้า</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {categories.map((cat, idx) => (
                  <TableRow key={cat}>
                    <TableCell className="text-center font-mono text-xs tabular-nums text-muted-foreground">
                      {idx + 1}
                    </TableCell>
                    <TableCell className="font-medium">
                      <span className="inline-flex items-center gap-2">
                        <FolderOpen className="h-4 w-4 text-emerald-600" />
                        {cat}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <Badge variant="off">{counts.get(cat) || 0} รายการ</Badge>
                    </TableCell>
                    <TableCell className="space-x-1.5 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        className="border-emerald-200 text-emerald-700 hover:bg-emerald-50"
                        disabled={readOnly || busy}
                        onClick={() => openAssignModal(cat)}
                      >
                        <ListChecks className="h-3.5 w-3.5" />
                        เลือกสินค้า
                      </Button>
                      {canDelete && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={readOnly || busy || !counts.get(cat)}
                          onClick={() => setBulkEdit({ category: cat })}
                        >
                          <TableProperties className="h-3.5 w-3.5" />
                          แก้ไขสินค้า
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={readOnly || busy}
                        onClick={() => setRenaming({ oldName: cat, value: cat })}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        เปลี่ยนชื่อ
                      </Button>
                      {canDelete && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-red-600 hover:bg-red-50 hover:text-red-700"
                          disabled={readOnly || busy}
                          onClick={() => handleDelete(cat)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          ลบ
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-12 text-center text-sm text-muted-foreground">
              ยังไม่มีหมวดหมู่ — พิมพ์ชื่อด้านบนแล้วกด &quot;เพิ่มหมวดหมู่&quot; ได้เลย
            </div>
          )}
        </CardContent>
      </Card>

      {/* Assign Products Modal (Checkbox Picker) */}
      <Dialog open={Boolean(assignCat)} onOpenChange={(o) => !o && setAssignCat(null)}>
        <DialogContent className="w-[min(540px,95vw)]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FolderOpen className="h-4 w-4 text-emerald-600" />
              เลือกสินค้าในหมวด &quot;{assignCat}&quot;
            </DialogTitle>
          </DialogHeader>
          {assignCat && (
            <div className="space-y-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  value={assignSearch}
                  onChange={(e) => setAssignSearch(e.target.value)}
                  placeholder="ค้นหาชื่อสินค้า / ขนาด / บาร์โค้ด..."
                  className="pl-9"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      ['all', 'ทั้งหมด'],
                      ['selected', `เลือกแล้ว (${selectedIds.size})`],
                      ['uncategorized', 'ยังไม่มีหมวด'],
                    ] as [AssignFilter, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setAssignFilter(id)}
                      className={cn(
                        'cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                        assignFilter === id
                          ? 'bg-slate-900 text-white'
                          : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={selectAllVisible}
                    className="cursor-pointer font-medium text-emerald-700 hover:underline"
                  >
                    เลือกทั้งหมด
                  </button>
                  <span className="text-slate-300">|</span>
                  <button
                    type="button"
                    onClick={clearVisible}
                    className="cursor-pointer text-slate-500 hover:underline"
                  >
                    ล้างที่แสดง
                  </button>
                </div>
              </div>

              <div className="max-h-[50vh] divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white">
                {filteredAssignProducts.length ? (
                  filteredAssignProducts.map((p) => {
                    const checked = selectedIds.has(p.id);
                    const otherCat =
                      (p.category || '').trim() && (p.category || '').trim() !== assignCat
                        ? (p.category || '').trim()
                        : '';
                    return (
                      <label
                        key={p.id}
                        className={cn(
                          'flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-slate-50',
                          checked && 'bg-emerald-50/50'
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => toggleProduct(p.id)}
                          />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium text-slate-900">
                              {p.name}
                              {p.size ? ` · ${p.size}` : ''}
                            </div>
                            <div className="flex items-center gap-2 text-xs text-slate-400">
                              <span>
                                {money(p.price)} ฿ / {p.unit}
                              </span>
                              {otherCat && (
                                <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700">
                                  เดิม: {otherCat}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        {!p.active && <Badge variant="off">ปิดขาย</Badge>}
                      </label>
                    );
                  })
                ) : (
                  <div className="py-8 text-center text-sm text-slate-400">ไม่พบสินค้า</div>
                )}
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-xs text-slate-500">
                  เลือกไว้ <b className="text-slate-900">{selectedIds.size}</b> รายการ
                </span>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" onClick={() => setAssignCat(null)}>
                    ยกเลิก
                  </Button>
                  <Button
                    type="button"
                    className="bg-emerald-600 text-white hover:bg-emerald-700"
                    disabled={busy}
                    onClick={handleSaveAssign}
                  >
                    บันทึก
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Rename Category Modal */}
      <Dialog open={Boolean(renaming)} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>เปลี่ยนชื่อหมวดหมู่</DialogTitle>
          </DialogHeader>
          {renaming && (
            <form onSubmit={handleRename} className="grid gap-3">
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                ชื่อหมวดหมู่ใหม่
                <Input
                  value={renaming.value}
                  onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
                  required
                  autoFocus
                />
              </label>
              <p className="text-xs text-muted-foreground">
                สินค้าทุกชิ้นในหมวด &quot;{renaming.oldName}&quot; จะถูกอัปเดตเป็นชื่อใหม่ให้อัตโนมัติ
              </p>
              <div className="mt-1 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setRenaming(null)}>
                  ยกเลิก
                </Button>
                <Button type="submit" disabled={busy || !renaming.value.trim()}>
                  บันทึก
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
