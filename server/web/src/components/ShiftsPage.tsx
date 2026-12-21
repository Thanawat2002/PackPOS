import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, ReceiptText, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { addDays, bkkDay, int, money } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ApiFn, Sale, Shift, Shop } from '@/types';

interface ShiftsPageProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
  ensureShops: () => Promise<Shop[]>;
}

export function ShiftsPage({ api, shops, forcedShopId, ensureShops }: ShiftsPageProps) {
  const today = bkkDay();
  const [shop, setShop] = useState('');
  const effectiveShop = forcedShopId || shop;
  const [from, setFrom] = useState(() => addDays(today, -6));
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState('');
  const [staffFilter, setStaffFilter] = useState('');
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [loading, setLoading] = useState(false);

  // Detail modal
  const [selectedShift, setSelectedShift] = useState<Shift | null>(null);
  const [shiftSales, setShiftSales] = useState<Sale[]>([]);
  const [salesLoading, setSalesLoading] = useState(false);

  const shopName = useCallback(
    (sh: Shift) =>
      sh.shop_name
        ? `${sh.shop_name} (${sh.shop_code || ''})`
        : shops.find((s) => s.id === sh.shop_id)?.name || '(ไม่ทราบสาขา)',
    [shops]
  );

  const load = useCallback(async () => {
    if (!from || !to || from > to) {
      toast.error('ช่วงวันที่ไม่ถูกต้อง');
      return;
    }
    setLoading(true);
    try {
      await ensureShops();
      const params = new URLSearchParams({
        from,
        to,
        shop: effectiveShop,
        status,
        staff: staffFilter.trim(),
      });
      const d = await api<{ ok: true; shifts: Shift[] }>('/shifts?' + params);
      setShifts(d.shifts || []);
    } catch {
      // handled by api()
    } finally {
      setLoading(false);
    }
  }, [api, ensureShops, from, to, effectiveShop, status, staffFilter]);

  useEffect(() => {
    load();
  }, [load]);

  async function openShiftDetail(sh: Shift) {
    setSelectedShift(sh);
    setShiftSales([]);
    setSalesLoading(true);
    try {
      const d = await api<{ ok: true; sales: Sale[] }>(
        `/shifts/${encodeURIComponent(sh.id)}/sales`
      );
      setShiftSales(d.sales || []);
    } catch {
      // handled by api()
    } finally {
      setSalesLoading(false);
    }
  }

  const stats = useMemo(() => {
    let openCount = 0;
    let closedCount = 0;
    let totalSales = 0;
    let cashSales = 0;
    let transferSales = 0;
    let billCount = 0;
    let voidCount = 0;
    let diffSum = 0;
    for (const sh of shifts) {
      if (sh.status === 'OPEN') openCount += 1;
      else closedCount += 1;
      totalSales += Number(sh.total_sales) || 0;
      cashSales += Number(sh.cash_sales) || 0;
      transferSales += Number(sh.transfer_sales) || 0;
      billCount += Number(sh.bill_count) || 0;
      voidCount += Number(sh.void_count) || 0;
      if (sh.status === 'CLOSED' && sh.cash_diff != null) {
        diffSum += Number(sh.cash_diff) || 0;
      }
    }
    return {
      openCount,
      closedCount,
      totalSales,
      cashSales,
      transferSales,
      billCount,
      voidCount,
      diffSum: Math.round(diffSum * 100) / 100,
    };
  }, [shifts]);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold">
            <ArrowLeftRight className="h-5 w-5 text-emerald-700" />
            สรุปกะพนักงาน
          </h1>
          <p className="text-xs text-muted-foreground">
            ติดตามยอดขายรายกะ เงินทอนตั้งต้น เงินนับจริง และตรวจสอบเงินสดเกิน/ขาดของพนักงานแต่ละกะ
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!forcedShopId && (
            <Select
              value={shop}
              onChange={(e) => setShop(e.target.value)}
              className="w-40"
              aria-label="เลือกสาขา"
            >
              <option value="">ทุกสาขา</option>
              {shops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </Select>
          )}
          <Input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="w-36"
          />
          <Input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="w-36"
          />
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-32"
            aria-label="สถานะกะ"
          >
            <option value="">ทุกสถานะ</option>
            <option value="OPEN">กำลังเปิดกะ</option>
            <option value="CLOSED">ปิดกะแล้ว</option>
          </Select>
          <Input
            value={staffFilter}
            onChange={(e) => setStaffFilter(e.target.value)}
            placeholder="ค้นหาชื่อพนักงาน"
            className="w-40"
          />
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            รีเฟรช
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">จำนวนกะทั้งหมด</div>
            <div className="mt-1 text-2xl font-bold">{int(shifts.length)} กะ</div>
            <div className="mt-1 text-xs text-muted-foreground">
              กำลังเปิด {int(stats.openCount)} · ปิดแล้ว {int(stats.closedCount)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">ยอดขายรวมทุกกะ</div>
            <div className="mt-1 text-2xl font-bold text-emerald-700">
              {money(stats.totalSales)} ฿
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              สด {money(stats.cashSales)} · โอน {money(stats.transferSales)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">จำนวนบิลในกะ</div>
            <div className="mt-1 text-2xl font-bold">{int(stats.billCount)} บิล</div>
            <div className="mt-1 text-xs text-muted-foreground">
              บิลยกเลิก {int(stats.voidCount)} บิล
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">ส่วนต่างเงินสดสะสม (กะที่ปิดแล้ว)</div>
            <div
              className={cn(
                'mt-1 text-2xl font-bold',
                stats.diffSum < 0
                  ? 'text-red-700'
                  : stats.diffSum > 0
                    ? 'text-sky-700'
                    : 'text-emerald-700'
              )}
            >
              {stats.diffSum > 0 ? '+' : ''}
              {money(stats.diffSum)} ฿
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              {stats.diffSum === 0
                ? 'เงินสดตรงยอดทั้งหมด'
                : stats.diffSum > 0
                  ? 'เงินสดเกินจากยอดระบบ'
                  : 'เงินสดขาดจากยอดระบบ'}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading && !shifts.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">กำลังโหลดข้อมูลกะ...</div>
          ) : shifts.length ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>พนักงาน / สาขา</TableHead>
                    <TableHead>เวลาเข้า-ออกกะ</TableHead>
                    <TableHead className="text-right">ยอดขายรวม</TableHead>
                    <TableHead className="text-right">เงินตั้งต้น</TableHead>
                    <TableHead className="text-right">เงินควรมี</TableHead>
                    <TableHead className="text-right">เงินนับจริง</TableHead>
                    <TableHead className="text-right">ส่วนต่าง</TableHead>
                    <TableHead>สถานะ</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shifts.map((sh) => {
                    const diff = sh.cash_diff ?? 0;
                    return (
                      <TableRow key={sh.id}>
                        <TableCell>
                          <div className="font-bold">{sh.staff || '-'}</div>
                          <div className="text-xs text-muted-foreground">
                            {shopName(sh)} · เครื่อง #{sh.device_no}
                          </div>
                          {sh.note && (
                            <div className="mt-0.5 max-w-[220px] truncate text-[11px] text-slate-500">
                              หมายเหตุ: {sh.note}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs">
                          <div>เปิด: {sh.opened_at}</div>
                          <div className="text-muted-foreground">
                            ปิด: {sh.closed_at || 'ยังไม่ปิดกะ'}
                          </div>
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          <div className="font-bold">{money(sh.total_sales)}</div>
                          <div className="text-[11px] text-muted-foreground">
                            สด {money(sh.cash_sales)} · โอน {money(sh.transfer_sales)}
                          </div>
                          <div className="text-[11px] text-muted-foreground">
                            {int(sh.bill_count)} บิล
                            {sh.void_count > 0 ? ` · ยกเลิก ${sh.void_count}` : ''}
                          </div>
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          {money(sh.opening_cash)}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap font-medium">
                          {money(sh.expected_cash)}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap font-medium">
                          {sh.actual_cash != null ? (
                            money(sh.actual_cash)
                          ) : (
                            <span className="text-muted-foreground">-</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap">
                          {sh.status === 'CLOSED' && sh.cash_diff != null ? (
                            <Badge variant={diff < 0 ? 'void' : diff === 0 ? 'ok' : 'warn'}>
                              {diff === 0
                                ? 'ตรงยอด'
                                : `${diff > 0 ? '+' : ''}${money(diff)}`}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">-</span>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant={sh.status === 'OPEN' ? 'ok' : 'off'}>
                            {sh.status === 'OPEN' ? 'กำลังเปิดกะ' : 'ปิดกะแล้ว'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openShiftDetail(sh)}
                          >
                            <ReceiptText className="h-3.5 w-3.5" />
                            ดูบิล
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="py-12 text-center text-sm text-muted-foreground">
              ยังไม่มีข้อมูลการเปิด-ปิดกะในช่วงเวลานี้
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(selectedShift)} onOpenChange={(open) => !open && setSelectedShift(null)}>
        <DialogContent className="max-w-3xl">
          {selectedShift && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <span>รายละเอียดกะ · {selectedShift.staff}</span>
                  <Badge variant={selectedShift.status === 'OPEN' ? 'ok' : 'off'}>
                    {selectedShift.status === 'OPEN' ? 'กำลังเปิดกะ' : 'ปิดกะแล้ว'}
                  </Badge>
                </DialogTitle>
                <DialogDescription>
                  {shopName(selectedShift)} · เครื่อง #{selectedShift.device_no} · เปิด{' '}
                  {selectedShift.opened_at}
                  {selectedShift.closed_at ? ` · ปิด ${selectedShift.closed_at}` : ''}
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                <div className="rounded-lg border border-border p-2.5">
                  <div className="text-muted-foreground">ยอดขายรวม</div>
                  <div className="text-base font-bold">{money(selectedShift.total_sales)} ฿</div>
                  <div className="text-muted-foreground">
                    สด {money(selectedShift.cash_sales)} · โอน {money(selectedShift.transfer_sales)}
                  </div>
                </div>
                <div className="rounded-lg border border-border p-2.5">
                  <div className="text-muted-foreground">เงินทอนตั้งต้น</div>
                  <div className="text-base font-bold">{money(selectedShift.opening_cash)} ฿</div>
                </div>
                <div className="rounded-lg border border-border p-2.5">
                  <div className="text-muted-foreground">เงินสดที่ควรมี</div>
                  <div className="text-base font-bold">{money(selectedShift.expected_cash)} ฿</div>
                </div>
                <div className="rounded-lg border border-border p-2.5">
                  <div className="text-muted-foreground">เงินนับจริง / ส่วนต่าง</div>
                  <div className="text-base font-bold">
                    {selectedShift.actual_cash != null
                      ? `${money(selectedShift.actual_cash)} ฿`
                      : 'ยังไม่ปิดกะ'}
                  </div>
                  {selectedShift.cash_diff != null && (
                    <div
                      className={cn(
                        'font-medium',
                        selectedShift.cash_diff < 0
                          ? 'text-red-700'
                          : selectedShift.cash_diff > 0
                            ? 'text-sky-700'
                            : 'text-emerald-700'
                      )}
                    >
                      ส่วนต่าง: {selectedShift.cash_diff > 0 ? '+' : ''}
                      {money(selectedShift.cash_diff)} ฿
                    </div>
                  )}
                </div>
              </div>

              {selectedShift.note && (
                <div className="rounded-lg bg-secondary/60 px-3 py-2 text-xs">
                  <b>หมายเหตุกะ:</b> {selectedShift.note}
                </div>
              )}

              <div className="max-h-[45vh] overflow-auto rounded-lg border border-border">
                {salesLoading ? (
                  <div className="py-8 text-center text-sm text-muted-foreground">
                    กำลังโหลดรายการบิลในกะ...
                  </div>
                ) : shiftSales.length ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>เลขที่บิล</TableHead>
                        <TableHead>เวลา</TableHead>
                        <TableHead>ชำระด้วย</TableHead>
                        <TableHead className="text-right">ยอดสุทธิ</TableHead>
                        <TableHead>สถานะ</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {shiftSales.map((s) => (
                        <TableRow key={s.id}>
                          <TableCell className="font-mono text-xs font-medium">
                            {s.receipt_no}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {s.created_at}
                          </TableCell>
                          <TableCell className="text-xs">
                            {s.payment === 'TRANSFER' ? 'โอนเงิน' : 'เงินสด'}
                          </TableCell>
                          <TableCell className="text-right font-medium">
                            {money(s.total)}
                          </TableCell>
                          <TableCell>
                            <Badge variant={s.status === 'VOID' ? 'void' : 'ok'}>
                              {s.status === 'VOID' ? 'ยกเลิก' : 'ปกติ'}
                            </Badge>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="py-8 text-center text-sm text-muted-foreground">
                    ยังไม่มีรายการขายในกะนี้
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <Button variant="outline" onClick={() => setSelectedShift(null)}>
                  ปิด
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
