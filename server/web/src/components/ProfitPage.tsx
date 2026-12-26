import { useEffect, useState } from 'react';
import { TrendingUp } from 'lucide-react';
import { CostEditor } from '@/components/CostEditor';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { int, money, RANGES, rangeDays, ROUND_DAY_HINT, thDay } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ApiFn, ProfitDay, ProfitResponse, RangeId, Shop } from '@/types';

interface ProfitPageProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
}

const pct = (revenue: number, cost: number): string =>
  revenue > 0 ? `${(((revenue - cost) / revenue) * 100).toFixed(1)}%` : '-';

interface Line {
  key: string;
  label: string;
  revenue: number;
  cost: number;
  missing: number;
  estimated: boolean;
}

function groupDays(rows: ProfitDay[], keyOf: (r: ProfitDay) => string, labelOf: (key: string) => string): Line[] {
  const map = new Map<string, Line>();
  for (const r of rows) {
    const key = keyOf(r);
    const line = map.get(key) || { key, label: labelOf(key), revenue: 0, cost: 0, missing: 0, estimated: false };
    line.revenue += r.revenue;
    line.cost += r.cost;
    line.missing += r.missing_revenue;
    line.estimated ||= r.estimated;
    map.set(key, line);
  }
  return [...map.values()];
}

export function ProfitPage({ api, shops, forcedShopId }: ProfitPageProps) {
  const [view, setView] = useState<'profit' | 'costs'>('profit');
  const [range, setRange] = useState<RangeId>('today');
  const [shop, setShop] = useState('');
  const [data, setData] = useState<ProfitResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  const effectiveShop = forcedShopId || shop;
  const [from, to] = rangeDays(range);

  useEffect(() => {
    let stale = false; // กดเปลี่ยนช่วงเร็วๆ ไม่ให้คำตอบเก่ามาทับ
    setLoading(true);
    setFailed(false);
    api<ProfitResponse>('/profit?' + new URLSearchParams({ from, to, shop: effectiveShop }))
      .then((d) => !stale && setData(d))
      .catch(() => {
        if (stale) return;
        setData(null);
        setFailed(true);
      })
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [api, from, to, effectiveShop, reload]);

  const shopName = (id: string) => shops.find((s) => s.id === id)?.name || '';
  const daily = data?.daily || [];
  const products = data?.products || [];
  const [total] = groupDays(daily, () => 'all', () => 'รวม');
  const days = groupDays(daily, (r) => r.day, thDay).reverse();
  const perShop = groupDays(daily, (r) => r.shop_id, shopName).sort((a, b) => b.revenue - b.cost - (a.revenue - a.cost));
  const manyShops = !effectiveShop && shops.length > 1;
  const profit = (total?.revenue || 0) - (total?.cost || 0);

  const kpis: [string, string, string][] = [
    ['กำไรขั้นต้น', `${money(profit)} ฿`, total?.revenue ? `${pct(total.revenue, total.cost)} ของยอดขาย` : ''],
    ['ยอดขายที่มีต้นทุน', `${money(total?.revenue)} ฿`, 'หลังหักส่วนลดและ VAT'],
    ['ต้นทุน', `${money(total?.cost)} ฿`, ''],
    ['ยังไม่มีต้นทุน', `${money(total?.missing)} ฿`, 'ไม่รวมในกำไร'],
  ];

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 flex items-center gap-2 text-lg font-bold">
          <TrendingUp className="h-5 w-5 text-emerald-700" />
          กำไร
        </h1>
        <div className="inline-flex overflow-hidden rounded-md border border-input bg-card shadow-xs">
          {([['profit', 'ดูกำไร'], ['costs', 'ใส่ต้นทุน']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              onClick={() => setView(id)}
              className={cn(
                'cursor-pointer px-3 py-1.5 text-sm font-medium transition-colors',
                view === id ? 'bg-primary font-semibold text-primary-foreground' : 'hover:bg-secondary'
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        {!forcedShopId && shops.length > 1 && (
          <Select value={shop} onChange={(e) => setShop(e.target.value)} className="w-40" aria-label="เลือกสาขา">
            <option value="">ทุกสาขา</option>
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.code})
              </option>
            ))}
          </Select>
        )}
      </div>

      {/* ซ่อนแทนการถอดออก ต้นทุนที่พิมพ์ค้างไว้จะได้ไม่หายเมื่อสลับไปดูกำไร */}
      <div className={cn(view !== 'costs' && 'hidden')}>
        <CostEditor api={api} shops={shops} forcedShopId={forcedShopId} shop={effectiveShop} onSaved={() => setReload((n) => n + 1)} />
      </div>

      {view === 'profit' && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Select value={range} onChange={(e) => setRange(e.target.value as RangeId)} className="w-32" aria-label="ช่วงวันที่">
              {RANGES.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </Select>
            <span className="text-sm text-muted-foreground">{from === to ? thDay(from) : `${thDay(from)} – ${thDay(to)}`}</span>
            <span className="text-xs text-muted-foreground">{ROUND_DAY_HINT}</span>
          </div>

          {failed ? (
            <Card>
              <CardContent className="py-12 text-center text-sm text-muted-foreground">
                โหลดกำไรไม่สำเร็จ
                <Button variant="outline" size="sm" className="ml-2" onClick={() => setReload((n) => n + 1)}>
                  ลองใหม่
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className={cn('space-y-4', loading && 'pointer-events-none opacity-60')}>
              <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
                {kpis.map(([label, value, hint], i) => (
                  <div
                    key={label}
                    className={cn(
                      'rounded-2xl border p-3.5 shadow-2xs',
                      i === 0 ? 'border-emerald-200 bg-emerald-50/70' : 'border-slate-200 bg-white'
                    )}
                  >
                    <div className="text-xs font-medium text-slate-500">{label}</div>
                    <div className={cn('mt-0.5 text-xl font-extrabold tabular-nums', i === 0 && (profit < 0 ? 'text-red-700' : 'text-emerald-800'))}>
                      {value}
                    </div>
                    {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
                  </div>
                ))}
              </div>

              {Boolean(total && (total.missing > 0 || total.estimated)) && (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
                  <span className="flex-1">
                    {total.missing > 0 && 'มีสินค้าที่ขายแล้วแต่ยังไม่ได้ใส่ต้นทุน '}
                    {total.estimated && '“ประมาณการ” คือขายก่อนวันที่เริ่มใช้ต้นทุนแรก จึงคิดด้วยต้นทุนแรก'}
                  </span>
                  {total.missing > 0 && (
                    <Button size="sm" onClick={() => setView('costs')}>
                      ใส่ต้นทุน
                    </Button>
                  )}
                </div>
              )}

              {!daily.length ? (
                <Card>
                  <CardContent className="py-12 text-center text-sm text-muted-foreground">
                    {loading ? 'กำลังโหลด...' : 'ยังไม่มีการขายในช่วงนี้'}
                  </CardContent>
                </Card>
              ) : (
                <>
                  <Card>
                    <CardHeader>
                      <CardTitle>รายสินค้า</CardTitle>
                    </CardHeader>
                    <CardContent className="max-h-[480px] overflow-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>สินค้า</TableHead>
                            <TableHead className="text-right">กำไร</TableHead>
                            <TableHead className="text-right">%</TableHead>
                            <TableHead className="text-right">จำนวน</TableHead>
                            <TableHead className="text-right">ยอดขาย</TableHead>
                            <TableHead className="text-right">ต้นทุน</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {products.map((p) => (
                            <TableRow key={`${p.shop_id}|${p.product_id}`}>
                              <TableCell>
                                {p.name} {p.size}
                                {manyShops && <span className="ml-1 text-xs text-muted-foreground">{shopName(p.shop_id)}</span>}
                                {p.estimated && <Badge variant="off" className="ml-1.5">ประมาณการ</Badge>}
                              </TableCell>
                              {p.missing ? (
                                <TableCell colSpan={2} className="text-right">
                                  <Badge variant="warn">ยังไม่มีต้นทุน</Badge>
                                </TableCell>
                              ) : (
                                <ProfitCells revenue={p.revenue} cost={p.cost} />
                              )}
                              <TableCell className="whitespace-nowrap text-right tabular-nums">
                                {int(p.qty)} {p.unit}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">{money(p.revenue)}</TableCell>
                              <TableCell className="text-right tabular-nums">{p.missing ? '-' : money(p.cost)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </CardContent>
                  </Card>
                  {manyShops && <LineTable title="แยกตามสาขา" head="สาขา" lines={perShop} />}
                  {from !== to && <LineTable title="รายวัน" head="วันที่" lines={days} />}
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function ProfitCells({ revenue, cost }: { revenue: number; cost: number }) {
  return (
    <>
      <TableCell className={cn('text-right font-semibold tabular-nums', revenue < cost && 'text-red-700')}>
        {money(revenue - cost)}
      </TableCell>
      <TableCell className={cn('text-right tabular-nums', revenue < cost && 'text-red-700')}>{pct(revenue, cost)}</TableCell>
    </>
  );
}

function LineTable({ title, head, lines }: { title: string; head: string; lines: Line[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{head}</TableHead>
              <TableHead className="text-right">กำไร</TableHead>
              <TableHead className="text-right">%</TableHead>
              <TableHead className="text-right">ยอดขาย</TableHead>
              <TableHead className="text-right">ต้นทุน</TableHead>
              <TableHead className="text-right">ยังไม่มีต้นทุน</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l) => (
              <TableRow key={l.key}>
                <TableCell className="whitespace-nowrap">
                  {l.label}
                  {l.estimated && <Badge variant="off" className="ml-1.5">ประมาณการ</Badge>}
                </TableCell>
                <ProfitCells revenue={l.revenue} cost={l.cost} />
                <TableCell className="text-right tabular-nums">{money(l.revenue)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(l.cost)}</TableCell>
                <TableCell className="text-right tabular-nums">{l.missing > 0 ? money(l.missing) : '-'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
