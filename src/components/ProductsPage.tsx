import { useMemo, useState, type FormEvent } from 'react';
import { Download, Pencil, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import type { Product } from '@/types';

interface ProductsPageProps {
  products: Product[];
  readOnly: boolean;
  onRefresh: () => void;
}

export function ProductsPage({ products, readOnly, onRefresh }: ProductsPageProps) {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Partial<Product> | null>(null);
  const [busy, setBusy] = useState(false);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...products]
      .filter((p) => !q || `${p.name} ${p.size} ${p.barcode}`.toLowerCase().includes(q))
      .sort(sortProducts);
  }, [products, search]);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    try {
      await api.saveProduct({
        id: editing.id,
        name: editing.name || '',
        size: editing.size || '',
        unit: editing.unit || 'ใบ',
        price: Number(editing.price) || 0,
        min_qty: Number(editing.min_qty) || 0,
        sort_order: Number(editing.sort_order) || 0,
        barcode: editing.barcode || '',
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

  async function handleExport() {
    try {
      const saved = await api.exportCsv(
        `packpos-stock-${todayStr()}.csv`,
        ['สินค้า', 'ขนาด', 'บาร์โค้ด', 'หน่วย', 'ราคาขาย', 'คงเหลือ', 'แจ้งเตือนเมื่อ <=', 'สถานะ'],
        list.map((p) => [
          p.name,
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
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>รายการสินค้าทั้งหมด ({list.length})</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ค้นหาสินค้า"
              className="w-48"
            />
            <Button variant="outline" size="sm" onClick={handleExport}>
              <Download className="h-3.5 w-3.5" />
              CSV
            </Button>
            <Button
              size="sm"
              disabled={readOnly}
              onClick={() =>
                setEditing({
                  name: '',
                  size: '',
                  unit: 'ใบ',
                  price: 0,
                  min_qty: 0,
                  sort_order: 0,
                  barcode: '',
                })
              }
            >
              <Plus className="h-4 w-4" />
              เพิ่มสินค้า
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {list.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>ชื่อสินค้า</TableHead>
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
                {list.map((p) => (
                  <TableRow key={p.id} className={!p.active ? 'opacity-60' : ''}>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell>{p.size || '-'}</TableCell>
                    <TableCell className="font-mono text-xs text-muted-foreground">
                      {p.barcode || '-'}
                    </TableCell>
                    <TableCell>{p.unit}</TableCell>
                    <TableCell className="text-right">{money(p.price)}</TableCell>
                    <TableCell className="text-right font-semibold">{int(p.stock_qty)}</TableCell>
                    <TableCell className="text-right">{int(p.min_qty)}</TableCell>
                    <TableCell>
                      <Badge variant={p.active ? 'ok' : 'off'}>
                        {p.active ? 'ใช้งาน' : 'ปิดขาย'}
                      </Badge>
                    </TableCell>
                    <TableCell className="space-x-1.5 text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={readOnly}
                        onClick={() => setEditing({ ...p })}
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
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-8 text-center text-sm text-muted-foreground">ยังไม่มีสินค้า</div>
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
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                ชื่อสินค้า
                <Input
                  value={editing.name || ''}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  placeholder="เช่น กล่องไปรษณีย์"
                  required
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  ขนาด / เบอร์
                  <Input
                    value={editing.size || ''}
                    onChange={(e) => setEditing({ ...editing, size: e.target.value })}
                    placeholder="เช่น 2B"
                  />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  หน่วย
                  <Input
                    value={editing.unit || 'ใบ'}
                    onChange={(e) => setEditing({ ...editing, unit: e.target.value })}
                  />
                </label>
              </div>
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                บาร์โค้ด / SKU (ยิงสแกนเนอร์ใส่ช่องนี้ได้)
                <Input
                  value={editing.barcode || ''}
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
                    value={editing.price ?? 0}
                    onChange={(e) => setEditing({ ...editing, price: Number(e.target.value) })}
                    required
                  />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  แจ้งเตือนเมื่อ &lt;=
                  <Input
                    type="number"
                    min={0}
                    value={editing.min_qty ?? 0}
                    onChange={(e) => setEditing({ ...editing, min_qty: Number(e.target.value) })}
                  />
                </label>
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  ลำดับแสดง
                  <Input
                    type="number"
                    value={editing.sort_order ?? 0}
                    onChange={(e) => setEditing({ ...editing, sort_order: Number(e.target.value) })}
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
        </DialogContent>
      </Dialog>
    </div>
  );
}
