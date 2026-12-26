import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { Boxes, ChevronDown, ChevronRight, Clock, ReceiptText, RefreshCw } from 'lucide-react';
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
import { addDays, bkkDay, bkkNow, int, money, ROUND_DAY_HINT, thDay } from '@/lib/format';
import { groupRounds, isLongShift, isSwapped, spansOverDay, type Round } from '@/lib/rounds';
import { nameOf } from '@/lib/names';
import { cn } from '@/lib/utils';
import type { ApiFn, Sale, SaleItem, Shift, ShiftMovement, Shop } from '@/types';

interface ShiftsPageProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
  ensureShops: () => Promise<Shop[]>;
}

const MOVE_LABEL: Record<string, string> = {
  IN: 'รับเข้า',
  OUT: 'เบิกออก',
  ADJUST: 'ปรับสต๊อก',
};

function fmtDt(s?: string | null): string {
  if (!s) return '';
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/);
  if (!m) return s;
  return m[4] ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}` : `${m[3]}-${m[2]}-${m[1]}`;
}

function CountedLine({ label, counted, diff, missing, of }: {
  label: string;
  counted: number;
  diff: number | null;
  missing: number;
  of: number;
}) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      <span className="text-muted-foreground">{label}</span>
      {missing < of && (diff != null || missing > 0) && <span className="font-medium">{money(counted)}</span>}
      {diff == null && !missing ? (
        <span className="text-muted-foreground">-</span>
      ) : diff == null ? (
        <span className="text-amber-700">
          {of === 1 ? 'ไม่ได้กรอก' : `กรอกไม่ครบ ${int(missing)} กะ`}
        </span>
      ) : (
        <Badge variant={diff < 0 ? 'void' : diff === 0 ? 'ok' : 'warn'}>
          {diff === 0 ? 'ตรงยอด' : `${diff > 0 ? '+' : ''}${money(diff)}`}
        </Badge>
      )}
    </div>
  );
}

function CountedLines({ round: r }: { round: Round }) {
  if (r.shifts.every((s) => s.status === 'OPEN')) {
    return <div className="text-xs text-muted-foreground">ยังไม่สรุปยอด</div>;
  }
  const of = r.shifts.length;
  return (
    <div className="space-y-0.5 text-xs">
      <CountedLine label="สด" counted={r.countedCash} diff={r.cashDiff} missing={r.missingCash} of={of} />
      <CountedLine label="โอน" counted={r.countedTransfer} diff={r.transferDiff} missing={r.missingTransfer} of={of} />
      {isSwapped(r.cashDiff, r.transferDiff) && (
        <div className="text-[11px] text-sky-700">ยอดรวมตรง อาจเลือกวิธีจ่ายสลับกัน</div>
      )}
    </div>
  );
}

function RoundDay({ round: r }: { round: Round }) {
  if (!spansOverDay(r, bkkNow())) return <div className="font-semibold">ยอดของวันที่ {thDay(r.day)}</div>;
  return (
    <>
      <div className="font-semibold">เริ่มวันที่ {thDay(r.day)}</div>
      <div className="max-w-[180px] whitespace-normal text-[11px] text-amber-700">
        เปิดเกิน 24 ชม. บิลหลังจากนั้นนับเป็นยอดของวันที่ขาย
      </div>
    </>
  );
}

function CountedCell({ round }: { round: Round }) {
  return (
    <TableCell className="text-right whitespace-nowrap">
      <CountedLines round={round} />
    </TableCell>
  );
}

function SalesCell({ total, cash, transfer, bills, voids }: {
  total: number;
  cash: number;
  transfer: number;
  bills: number;
  voids: number;
}) {
  return (
    <TableCell className="text-right whitespace-nowrap">
      <div className="font-bold">{money(total)}</div>
      <div className="text-[11px] text-muted-foreground">
        สด {money(cash)} · โอน {money(transfer)}
      </div>
      <div className="text-[11px] text-muted-foreground">
        {int(bills)} บิล{voids > 0 ? ` · ยกเลิก ${int(voids)}` : ''}
      </div>
    </TableCell>
  );
}

export function ShiftsPage({ api, shops, forcedShopId, ensureShops }: ShiftsPageProps) {
  const today = bkkDay();
  const [shop, setShop] = useState('');
  const effectiveShop = forcedShopId || shop;
  const [from, setFrom] = useState(() => addDays(today, -6));
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState('');
  const [role, setRole] = useState('staff');
  const [staffFilter, setStaffFilter] = useState('');
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [loading, setLoading] = useState(false);

  // Detail modal
  const [selectedShift, setSelectedShift] = useState<Shift | null>(null);
  const [detailTab, setDetailTab] = useState<'sales' | 'movements'>('sales');
  const [shiftSales, setShiftSales] = useState<Sale[]>([]);
  const [shiftMoves, setShiftMoves] = useState<ShiftMovement[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [expandedSales, setExpandedSales] = useState<Record<string, SaleItem[]>>({});
  const [loadingSaleId, setLoadingSaleId] = useState<string | null>(null);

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
        role,
        staff: staffFilter.trim(),
      });
      const d = await api<{ ok: true; shifts: Shift[] }>('/shifts?' + params);
      setShifts(d.shifts || []);
    } catch {
      // handled by api()
    } finally {
      setLoading(false);
    }
  }, [api, ensureShops, from, to, effectiveShop, status, role, staffFilter]);

  useEffect(() => {
    load();
  }, [load]);

  async function openShiftDetail(sh: Shift) {
    setSelectedShift(sh);
    setDetailTab('sales');
    setShiftSales([]);
    setShiftMoves([]);
    setExpandedSales({});
    setLoadingSaleId(null);
    setDetailLoading(true);
    try {
      const d = await api<{ ok: true; sales: Sale[]; movements?: ShiftMovement[] }>(
        `/shifts/${encodeURIComponent(sh.id)}/sales`
      );
      setShiftSales(d.sales || []);
      setShiftMoves(d.movements || []);
    } catch {
      // handled by api()
    } finally {
      setDetailLoading(false);
    }
  }

  async function toggleSaleItems(sale: Sale) {
    if (expandedSales[sale.id]) {
      setExpandedSales((prev) => {
        const next = { ...prev };
        delete next[sale.id];
        return next;
      });
      return;
    }
    setLoadingSaleId(sale.id);
    try {
      const { items } = await api<{ ok: true; items: SaleItem[] }>(
        `/sales/${encodeURIComponent(sale.id)}/items`
      );
      setExpandedSales((prev) => ({ ...prev, [sale.id]: items || [] }));
    } catch {
      // handled by api()
    } finally {
      setLoadingSaleId(null);
    }
  }

  const rounds = useMemo(() => groupRounds(shifts), [shifts]);

  const stats = useMemo(() => {
    let openCount = 0;
    let closedCount = 0;
    let totalSales = 0;
    let cashSales = 0;
    let transferSales = 0;
    let billCount = 0;
    let voidCount = 0;
    let inCount = 0;
    let outCount = 0;
    for (const sh of shifts) {
      if (sh.status === 'OPEN') openCount += 1;
      else closedCount += 1;
      totalSales += Number(sh.total_sales) || 0;
      cashSales += Number(sh.cash_sales) || 0;
      transferSales += Number(sh.transfer_sales) || 0;
      billCount += Number(sh.bill_count) || 0;
      voidCount += Number(sh.void_count) || 0;
      inCount += Number(sh.stock_in_count) || 0;
      outCount += Number(sh.stock_out_count) || 0;
    }
    return {
      openCount,
      closedCount,
      totalSales,
      cashSales,
      transferSales,
      billCount,
      voidCount,
      inCount,
      outCount,
    };
  }, [shifts]);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold">
            <Clock className="h-5 w-5 text-emerald-700" />
            ประวัติเข้า-ออกงาน & สรุปยอด
          </h1>
          <p className="text-xs text-muted-foreground">
            ติดตามเวลาล็อกอินเข้า-ออกงานของพนักงาน พร้อมสรุปยอดขายและรายการรับ-เบิกสต๊อกในแต่ละรอบการทำงาน
          </p>
          <p className="text-xs text-muted-foreground">{ROUND_DAY_HINT}</p>
          {role === 'staff' && (
            <p className="text-xs text-muted-foreground">
              ไม่รวมกะของเจ้าของร้าน ยอดหน้านี้จึงอาจน้อยกว่าหน้าภาพรวม
            </p>
          )}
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
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="w-36"
            aria-label="แสดงกะของใคร"
          >
            <option value="staff">เฉพาะพนักงาน</option>
            <option value="">ทุกคน</option>
          </Select>
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="w-32"
            aria-label="สถานะ"
          >
            <option value="">ทุกสถานะ</option>
            <option value="OPEN">กำลังทำงาน</option>
            <option value="CLOSED">ออกงานแล้ว</option>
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
            <div className="text-xs text-muted-foreground">จำนวนรอบการทำงาน</div>
            <div className="mt-1 text-2xl font-bold">{int(rounds.length)} รอบ</div>
            <div className="mt-1 text-xs text-muted-foreground">
              {int(shifts.length)} กะ · กำลังทำงาน {int(stats.openCount)} · ออกงานแล้ว {int(stats.closedCount)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">ยอดขายรวม</div>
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
            <div className="text-xs text-muted-foreground">จำนวนบิลขาย</div>
            <div className="mt-1 text-2xl font-bold">{int(stats.billCount)} บิล</div>
            <div className="mt-1 text-xs text-muted-foreground">
              บิลยกเลิก {int(stats.voidCount)} บิล
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-muted-foreground">รายการรับ-เบิกสต๊อก</div>
            <div className="mt-1 text-2xl font-bold">
              {int(stats.inCount + stats.outCount)} ครั้ง
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              รับเข้า {int(stats.inCount)} · เบิกออก {int(stats.outCount)}
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="p-0">
          {loading && !shifts.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              กำลังโหลดประวัติเข้า-ออกงาน...
            </div>
          ) : shifts.length ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>พนักงาน / สาขา</TableHead>
                    <TableHead>เวลาเข้า-ออกงาน</TableHead>
                    <TableHead className="text-right">ยอดขายรวม</TableHead>
                    <TableHead className="text-right">รับ-เบิกสต๊อก</TableHead>
                    <TableHead className="text-right">เงินนับจริง / ส่วนต่าง</TableHead>
                    <TableHead>สถานะ</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rounds.map((r) => (
                    <Fragment key={r.id}>
                      {r.shifts.length > 1 && (
                        <TableRow className="bg-emerald-50/60">
                          <TableCell>
                            <div className="font-bold">{nameOf(r.staff) || '-'}</div>
                            <div className="text-xs text-muted-foreground">
                              รวมทั้งรอบ {int(r.shifts.length)} กะ
                            </div>
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs">
                            <RoundDay round={r} />
                            <div className="text-muted-foreground">
                              เข้า: {fmtDt(r.started_at)}
                            </div>
                            <div className="text-muted-foreground">
                              ออก: {r.ended_at ? fmtDt(r.ended_at) : 'กำลังทำงาน'}
                            </div>
                          </TableCell>
                          <SalesCell total={r.total} cash={r.cash} transfer={r.transfer} bills={r.bills} voids={r.voids} />
                          <TableCell />
                          <CountedCell round={r} />
                          <TableCell />
                          <TableCell />
                        </TableRow>
                      )}
                      {r.shifts.map((sh) => (
                        <TableRow key={sh.id}>
                          <TableCell className={cn(r.shifts.length > 1 && 'pl-8')}>
                            <div className="font-bold">{nameOf(sh.staff) || '-'}</div>
                            <div className="text-xs text-muted-foreground">
                              {shopName(sh)} · เครื่อง #{sh.device_no}
                            </div>
                            {sh.note && (
                              <div className="mt-0.5 max-w-[220px] truncate text-[11px] text-slate-500" title={sh.note}>
                                หมายเหตุ: {sh.note}
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs">
                            {r.shifts.length === 1 && (
                              <RoundDay round={r} />
                            )}
                            <div>เข้า: {fmtDt(sh.opened_at)}</div>
                            <div className="text-muted-foreground">
                              ออก: {sh.closed_at ? fmtDt(sh.closed_at) : 'กำลังทำงาน'}
                            </div>
                          </TableCell>
                          <SalesCell
                            total={sh.total_sales}
                            cash={sh.cash_sales}
                            transfer={sh.transfer_sales}
                            bills={sh.bill_count}
                            voids={sh.void_count}
                          />
                          <TableCell className="text-right whitespace-nowrap text-xs">
                            <div className="text-emerald-700">
                              รับเข้า {int(sh.stock_in_count || 0)} (+{int(sh.stock_in_qty || 0)})
                            </div>
                            <div className="text-amber-700">
                              เบิกออก {int(sh.stock_out_count || 0)} (-{int(sh.stock_out_qty || 0)})
                            </div>
                          </TableCell>
                          <CountedCell round={groupRounds([sh])[0]} />
                          <TableCell>
                            <Badge variant={sh.status === 'OPEN' ? 'ok' : 'off'}>
                              {sh.status === 'OPEN' ? 'กำลังทำงาน' : 'ออกงานแล้ว'}
                            </Badge>
                            {sh.status === 'OPEN' && isLongShift(sh.opened_at, bkkNow()) && (
                              <div className="mt-1 max-w-[110px] whitespace-normal text-[11px] font-medium text-amber-700">
                                เปิดนานเกิน 16 ชม. อาจลืมสรุปยอด
                              </div>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button variant="outline" size="sm" onClick={() => openShiftDetail(sh)}>
                              <ReceiptText className="h-3.5 w-3.5" />
                              รายละเอียด
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </Fragment>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="py-12 text-center text-sm text-muted-foreground">
              ยังไม่มีประวัติการเข้า-ออกงานในช่วงเวลานี้
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(selectedShift)} onOpenChange={(open) => !open && setSelectedShift(null)}>
        <DialogContent className="w-[min(780px,95vw)] max-h-[90vh] overflow-y-auto p-6">
          {selectedShift && (
            <div className="space-y-4">
              <DialogHeader className="mb-0">
                <DialogTitle className="flex flex-wrap items-center gap-2 text-xl">
                  <span>สรุปการทำงาน · {nameOf(selectedShift.staff)}</span>
                  <Badge variant={selectedShift.status === 'OPEN' ? 'ok' : 'off'}>
                    {selectedShift.status === 'OPEN' ? 'กำลังทำงาน' : 'ออกงานแล้ว'}
                  </Badge>
                </DialogTitle>
                <DialogDescription className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs">
                  <span className="font-medium text-slate-700">
                    {shopName(selectedShift)} · เครื่อง #{selectedShift.device_no}
                  </span>
                  <span>เข้างาน: {fmtDt(selectedShift.opened_at)}</span>
                  {selectedShift.closed_at && <span>ออกงาน: {fmtDt(selectedShift.closed_at)}</span>}
                </DialogDescription>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
                  <div className="text-xs font-medium text-emerald-800">ยอดขายรวม</div>
                  <div className="mt-1 whitespace-nowrap text-lg font-extrabold tabular-nums text-emerald-950">
                    {money(selectedShift.total_sales)} ฿
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600">
                    สด {money(selectedShift.cash_sales)} · โอน {money(selectedShift.transfer_sales)}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card p-3.5">
                  <div className="text-xs font-medium text-muted-foreground">จำนวนบิล</div>
                  <div className="mt-1 whitespace-nowrap text-lg font-extrabold tabular-nums">
                    {int(selectedShift.bill_count)} บิล
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    ยกเลิก {int(selectedShift.void_count)} บิล
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card p-3.5">
                  <div className="text-xs font-medium text-muted-foreground">รับ-เบิกสต๊อก</div>
                  <div className="mt-1 whitespace-nowrap text-sm font-bold text-emerald-700">
                    รับเข้า +{int(selectedShift.stock_in_qty || 0)}
                  </div>
                  <div className="mt-0.5 whitespace-nowrap text-xs font-medium text-amber-700">
                    เบิกออก -{int(selectedShift.stock_out_qty || 0)}
                  </div>
                </div>
                <div className="rounded-xl border border-border bg-card p-3.5">
                  <div className="text-xs font-medium text-muted-foreground">เงินนับจริง / ส่วนต่าง</div>
                  <CountedLines round={groupRounds([selectedShift])[0]} />
                </div>
              </div>

              {selectedShift.note && (
                <div className="rounded-xl bg-secondary/60 px-3.5 py-2.5 text-xs">
                  <b>หมายเหตุ:</b> {selectedShift.note}
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={detailTab === 'sales' ? 'default' : 'outline'}
                  onClick={() => setDetailTab('sales')}
                >
                  <ReceiptText className="h-3.5 w-3.5" />
                  รายการบิลขาย ({shiftSales.length})
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={detailTab === 'movements' ? 'default' : 'outline'}
                  onClick={() => setDetailTab('movements')}
                >
                  <Boxes className="h-3.5 w-3.5" />
                  รายการรับ-เบิกสต๊อก ({shiftMoves.length})
                </Button>
              </div>

              <div className="max-h-[42vh] overflow-auto rounded-xl border border-border">
                {detailLoading ? (
                  <div className="py-10 text-center text-sm text-muted-foreground">
                    กำลังโหลดรายละเอียด...
                  </div>
                ) : detailTab === 'sales' ? (
                  shiftSales.length ? (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>เลขที่บิล</TableHead>
                          <TableHead>เวลา</TableHead>
                          <TableHead>ชำระด้วย</TableHead>
                          <TableHead className="text-right">ยอดสุทธิ</TableHead>
                          <TableHead className="text-right">สถานะ</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {shiftSales.map((s) => {
                          const items = expandedSales[s.id];
                          const isOpen = Boolean(items);
                          const isLoading = loadingSaleId === s.id;
                          return (
                            <Fragment key={s.id}>
                              <TableRow
                                className="cursor-pointer hover:bg-secondary/50"
                                onClick={() => toggleSaleItems(s)}
                              >
                                <TableCell className="whitespace-nowrap font-mono text-xs font-semibold text-emerald-800">
                                  <span className="inline-flex items-center gap-1.5">
                                    {isOpen ? (
                                      <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                                    ) : (
                                      <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                                    )}
                                    <span className="underline decoration-emerald-300 underline-offset-2">
                                      {s.receipt_no}
                                    </span>
                                  </span>
                                </TableCell>
                                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                                  {fmtDt(s.created_at)}
                                </TableCell>
                                <TableCell className="whitespace-nowrap text-xs">
                                  {s.payment === 'MIXED'
                                    ? `ผสม (${money(s.cash_amount || 0)}+${money(s.transfer_amount || 0)})`
                                    : s.payment === 'TRANSFER'
                                      ? 'โอนเงิน'
                                      : 'เงินสด'}
                                </TableCell>
                                <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">
                                  {money(s.total)} ฿
                                </TableCell>
                                <TableCell className="whitespace-nowrap text-right">
                                  <Badge variant={s.status === 'VOID' ? 'void' : 'ok'}>
                                    {s.status === 'VOID' ? 'ยกเลิก' : 'ปกติ'}
                                  </Badge>
                                </TableCell>
                              </TableRow>
                              {(isOpen || isLoading) && (
                                <TableRow className="bg-slate-50/80 hover:bg-slate-50/80">
                                  <TableCell colSpan={5} className="px-4 py-2.5">
                                    {isLoading ? (
                                      <div className="text-xs text-muted-foreground">
                                        กำลังโหลดรายการสินค้า...
                                      </div>
                                    ) : items?.length ? (
                                      <div className="space-y-1.5">
                                        {items.map((it, idx) => (
                                          <div
                                            key={idx}
                                            className="flex items-center justify-between gap-3 text-xs"
                                          >
                                            <div className="min-w-0">
                                              <span className="font-medium text-slate-800">
                                                {[it.name, it.size && `เบอร์ ${it.size}`]
                                                  .filter(Boolean)
                                                  .join(' ')}
                                              </span>
                                              <span className="ml-2 text-muted-foreground">
                                                {int(it.qty)} {it.unit} × {money(it.price)} ฿
                                              </span>
                                            </div>
                                            <div className="shrink-0 font-semibold tabular-nums text-slate-900">
                                              {money(it.subtotal)} ฿
                                            </div>
                                          </div>
                                        ))}
                                        {(s.discount > 0 || s.note || s.void_reason) && (
                                          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-200 pt-1.5 text-[11px] text-muted-foreground">
                                            {s.discount > 0 && (
                                              <span>ส่วนลด: -{money(s.discount)} ฿</span>
                                            )}
                                            {s.note && <span>หมายเหตุ: {s.note}</span>}
                                            {s.void_reason && (
                                              <span className="text-red-700">
                                                เหตุผลยกเลิก: {s.void_reason}
                                              </span>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <div className="text-xs text-muted-foreground">
                                        ไม่พบรายการสินค้าในบิลนี้
                                      </div>
                                    )}
                                  </TableCell>
                                </TableRow>
                              )}
                            </Fragment>
                          );
                        })}
                      </TableBody>
                    </Table>
                  ) : (
                    <div className="py-10 text-center text-sm text-muted-foreground">
                      ไม่มีรายการขายในรอบนี้
                    </div>
                  )
                ) : shiftMoves.length ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>เลขที่เอกสาร</TableHead>
                        <TableHead>เวลา</TableHead>
                        <TableHead>ประเภท</TableHead>
                        <TableHead>สินค้า</TableHead>
                        <TableHead className="text-right">จำนวน</TableHead>
                        <TableHead>ผู้ทำรายการ / หมายเหตุ</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {shiftMoves.map((m) => (
                        <TableRow key={m.id}>
                          <TableCell className="whitespace-nowrap font-mono text-xs">
                            {m.doc_no}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                            {fmtDt(m.created_at)}
                          </TableCell>
                          <TableCell className="whitespace-nowrap">
                            <Badge variant={m.type === 'IN' ? 'ok' : m.type === 'OUT' ? 'warn' : 'off'}>
                              {MOVE_LABEL[m.type] || m.type}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-xs font-medium">
                            {[m.name, m.size && `เบอร์ ${m.size}`].filter(Boolean).join(' ') || '-'}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-right font-semibold tabular-nums">
                            {m.qty > 0 ? `+${int(m.qty)}` : int(m.qty)} {m.unit}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {[nameOf(m.person), m.note].filter(Boolean).join(' · ') || '-'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="py-10 text-center text-sm text-muted-foreground">
                    ไม่มีรายการรับ-เบิกสต๊อกในรอบนี้
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-1">
                <Button variant="outline" onClick={() => setSelectedShift(null)}>
                  ปิด
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
