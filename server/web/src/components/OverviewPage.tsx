import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { RelTimeBadge } from '@/components/StatusBadges';
import { addDays, int, money, rangeDays, thDay, ROUND_DAY_HINT } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ApiFn, DailyRow, RangeId, Shop, SummaryResponse } from '@/types';

const RANGES: { id: RangeId; label: string }[] = [
  { id: 'today', label: 'วันนี้' },
  { id: 'yesterday', label: 'เมื่อวาน' },
  { id: '7', label: '7 วัน' },
  { id: '30', label: '30 วัน' },
  { id: 'month', label: 'เดือนนี้' },
];

function DailyChart({
  rows,
  start,
  end,
  selFrom,
}: {
  rows: DailyRow[];
  start: string;
  end: string;
  selFrom: string;
}) {
  if (!start || !end) return null;
  const days: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) days.push(d);
  const totals = days.map((day) =>
    rows.filter((r) => r.day === day).reduce((s, r) => s + Number(r.total || 0), 0)
  );
  const max = Math.max(...totals, 1);
  const W = 600;
  const H = 220;
  const padL = 8;
  const padB = 22;
  const padT = 18;
  const bw = (W - padL) / days.length;
  const labelEvery = Math.ceil(days.length / 10);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-[220px] w-full">
      {days.map((day, i) => {
        const h = (totals[i] / max) * (H - padB - padT);
        const x = padL + i * bw;
        const isOut = day < selFrom;
        const showLabel = i % labelEvery === 0 || i === days.length - 1;
        const showVal = totals[i] > 0 && days.length <= 16;
        return (
          <g key={day}>
            <rect
              className={isOut ? 'fill-emerald-200' : 'fill-emerald-700'}
              x={x + bw * 0.15}
              y={H - padB - h}
              width={bw * 0.7}
              height={Math.max(h, 0)}
              rx="3"
            >
              <title>{`${thDay(day)}: ${money(totals[i])} ฿`}</title>
            </rect>
            {showLabel && (
              <text
                x={x + bw / 2}
                y={H - 6}
                textAnchor="middle"
                className="fill-slate-500 text-[11px]"
              >
                {thDay(day)}
              </text>
            )}
            {showVal && (
              <text
                x={x + bw / 2}
                y={H - padB - h - 4}
                textAnchor="middle"
                className="fill-slate-500 text-[11px]"
              >
                {Math.round(totals[i]).toLocaleString('th-TH')}
              </text>
            )}
          </g>
        );
      })}
      <line x1={padL} x2={W} y1={H - padB} y2={H - padB} stroke="#E2E8F0" />
    </svg>
  );
}

interface OverviewPageProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
  onShopsChange?: (shops: Shop[]) => void;
}

export function OverviewPage({ api, shops, forcedShopId, onShopsChange }: OverviewPageProps) {
  const [range, setRange] = useState<RangeId>('today');
  const [shop, setShop] = useState('');
  const [data, setData] = useState<SummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const effectiveShop = forcedShopId || shop;
  const [from, to] = rangeDays(range);
  const label = from === to ? thDay(from) : `${thDay(from)} – ${thDay(to)}`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [f, t] = rangeDays(range);
      const d = await api<SummaryResponse>(
        `/summary?from=${f}&to=${t}&shop=${encodeURIComponent(effectiveShop)}`
      );
      setData(d);
      if (d.shops && onShopsChange) onShopsChange(d.shops);
    } catch {
      // handled by api()
    } finally {
      setLoading(false);
    }
  }, [api, range, effectiveShop, onShopsChange]);

  useEffect(() => {
    load();
  }, [load]);

  const sum = (list: DailyRow[], k: keyof Pick<DailyRow, 'bills' | 'total' | 'cash' | 'transfer' | 'voided'>) =>
    list.reduce((s, r) => s + Number(r[k] || 0), 0);

  const rows = (data?.daily || []).filter((r) => !effectiveShop || r.shop_id === effectiveShop);
  const inRange = rows.filter((r) => r.day >= from && r.day <= to);
  const total = sum(inRange, 'total');
  const bills = sum(inRange, 'bills');
  const cash = sum(inRange, 'cash');
  const transfer = sum(inRange, 'transfer');
  const voided = sum(inRange, 'voided');

  let cmp = '';
  if (data) {
    const len = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
    const prevFrom = addDays(from, -len);
    const prevTo = addDays(from, -1);
    const prev = rows.filter((r) => r.day >= prevFrom && r.day <= prevTo);
    const prevTotal = sum(prev, 'total');
    const hasPrev = prevFrom >= data.chart_from;
    if (hasPrev && prevTotal > 0) {
      const pct = ((total - prevTotal) / prevTotal) * 100;
      cmp = `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(0)}% จากช่วงก่อนหน้า`;
    } else if (hasPrev) {
      cmp = 'ช่วงก่อนหน้าไม่มียอดขาย';
    }
  }

  const kpis: [string, string, string][] = [
    ['ยอดขาย', `${money(total)} ฿`, cmp],
    ['จำนวนบิล', int(bills), bills ? `เฉลี่ย ${money(total / bills)} ฿/บิล` : ''],
    ['เงินสด', `${money(cash)} ฿`, ''],
    ['โอนเงิน', `${money(transfer)} ฿`, ''],
    ['บิลยกเลิก', int(voided), ''],
  ];

  const activeShops = data?.shops || shops;
  const perShop = activeShops
    .filter((s) => !effectiveShop || s.id === effectiveShop)
    .map((s) => {
      const list = inRange.filter((r) => r.shop_id === s.id);
      return {
        s,
        bills: sum(list, 'bills'),
        total: sum(list, 'total'),
        cash: sum(list, 'cash'),
        transfer: sum(list, 'transfer'),
        voided: sum(list, 'voided'),
      };
    })
    .sort((a, b) => b.total - a.total);

  return (
    <section className={cn('space-y-4', loading && 'pointer-events-none opacity-60')}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex overflow-hidden rounded-md border border-input bg-card shadow-xs">
          {RANGES.map((r) => (
            <button
              key={r.id}
              onClick={() => setRange(r.id)}
              className={cn(
                'cursor-pointer border-r border-border px-3 py-1.5 text-sm font-medium last:border-r-0 transition-colors',
                range === r.id
                  ? 'bg-primary font-semibold text-primary-foreground'
                  : 'text-foreground hover:bg-secondary'
              )}
            >
              {r.label}
            </button>
          ))}
        </div>

        {!forcedShopId && shops.length > 1 && (
          <Select value={shop} onChange={(e) => setShop(e.target.value)}>
            <option value="">ทุกสาขา</option>
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </Select>
        )}

        <div className="flex-1" />
        <span className="text-sm text-muted-foreground">{label}</span>
        <Button variant="outline" size="icon" onClick={load} title="โหลดใหม่">
          <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">{ROUND_DAY_HINT}</p>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5 sm:gap-3">
        {kpis.map(([l, v, s], idx) => (
          <div
            key={l}
            className={cn(
              'rounded-2xl border p-3.5 shadow-2xs sm:p-4',
              idx === 0
                ? 'col-span-2 border-emerald-200 bg-emerald-50/70 sm:col-span-1'
                : 'border-slate-200 bg-white'
            )}
          >
            <div className="text-xs font-medium text-slate-500">{l}</div>
            <div
              className={cn(
                'mt-0.5 text-xl font-extrabold tabular-nums sm:text-2xl',
                idx === 0 ? 'text-emerald-800' : 'text-slate-900'
              )}
            >
              {v}
            </div>
            {s && <div className="mt-0.5 text-xs text-muted-foreground">{s}</div>}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>ยอดขายรายวัน</CardTitle>
          </CardHeader>
          <CardContent>
            {data && <DailyChart rows={rows} start={data.chart_from} end={to} selFrom={from} />}
            <div className="mt-1.5 text-xs text-muted-foreground">
              แท่งสีเข้ม = อยู่ในช่วงที่เลือก
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>สินค้าขายดี</CardTitle>
          </CardHeader>
          <CardContent>
            {data?.top?.length ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>สินค้า</TableHead>
                    <TableHead className="text-right">จำนวน</TableHead>
                    <TableHead className="text-right">ยอดขาย</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.top.map((t, idx) => (
                    <TableRow key={idx}>
                      <TableCell>
                        {t.name} {t.size}
                      </TableCell>
                      <TableCell className="text-right">
                        {int(t.qty)} {t.unit}
                      </TableCell>
                      <TableCell className="text-right">{money(t.revenue)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <div className="py-6 text-center text-sm text-muted-foreground">
                ยังไม่มีการขายในช่วงนี้
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      <Card className="rounded-2xl border-slate-200">
        <CardHeader>
          <CardTitle>แยกตามสาขา</CardTitle>
        </CardHeader>
        <CardContent>
          {perShop.length ? (
            <>
              {/* Mobile Shop Cards (< md) */}
              <div className="space-y-2 md:hidden">
                {perShop.map((p) => (
                  <div
                    key={p.s.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/50 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-semibold text-slate-900">
                        {p.s.name}{' '}
                        <span className="text-xs font-normal text-slate-400">{p.s.code}</span>
                      </div>
                      <RelTimeBadge iso={p.s.last_seen} />
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-lg font-extrabold tabular-nums text-emerald-700">
                        {money(p.total)} ฿
                      </span>
                      <span className="text-xs text-slate-500">{int(p.bills)} บิล</span>
                    </div>
                    <div className="mt-1 flex gap-3 text-xs text-slate-500">
                      <span>เงินสด {money(p.cash)}</span>
                      <span>โอน {money(p.transfer)}</span>
                      {p.voided > 0 && <span className="text-red-600">ยกเลิก {int(p.voided)}</span>}
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table (>= md) */}
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>สาขา</TableHead>
                      <TableHead className="text-right">บิล</TableHead>
                      <TableHead className="text-right">ยอดขาย</TableHead>
                      <TableHead className="text-right">เงินสด</TableHead>
                      <TableHead className="text-right">โอน</TableHead>
                      <TableHead className="text-right">ยกเลิก</TableHead>
                      <TableHead>sync ล่าสุด</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {perShop.map((p) => (
                      <TableRow key={p.s.id}>
                        <TableCell>
                          {p.s.name} <span className="text-muted-foreground">{p.s.code}</span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{int(p.bills)}</TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {money(p.total)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{money(p.cash)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(p.transfer)}</TableCell>
                        <TableCell className="text-right tabular-nums">{int(p.voided)}</TableCell>
                        <TableCell>
                          <RelTimeBadge iso={p.s.last_seen} />
                        </TableCell>
                      </TableRow>
                    ))}
                    {perShop.length > 1 && (
                      <TableRow className="border-t-2 border-slate-300 font-bold">
                        <TableCell>รวม</TableCell>
                        <TableCell className="text-right tabular-nums">{int(bills)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(total)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(cash)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(transfer)}</TableCell>
                        <TableCell className="text-right tabular-nums">{int(voided)}</TableCell>
                        <TableCell />
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">
              ยังไม่มีสาขา ไปที่แท็บ &quot;สาขา&quot; เพื่อสร้าง
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
