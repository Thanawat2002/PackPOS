import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Download, Eye, PlusCircle, Printer, RefreshCw, Undo2 } from 'lucide-react';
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
import { nameOf } from '@/lib/names';
import type { Movement, Product, SettingsMap } from '@/types';

interface StockPageProps {
  products: Product[];
  settings: SettingsMap;
  loggedInUser: string;
  canDelete: boolean;
  readOnly: boolean;
  onRefresh: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

export function StockPage({
  products,
  settings,
  loggedInUser,
  canDelete,
  readOnly,
  onRefresh,
  onPreview,
}: StockPageProps) {
  const [type, setType] = useState<'IN' | 'OUT' | 'ADJUST'>('IN');
  const canAdjust = canDelete;

  useEffect(() => {
    if (!canAdjust && type === 'ADJUST') {
      setType('IN');
    }
  }, [canAdjust, type]);
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('');
  const [person, setPerson] = useState(nameOf(loggedInUser));

  useEffect(() => {
    if (loggedInUser && !person) {
      setPerson(nameOf(loggedInUser));
    }
  }, [loggedInUser, person]);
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

  async function handleDeleteMove(m: Movement) {
    const label = `${MOVE_TYPE_TH[m.type] || m.type} ${m.name} ${m.size || ''} (${m.qty > 0 ? `+${m.qty}` : m.qty} ${m.unit})`;
    if (
      !(await api.confirm(
        `กลับยอดรายการ "${m.doc_no}" (${label})?\nรายการเดิมจะยังอยู่ และระบบจะเพิ่มรายการกลับยอดเพื่อแก้สต๊อกให้ทุกเครื่อง`,
        'กลับยอดรายการสต๊อก'
      ))
    ) {
      return;
    }
    try {
      await api.deleteMovement(m.id);
      toast.success(`กลับยอดรายการ ${m.doc_no} แล้ว`);
      loadMoves();
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!productId) return;
    setBusy(true);
    try {
      const mv = await api.addMovement({
        type,
        product_id: productId,
        qty: parseInt(qty, 10),
        // ช่องนี้แสดงชื่อ แต่เก็บเป็น username เหมือนบิลและกะ
        person: person.trim() === nameOf(loggedInUser) ? loggedInUser : person.trim(),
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
          nameOf(m.person),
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
      <Card className="rounded-2xl border-slate-200">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <PlusCircle className="h-4 w-4 text-emerald-700" />
            รับเข้า / เบิกใช้ / ปรับยอดสต๊อก
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-3">
            {/* Segmented Movement Type */}
            <div
              className={`grid gap-1.5 rounded-xl bg-slate-100 p-1 sm:max-w-md ${
                canAdjust ? 'grid-cols-3' : 'grid-cols-2'
              }`}
            >
              {(
                [
                  ['IN', 'รับเข้า (+)'],
                  ['OUT', 'เบิกใช้ (-)'],
                  ...(canAdjust ? ([['ADJUST', 'ปรับยอด']] as const) : []),
                ] as ['IN' | 'OUT' | 'ADJUST', string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setType(id)}
                  className={`h-9 cursor-pointer rounded-lg text-xs font-semibold transition-all sm:text-sm ${
                    type === id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12">
              <label className="grid gap-1 text-xs font-medium text-slate-600 lg:col-span-4">
                สินค้า
                <Select
                  value={productId}
                  onChange={(e) => setProductId(e.target.value)}
                  className="h-10 w-full rounded-xl"
                >
                  {activeProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.size} (คงเหลือ {p.stock_qty})
                    </option>
                  ))}
                </Select>
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600 lg:col-span-2">
                {type === 'ADJUST' ? 'ยอดที่นับได้จริง' : 'จำนวน'}
                <Input
                  type="number"
                  inputMode="numeric"
                  min={type === 'ADJUST' ? 0 : 1}
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  required
                  className="h-10 rounded-xl"
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600 lg:col-span-2">
                ผู้ทำรายการ
                <Input
                  value={person}
                  onChange={(e) => setPerson(e.target.value)}
                  placeholder="ชื่อพนักงาน"
                  className="h-10 rounded-xl"
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600 lg:col-span-2">
                หมายเหตุ
                <Input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="ไม่บังคับ"
                  className="h-10 rounded-xl"
                />
              </label>
              <div className="flex items-end lg:col-span-2">
                <Button
                  type="submit"
                  className="h-10 w-full rounded-xl bg-emerald-600 text-white hover:bg-emerald-700"
                  disabled={busy || readOnly || !activeProducts.length}
                >
                  บันทึก
                </Button>
              </div>
            </div>
          </form>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold text-slate-900">ความเคลื่อนไหวสต๊อกล่าสุด</h2>
        <div className="flex items-center gap-2">
          <Select
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            className="h-9 rounded-xl bg-white"
          >
            <option value="">ทุกประเภท</option>
            <option value="IN">รับเข้า</option>
            <option value="OUT">เบิกใช้ในร้าน</option>
            <option value="ADJUST">ปรับยอด</option>
            <option value="SALE">ขาย</option>
            <option value="VOID">ยกเลิกบิล</option>
          </Select>
          <Button variant="outline" size="sm" className="h-9 rounded-xl bg-white" onClick={handleExport}>
            <Download className="h-3.5 w-3.5" />
            CSV
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9 rounded-xl bg-white"
            onClick={loadMoves}
            title="โหลดใหม่"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Mobile Card List (< md) */}
      <div className="space-y-2 md:hidden">
        {moves.map((m) => (
          <div key={m.id} className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-slate-900">
                  {m.name} {m.size}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                  {m.doc_no} · {m.created_at.slice(0, 16)}
                </div>
              </div>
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
            </div>
            <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2">
              <div className="text-sm">
                <span className="font-bold tabular-nums">
                  {m.qty > 0 ? `+${int(m.qty)}` : int(m.qty)} {m.unit}
                </span>
                <span className="ml-2 text-xs text-slate-500">
                  คงเหลือ {int(m.balance_after)}
                </span>
              </div>
              {['IN', 'OUT', 'ADJUST'].includes(m.type) && (
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 rounded-lg px-2 text-xs"
                    onClick={() =>
                      onPreview({
                        title: m.doc_no,
                        html: buildSlip(m, settings, true),
                      })
                    }
                  >
                    <Eye className="h-3 w-3" />
                    ดู
                  </Button>
                  {canDelete && m.can_reverse && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 rounded-lg text-red-600 hover:bg-red-50 hover:text-red-700"
                      title="กลับยอดรายการ"
                      disabled={readOnly}
                      onClick={() => handleDeleteMove(m)}
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}
        {!moves.length && (
          <div className="rounded-2xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-400">
            ยังไม่มีรายการ
          </div>
        )}
      </div>

      {/* Desktop Table (>= md) */}
      <Card className="hidden overflow-hidden rounded-2xl border-slate-200 md:block">
        <CardContent className="p-0">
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
                    <TableCell className="text-right font-semibold tabular-nums">
                      {m.qty > 0 ? `+${int(m.qty)}` : int(m.qty)} {m.unit}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{int(m.balance_after)}</TableCell>
                    <TableCell className="max-w-[200px] truncate text-muted-foreground">
                      {[nameOf(m.person), m.note].filter(Boolean).join(' · ') || '-'}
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
                              api
                                .printHtml(buildSlip(m, settings, true), m.doc_no)
                                .catch((err) => toast.error(String(err)))
                            }
                          >
                            <Printer className="h-3.5 w-3.5" />
                          </Button>
                          {canDelete && m.can_reverse && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-red-600 hover:bg-red-50 hover:text-red-700"
                              title="กลับยอดรายการ"
                              disabled={readOnly}
                              onClick={() => handleDeleteMove(m)}
                            >
                              <Undo2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-10 text-center text-sm text-muted-foreground">ยังไม่มีรายการ</div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
