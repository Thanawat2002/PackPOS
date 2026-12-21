import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { byProduct, int, money } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { ApiFn, Shop, StockResponse } from '@/types';

interface StockPageProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
  ensureShops: () => Promise<Shop[]>;
}

export function StockPage({ api, shops, forcedShopId, ensureShops }: StockPageProps) {
  const [stockData, setStockData] = useState<StockResponse | null>(null);
  const [search, setSearch] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      await ensureShops();
      const q = forcedShopId ? `?shop=${encodeURIComponent(forcedShopId)}` : '';
      const d = await api<StockResponse>('/stock' + q);
      setStockData(d);
    } catch {
      // handled by api()
    } finally {
      setLoading(false);
    }
  }, [api, ensureShops, forcedShopId]);

  useEffect(() => {
    load();
  }, [load]);

  const rows = useMemo(() => {
    if (!stockData) return [];
    const q = search.trim().toLowerCase();
    const qty = new Map(
      stockData.stock.map((r) => [`${r.shop_id}|${r.product_id}`, Number(r.qty)])
    );
    const list = stockData.products
      .filter(
        (p) => (showInactive || p.active) && (!q || `${p.name} ${p.size}`.toLowerCase().includes(q))
      )
      .sort(byProduct);
    return list
      .map((p) => {
        const vals = shops.map((s) => qty.get(`${s.id}|${p.id}`) ?? 0);
        const bad = vals.some((v) => v < 0 || (p.min_qty > 0 && v <= p.min_qty));
        return { p, vals, bad };
      })
      .filter((r) => !onlyLow || r.bad);
  }, [stockData, shops, search, onlyLow, showInactive]);

  return (
    <section className={cn('space-y-4', loading && 'pointer-events-none opacity-60')}>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="ค้นหาสินค้า"
          className="w-56"
        />
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-600">
          <Checkbox checked={onlyLow} onCheckedChange={(v) => setOnlyLow(Boolean(v))} />
          เฉพาะที่ใกล้หมด / ติดลบ
        </label>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-600">
          <Checkbox checked={showInactive} onCheckedChange={(v) => setShowInactive(Boolean(v))} />
          แสดงสินค้าที่ปิดขาย
        </label>
        <div className="flex-1" />
        <Button variant="outline" size="icon" onClick={load} title="โหลดใหม่">
          <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
        </Button>
      </div>

      {/* Mobile Stock Cards (< md) */}
      <div className="space-y-2 md:hidden">
        {!shops.length ? (
          <div className="rounded-2xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-400">
            ยังไม่มีสาขา
          </div>
        ) : rows.length ? (
          rows.map(({ p, vals }) => (
            <div
              key={p.id}
              className={cn(
                'rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs',
                !p.active && 'opacity-60'
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900">
                    {p.name}
                    {p.size ? ` · ${p.size}` : ''}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    ราคา {money(p.price)} ฿ / {p.unit}
                    {p.min_qty > 0 ? ` · จุดสั่งซื้อ ${int(p.min_qty)}` : ''}
                  </div>
                </div>
                {!p.active && <Badge variant="off">ปิดขาย</Badge>}
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-100 pt-2">
                {shops.map((s, idx) => {
                  const v = vals[idx] ?? 0;
                  const low = v < 0 || (p.min_qty > 0 && v <= p.min_qty);
                  return (
                    <span
                      key={s.id}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums',
                        v < 0
                          ? 'bg-red-100 text-red-700'
                          : low
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-100 text-slate-700'
                      )}
                    >
                      {shops.length > 1 && <span className="font-normal opacity-75">{s.code}:</span>}
                      {int(v)} {p.unit}
                    </span>
                  );
                })}
              </div>
            </div>
          ))
        ) : (
          <div className="rounded-2xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-400">
            ไม่พบสินค้า
          </div>
        )}
      </div>

      {/* Desktop Table (>= md) */}
      <Card className="hidden overflow-hidden rounded-2xl border-slate-200 md:block">
        <CardContent className="p-0">
          {!shops.length ? (
            <div className="py-6 text-center text-sm text-muted-foreground">ยังไม่มีสาขา</div>
          ) : rows.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>สินค้า</TableHead>
                  <TableHead>ขนาด</TableHead>
                  <TableHead className="text-right">ราคา</TableHead>
                  <TableHead className="text-right">จุดสั่งซื้อ</TableHead>
                  {shops.map((s) => (
                    <TableHead className="text-right" key={s.id}>
                      {s.name}
                    </TableHead>
                  ))}
                  {shops.length > 1 && <TableHead className="text-right">รวม</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ p, vals }) => (
                  <TableRow key={p.id} className={!p.active ? 'text-muted-foreground' : ''}>
                    <TableCell>
                      {p.name}
                      {!p.active && (
                        <>
                          {' '}
                          <Badge variant="off">ปิดขาย</Badge>
                        </>
                      )}
                    </TableCell>
                    <TableCell>{p.size}</TableCell>
                    <TableCell className="text-right">{money(p.price)}</TableCell>
                    <TableCell className="text-right">{int(p.min_qty)}</TableCell>
                    {vals.map((v, idx) => (
                      <TableCell
                        key={shops[idx].id}
                        className={cn(
                          'text-right',
                          v < 0
                            ? 'bg-red-50 font-bold text-red-700'
                            : p.min_qty > 0 && v <= p.min_qty
                            ? 'bg-amber-100 font-semibold text-amber-800'
                            : ''
                        )}
                      >
                        {int(v)}
                      </TableCell>
                    ))}
                    {shops.length > 1 && (
                      <TableCell className="text-right">
                        <b>{int(vals.reduce((a, b) => a + b, 0))}</b> {p.unit}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">ไม่พบสินค้า</div>
          )}
          <div className="mt-3 text-xs text-muted-foreground">
            <Badge variant="warn">ใกล้หมด</Badge> ต่ำกว่าหรือเท่ากับจุดสั่งซื้อ ·{' '}
            <Badge variant="void">ติดลบ</Badge> มักเกิดจากหลายเครื่องขายพร้อมกันตอนออฟไลน์
            ให้ปรับยอดที่สาขา
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
