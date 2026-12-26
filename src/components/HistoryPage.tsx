import { useCallback, useEffect, useState, type FormEvent } from 'react';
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
import { int, money, todayStr } from '@/lib/format';
import { buildDailySummary, buildReceipt } from '@/lib/slip';
import { nameOf } from '@/lib/names';
import type { Sale, SalesSummary, SettingsMap } from '@/types';

interface HistoryPageProps {
  settings: SettingsMap;
  isStaff: boolean;
  canVoid: boolean;
  readOnly: boolean;
  onRefresh: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

function daysAgoStr(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toLocaleString('sv-SE').slice(0, 10);
}

export function HistoryPage({
  settings,
  isStaff,
  canVoid,
  readOnly,
  onRefresh,
  onPreview,
}: HistoryPageProps) {
  const today = todayStr();
  const minDate = isStaff ? daysAgoStr(2) : undefined;
  // ว่างไว้จนรู้วันของรอบที่กำลังทำอยู่ ไม่งั้นหลังเที่ยงคืนจะเปิดมาเจอหน้าว่าง
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [sales, setSales] = useState<Sale[]>([]);
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [voidTarget, setVoidTarget] = useState<Sale | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .businessDay()
      .catch(() => todayStr())
      .then((day) => {
        setFrom(day);
        setTo(day);
        setReady(true);
      });
  }, []);

  const load = useCallback(async () => {
    if (!ready) return;
    try {
      const filter = { from, to, status: status || undefined, q: q || undefined };
      const [list, sum] = await Promise.all([api.listSales(filter), api.salesSummary(filter)]);
      setSales(list);
      setSummary(sum);
    } catch (err) {
      toast.error(String(err));
    }
  }, [ready, from, to, status, q]);

  useEffect(() => {
    load();
  }, [load]);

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
      const rep = await api.dailyReport(from, to);
      const html = buildDailySummary({ ...rep, from, to }, settings);
      if (previewOnly) {
        onPreview({ title: `สรุปยอด ${from}`, html });
      } else {
        await api.printHtml(html, `สรุปยอด ${from}`);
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
      await load();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleExport() {
    try {
      const saved = await api.exportCsv(
        `packpos-sales-${from || today}.csv`,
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
          <Input
            type="date"
            value={from}
            min={minDate}
            onChange={(e) => {
              const v = e.target.value;
              if (minDate && v && v < minDate) {
                toast.info('พนักงานดูประวัติบิลย้อนหลังได้สูงสุด 3 วัน');
                setFrom(minDate);
              } else {
                setFrom(v);
              }
            }}
            className="h-9 w-auto rounded-xl bg-white"
          />
          <span className="text-slate-400">–</span>
          <Input
            type="date"
            value={to}
            min={minDate}
            onChange={(e) => {
              const v = e.target.value;
              if (minDate && v && v < minDate) {
                toast.info('พนักงานดูประวัติบิลย้อนหลังได้สูงสุด 3 วัน');
                setTo(minDate);
              } else {
                setTo(v);
              }
            }}
            className="h-9 w-auto rounded-xl bg-white"
          />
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
            onClick={() => handleDailySummary(true)}
          >
            <FileText className="h-3.5 w-3.5" />
            ใบสรุปยอด
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="h-9 rounded-xl bg-white"
            onClick={handleExport}
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </Button>
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9 rounded-xl bg-white"
            onClick={load}
            title="โหลดใหม่"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {isStaff && (
        <div className="text-xs text-slate-500">
          สิทธิ์พนักงาน: ดูประวัติบิลย้อนหลังได้สูงสุด 3 วัน (ตั้งแต่ {minDate})
        </div>
      )}

      <p className="text-xs text-slate-500">
        นับยอดตามวันที่เริ่มรอบทำงาน บิลหลังเที่ยงคืนของรอบเดิมอยู่ในวันก่อนหน้า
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
            ไม่พบบิลในช่วงนี้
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
            <div className="py-10 text-center text-sm text-muted-foreground">ไม่พบบิลในช่วงนี้</div>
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
