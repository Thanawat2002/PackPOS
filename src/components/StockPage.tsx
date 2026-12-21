import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Download, Eye, PlusCircle, Printer, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { int, MOVE_TYPE_TH, sortProducts, todayStr } from '@/lib/format';
import { buildSlip } from '@/lib/slip';
import type { Movement, Product, SettingsMap } from '@/types';

interface StockPageProps {
  products: Product[];
  settings: SettingsMap;
  readOnly: boolean;
  onRefresh: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

export function StockPage({
  products,
  settings,
  readOnly,
  onRefresh,
  onPreview,
}: StockPageProps) {
  const [type, setType] = useState<'IN' | 'OUT' | 'ADJUST'>('IN');
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('');
  const [person, setPerson] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const [moves, setMoves] = useState<Movement[]>([]);
  const [filterType, setFilterType] = useState('');

  const activeProducts = [...products].filter((p) => p.active === 1).sort(sortProducts);

  const loadMoves = useCallback(async () => {
    try {
      const list = await api.listMovements({ type: filterType || undefined });
      setMoves(list);
    } catch (err) {
      toast.error(String(err));
    }
  }, [filterType]);

  useEffect(() => {
    loadMoves();
  }, [loadMoves]);

  useEffect(() => {
    if (!productId && activeProducts.length) {
      setProductId(activeProducts[0].id);
    }
  }, [productId, activeProducts]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!productId) return;
    setBusy(true);
    try {
      const mv = await api.addMovement({
        type,
        product_id: productId,
        qty: parseInt(qty, 10),
        person: person.trim(),
        note: note.trim(),
      });
      setQty('');
      setNote('');
      toast.success(`บันทึก #${mv.doc_no} แล้ว (คงเหลือ ${mv.balance_after} ${mv.unit})`);
      onRefresh();
      await loadMoves();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleExport() {
    try {
      const saved = await api.exportCsv(
        `packpos-stock-moves-${todayStr()}.csv`,
        ['เลขที่เอกสาร', 'วันเวลา', 'ประเภท', 'สินค้า', 'ขนาด', 'จำนวน', 'หน่วย', 'คงเหลือ', 'ผู้ทำรายการ', 'หมายเหตุ'],
        moves.map((m) => [
          m.doc_no,
          m.created_at,
          MOVE_TYPE_TH[m.type] || m.type,
          m.name,
          m.size,
          m.qty,
          m.unit,
          m.balance_after,
          m.person,
          m.note,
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
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <PlusCircle className="h-4 w-4 text-emerald-700" />
            รับเข้า / เบิกใช้ / ปรับยอดสต๊อก
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="flex flex-wrap items-end gap-2.5">
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              ประเภท
              <Select
                value={type}
                onChange={(e) => setType(e.target.value as 'IN' | 'OUT' | 'ADJUST')}
              >
                <option value="IN">รับเข้า (+)</option>
                <option value="OUT">เบิกใช้ในร้าน (-)</option>
                <option value="ADJUST">ปรับยอด (นับจริง)</option>
              </Select>
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              สินค้า
              <Select
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                className="w-60"
              >
                {activeProducts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {p.size} (คงเหลือ {p.stock_qty})
                  </option>
                ))}
              </Select>
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              {type === 'ADJUST' ? 'ยอดที่นับได้จริง' : 'จำนวน'}
              <Input
                type="number"
                min={type === 'ADJUST' ? 0 : 1}
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                required
                className="w-28"
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              ผู้ทำรายการ
              <Input
                value={person}
                onChange={(e) => setPerson(e.target.value)}
                placeholder="ชื่อพนักงาน"
                className="w-36"
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              หมายเหตุ
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="ไม่บังคับ"
                className="w-44"
              />
            </label>
            <Button type="submit" disabled={busy || readOnly || !activeProducts.length}>
              บันทึก
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle>ความเคลื่อนไหวสต๊อกล่าสุด</CardTitle>
          <div className="flex items-center gap-2">
            <Select value={filterType} onChange={(e) => setFilterType(e.target.value)}>
              <option value="">ทุกประเภท</option>
              <option value="IN">รับเข้า</option>
              <option value="OUT">เบิกใช้ในร้าน</option>
              <option value="ADJUST">ปรับยอด</option>
              <option value="SALE">ขาย</option>
              <option value="VOID">ยกเลิกบิล</option>
            </Select>
            <Button variant="outline" size="sm" onClick={handleExport}>
              <Download className="h-3.5 w-3.5" />
              CSV
            </Button>
            <Button variant="outline" size="icon" onClick={loadMoves} title="โหลดใหม่">
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {moves.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>เลขเอกสาร</TableHead>
                  <TableHead>วันเวลา</TableHead>
                  <TableHead>ประเภท</TableHead>
                  <TableHead>สินค้า</TableHead>
                  <TableHead className="text-right">จำนวน</TableHead>
                  <TableHead className="text-right">คงเหลือ</TableHead>
                  <TableHead>ผู้ทำ / หมายเหตุ</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {moves.map((m) => (
                  <TableRow key={m.id}>
                    <TableCell className="font-mono text-xs">{m.doc_no}</TableCell>
                    <TableCell>{m.created_at.slice(0, 16)}</TableCell>
                    <TableCell>
                      <Badge
                        variant={
                          m.type === 'IN' || m.type === 'VOID'
                            ? 'ok'
                            : m.type === 'ADJUST'
                            ? 'warn'
                            : 'off'
                        }
                      >
                        {MOVE_TYPE_TH[m.type] || m.type}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {m.name} {m.size}
                    </TableCell>
                    <TableCell className="text-right font-semibold">
                      {m.qty > 0 ? `+${int(m.qty)}` : int(m.qty)} {m.unit}
                    </TableCell>
                    <TableCell className="text-right">{int(m.balance_after)}</TableCell>
                    <TableCell className="max-w-[200px] truncate text-muted-foreground">
                      {[m.person, m.note].filter(Boolean).join(' · ') || '-'}
                    </TableCell>
                    <TableCell className="text-right">
                      {['IN', 'OUT', 'ADJUST'].includes(m.type) && (
                        <div className="inline-flex gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            title="ดูตัวอย่าง"
                            onClick={() =>
                              onPreview({
                                title: m.doc_no,
                                html: buildSlip(m, settings, true),
                              })
                            }
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            title="พิมพ์ซ้ำ"
                            onClick={() =>
                              api.printHtml(buildSlip(m, settings, true), m.doc_no).catch(() => {})
                            }
                          >
                            <Printer className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-8 text-center text-sm text-muted-foreground">ยังไม่มีรายการ</div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
