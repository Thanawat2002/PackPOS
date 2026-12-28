import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Ban, Download, Eye, FileText, Printer, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
import { int, money } from '@/lib/format';
import { buildDailySummary, buildReceipt } from '@/lib/slip';
import { nameOf } from '@/lib/names';
import type { HistoryDay, HistoryShift, Sale, SalesSummary, SettingsMap } from '@/types';

interface HistoryPageProps {
  settings: SettingsMap;
  isStaff: boolean;
  canVoid: boolean;
  readOnly: boolean;
  onRefresh: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

const hhmm = (s: string) => s.slice(11, 16);
const dayMonth = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}`;

/** "17:38 – 28/12 11:53" ใส่วันที่ของเวลาจบเมื่อข้ามวัน */
function shiftTime(s: HistoryShift): string {
  if (!s.closed_at) return `${hhmm(s.opened_at)} – ยังไม่ปิดกะ`;
  const crossed = s.closed_at.slice(0, 10) !== s.opened_at.slice(0, 10);
  return `${hhmm(s.opened_at)} – ${crossed ? `${dayMonth(s.closed_at)} ` : ''}${hhmm(s.closed_at)}`;
}

function shiftLabel(s: HistoryShift): string {
  const who = s.id ? `${shiftTime(s)} · ${nameOf(s.staff)}` : 'บิลที่ไม่มีกะ';
  return `${who} · ${int(s.bills)} บิล`;
}

export function HistoryPage({
  settings,
  isStaff,
  canVoid,
  readOnly,
  onRefresh,
  onPreview,
}: HistoryPageProps) {
  const [hist, setHist] = useState<HistoryDay | null>(null);
  const [shiftId, setShiftId] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [sales, setSales] = useState<Sale[]>([]);
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [voidTarget, setVoidTarget] = useState<Sale | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [busy, setBusy] = useState(false);

  const shift = hist?.shifts.find((s) => s.id === shiftId) ?? null;
  const day = hist?.day ?? '';
  // คำตอบของคำขอเก่าที่มาถึงทีหลังต้องไม่ทับของที่เพิ่งเลือก
  const shiftReq = useRef(0);
  const salesReq = useRef(0);

  const loadShifts = useCallback(async (d?: string, keep?: string) => {
    const req = ++shiftReq.current;
    try {
      const next = await api.historyShifts(d);
      if (req !== shiftReq.current) return;
      setHist(next);
      setShiftId(next.shifts.find((s) => s.id === keep)?.id ?? next.shifts[0]?.id ?? '');
    } catch (err) {
      toast.error(String(err));
    }
  }, []);

  useEffect(() => {
    loadShifts();
  }, [loadShifts]);

  const load = useCallback(async () => {
    const req = ++salesReq.current;
    if (!shift) {
      setSales([]);
      setSummary(null);
      return;
    }
    try {
      const filter = { shift_id: shift.id, from: day, to: day, status: status || undefined, q: q || undefined };
      const [list, sum] = await Promise.all([api.listSales(filter), api.salesSummary(filter)]);
      if (req !== salesReq.current) return;
      setSales(list);
      setSummary(sum);
    } catch (err) {
      toast.error(String(err));
    }
  }, [shift, day, status, q]);

  useEffect(() => {
    load();
  }, [load]);

  // โหลดรายชื่อกะใหม่ทำให้ shift เปลี่ยน บิลจึงโหลดตามเอง
  const refresh = () => loadShifts(isStaff ? undefined : day || undefined, shiftId);

  async function openReceipt(id: string, previewOnly: boolean) {
    try {
      const full = await api.getSale(id);
      if (!full) return toast.error('ไม่พบบิล');
      const html = buildReceipt(full, settings, true);
      if (previewOnly) {
        onPreview({ title: `ใบเสร็จ #${full.receipt_no}`, html });
      } else {
        await api.printHtml(html, `ใบเสร็จ #${full.receipt_no}`);
      }
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function handleDailySummary(previewOnly: boolean) {
    try {
      if (!shift) return;
      const rep = await api.dailyReport({ shift_id: shift.id, from: day, to: day });
      const html = buildDailySummary({ ...rep, shift }, settings);
      if (previewOnly) {
        onPreview({ title: `สรุปยอดกะ ${day}`, html });
      } else {
        await api.printHtml(html, `สรุปยอดกะ ${day}`);
      }
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function handleVoid(e: FormEvent) {
    e.preventDefault();
    if (!voidTarget) return;
    setBusy(true);
    try {
      await api.voidSale(voidTarget.id, voidReason);
      setVoidTarget(null);
      setVoidReason('');
      toast.success(`ยกเลิกบิล #${voidTarget.receipt_no} และคืนสต๊อกแล้ว`);
      onRefresh();
      await refresh();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleExport() {
    try {
      const saved = await api.exportCsv(
        `packpos-sales-${shift?.id ? shift.opened_at.slice(0, 16).replace(' ', '-').replace(':', '') : day}.csv`,
        ['เลขที่บิล', 'วันเวลา', 'รายการ', 'ส่วนลด', 'ยอดสุทธิ', 'ชำระโดย', 'พนักงาน', 'หมายเหตุ', 'สถานะ', 'เหตุผลที่ยกเลิก'],
        sales.map((s) => [
          s.receipt_no,
          s.created_at,
          s.items_text || '',
          s.discount || 0,
          s.total,
          s.payment === 'MIXED'
            ? `ผสม (สด ${money(s.cash_amount || 0)} / โอน ${money(s.transfer_amount || 0)})`
            : s.payment === 'TRANSFER'
              ? 'โอนเงิน'
              : 'เงินสด',
          nameOf(s.staff),
          s.note || '',
          s.status === 'VOID' ? 'ยกเลิก' : 'ชำระแล้ว',
          s.void_reason || '',
        ])
      );
      if (saved) toast.success('ส่งออก CSV แล้ว');
    } catch (err) {
      toast.error(String(err));
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {!isStaff && (
            <>
              <Input
                type="date"
                aria-label="วันที่เปิดกะ"
                value={day}
                onChange={(e) => e.target.value && loadShifts(e.target.value)}
                className="h-9 w-auto rounded-xl bg-white"
              />
              <Select
                aria-label="เลือกกะ"
                value={shiftId}
                disabled={!hist?.shifts.length}
                onChange={(e) => setShiftId(e.target.value)}
                className="h-9 max-w-full rounded-xl bg-white"
              >
                {hist?.shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {shiftLabel(s)}
                  </option>
                ))}
                {!hist?.shifts.length && <option value="">ไม่มีกะในวันที่เลือก</option>}
              </Select>
            </>
          )}
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-9 rounded-xl bg-white"
          >
            <option value="">ทุกสถานะ</option>
            <option value="PAID">ชำระแล้ว</option>
            <option value="VOID">ยกเลิก</option>
          </Select>
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="เลขบิล / พนักงาน / หมายเหตุ"
            className="h-9 flex-1 rounded-xl bg-white sm:w-52 sm:flex-none"
          />
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="h-9 rounded-xl bg-white"
            disabled={!shift}
            onClick={() => handleDailySummary(true)}
          >
            <FileText className="h-3.5 w-3.5" />
            ใบสรุปยอด
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-9 rounded-xl bg-white"
            disabled={!shift}
            onClick={handleExport}
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9 rounded-xl bg-white"
            onClick={refresh}
            title="โหลดใหม่"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <p className="text-xs text-slate-500">
        {shift
          ? shift.id
            ? `${isStaff ? 'กะของคุณ' : `กะของ ${nameOf(shift.staff)}`} ${dayMonth(shift.opened_at)} ${shiftTime(shift)} แสดงเฉพาะบิลของกะนี้`
            : 'บิลเก่าที่ไม่ได้บันทึกว่าเป็นของกะไหน'
          : hist && (isStaff ? 'ยังไม่มีกะที่เปิดอยู่' : 'วันที่เลือกไม่มีบิล ลองเลือกวันอื่น')}
      </p>

      {summary && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          {[
            ['ยอดขายสุทธิ', `${money(summary.total)} ฿`, true],
            ['จำนวนบิล', int(summary.bills), false],
            ['เงินสด', `${money(summary.cash)} ฿`, false],
            ['โอนเงิน', `${money(summary.transfer)} ฿`, false],
            ['บิลยกเลิก', int(summary.voided), false],
          ].map(([l, v, highlight]) => (
            <div
              key={String(l)}
              className={`rounded-2xl border p-3.5 shadow-2xs ${
                highlight
                  ? 'col-span-2 border-emerald-200 bg-emerald-50/70 sm:col-span-1'
                  : 'border-slate-200 bg-white'
              }`}
            >
              <div className="text-xs font-medium text-slate-500">{l}</div>
              <div
                className={`mt-0.5 text-xl font-extrabold tabular-nums ${
                  highlight ? 'text-emerald-800' : 'text-slate-900'
                }`}
              >
                {v}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Mobile Receipt Cards (< md) */}
      <div className="space-y-2 md:hidden">
        {sales.map((s) => (
          <div key={s.id} className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono text-sm font-bold text-slate-900">#{s.receipt_no}</div>
                <div className="text-xs text-slate-400">
                  {s.created_at.slice(0, 16)} ·{' '}
                  {s.payment === 'MIXED'
                    ? `ผสม (สด ${money(s.cash_amount || 0)} / โอน ${money(s.transfer_amount || 0)})`
                    : s.payment === 'TRANSFER'
                      ? 'โอนเงิน'
                      : 'เงินสด'}
                </div>
              </div>
              <Badge variant={s.status === 'VOID' ? 'void' : 'ok'}>
                {s.status === 'VOID' ? 'ยกเลิก' : 'ชำระแล้ว'}
              </Badge>
            </div>
            {s.items_text && (
              <div className="mt-2 line-clamp-2 text-xs text-slate-600">{s.items_text}</div>
            )}
            <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-2.5">
              <div className="text-base font-extrabold tabular-nums text-emerald-700">
                {money(s.total)} ฿
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-lg px-2.5 text-xs"
                  onClick={() => openReceipt(s.id, true)}
                >
                  <Eye className="h-3.5 w-3.5" />
                  ดูใบเสร็จ
                </Button>
                {canVoid && s.status === 'PAID' && !readOnly && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 rounded-lg text-red-600 hover:bg-red-50"
                    onClick={() => {
                      setVoidTarget(s);
                      setVoidReason('');
                    }}
                  >
                    <Ban className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
          </div>
        ))}
        {!sales.length && (
          <div className="rounded-2xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-400">
            ไม่พบบิลในกะนี้
          </div>
        )}
      </div>

      {/* Desktop Table (>= md) */}
      <Card className="hidden overflow-hidden rounded-2xl border-slate-200 md:block">
        <CardContent className="p-0">
          {sales.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>เลขบิล</TableHead>
                  <TableHead>วันเวลา</TableHead>
                  <TableHead>รายการ</TableHead>
                  <TableHead>ชำระ</TableHead>
                  <TableHead className="text-right">ยอดสุทธิ</TableHead>
                  <TableHead>สถานะ</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {sales.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-mono text-xs font-medium">{s.receipt_no}</TableCell>
                    <TableCell>{s.created_at.slice(0, 16)}</TableCell>
                    <TableCell className="max-w-[260px] truncate text-muted-foreground">
                      {s.items_text || '-'}
                    </TableCell>
                    <TableCell>
                      {s.payment === 'MIXED' ? (
                        <span title={`สด ${money(s.cash_amount || 0)} / โอน ${money(s.transfer_amount || 0)}`}>
                          ผสม{' '}
                          <span className="text-xs text-muted-foreground">
                            ({money(s.cash_amount || 0)}+{money(s.transfer_amount || 0)})
                          </span>
                        </span>
                      ) : s.payment === 'TRANSFER' ? (
                        'โอน'
                      ) : (
                        'เงินสด'
                      )}
                    </TableCell>
                    <TableCell className="text-right font-semibold tabular-nums">
                      {money(s.total)}
                    </TableCell>
                    <TableCell>
                      <Badge variant={s.status === 'VOID' ? 'void' : 'ok'}>
                        {s.status === 'VOID' ? 'ยกเลิก' : 'ชำระแล้ว'}
                      </Badge>
                    </TableCell>
                    <TableCell className="space-x-1 text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        title="ดูตัวอย่าง"
                        onClick={() => openReceipt(s.id, true)}
                      >
                        <Eye className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        title="พิมพ์ซ้ำ"
                        onClick={() => openReceipt(s.id, false)}
                      >
                        <Printer className="h-3.5 w-3.5" />
                      </Button>
                      {canVoid && s.status === 'PAID' && !readOnly && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-red-600 hover:bg-red-50 hover:text-red-700"
                          title="ยกเลิกบิล"
                          onClick={() => {
                            setVoidTarget(s);
                            setVoidReason('');
                          }}
                        >
                          <Ban className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-10 text-center text-sm text-muted-foreground">ไม่พบบิลในกะนี้</div>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(voidTarget)} onOpenChange={(o) => !o && setVoidTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>ยกเลิกบิล #{voidTarget?.receipt_no}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleVoid} className="grid gap-3">
            <p className="text-sm text-muted-foreground">
              ระบบจะคืนสต๊อกสินค้าทุกรายการในบิลนี้กลับเข้าคลังโดยอัตโนมัติ
            </p>
            <Input
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="เหตุผลที่ยกเลิก (ไม่บังคับ)"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setVoidTarget(null)}>
                ปิด
              </Button>
              <Button type="submit" variant="destructive" disabled={busy}>
                ยืนยันยกเลิกบิล
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
