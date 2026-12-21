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
import type { Sale, SalesSummary, SettingsMap } from '@/types';

interface HistoryPageProps {
  settings: SettingsMap;
  readOnly: boolean;
  onRefresh: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

export function HistoryPage({ settings, readOnly, onRefresh, onPreview }: HistoryPageProps) {
  const today = todayStr();
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [sales, setSales] = useState<Sale[]>([]);
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [voidTarget, setVoidTarget] = useState<Sale | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const filter = { from, to, status: status || undefined, q: q || undefined };
      const [list, sum] = await Promise.all([api.listSales(filter), api.salesSummary(filter)]);
      setSales(list);
      setSummary(sum);
    } catch (err) {
      toast.error(String(err));
    }
  }, [from, to, status, q]);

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
          s.payment === 'TRANSFER' ? 'โอนเงิน' : 'เงินสด',
          s.staff,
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
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-auto" />
        <span className="text-muted-foreground">–</span>
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-auto" />
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">ทุกสถานะ</option>
          <option value="PAID">ชำระแล้ว</option>
          <option value="VOID">ยกเลิก</option>
        </Select>
        <Input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="เลขบิล / พนักงาน / หมายเหตุ"
          className="w-52"
        />
        <div className="flex-1" />
        <Button variant="outline" size="sm" onClick={() => handleDailySummary(true)}>
          <FileText className="h-3.5 w-3.5" />
          ใบสรุปยอด
        </Button>
        <Button variant="outline" size="sm" onClick={handleExport}>
          <Download className="h-3.5 w-3.5" />
          CSV
        </Button>
        <Button variant="outline" size="icon" onClick={load} title="โหลดใหม่">
          <RefreshCw className="h-4 w-4" />
        </Button>
      </div>

      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            ['ยอดขายสุทธิ', `${money(summary.total)} ฿`],
            ['จำนวนบิล', int(summary.bills)],
            ['เงินสด', `${money(summary.cash)} ฿`],
            ['โอนเงิน', `${money(summary.transfer)} ฿`],
            ['บิลยกเลิก', int(summary.voided)],
          ].map(([l, v]) => (
            <Card key={l} className="p-3.5">
              <div className="text-xs text-muted-foreground">{l}</div>
              <div className="mt-0.5 text-xl font-bold tabular-nums">{v}</div>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardContent className="pt-4">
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
                    <TableCell>{s.payment === 'TRANSFER' ? 'โอน' : 'เงินสด'}</TableCell>
                    <TableCell className="text-right font-semibold">{money(s.total)}</TableCell>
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
                      {s.status === 'PAID' && !readOnly && (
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
            <div className="py-8 text-center text-sm text-muted-foreground">ไม่พบบิลในช่วงนี้</div>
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
