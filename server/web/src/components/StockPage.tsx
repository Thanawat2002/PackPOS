import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { nameOf } from '@/lib/names';
import type { ApiFn, Product, ShiftMovement, Shop, StockResponse } from '@/types';

const MOVE_LABEL: Record<string, string> = {
  IN: 'รับเข้า',
  OUT: 'เบิกออก',
  ADJUST: 'ปรับสต๊อก',
};

interface StockMovementRow extends ShiftMovement {
  shop_id: string;
  shop_code?: string;
  shop_name?: string;
  can_reverse?: 0 | 1; // 0 = ถูกกลับยอดแล้ว หรือเป็นรายการกลับยอดเอง
}

interface StockPageProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
  ensureShops: () => Promise<Shop[]>;
}

export function StockPage({ api, shops, forcedShopId, ensureShops }: StockPageProps) {
  const [stockData, setStockData] = useState<StockResponse | null>(null);
  const [movements, setMovements] = useState<StockMovementRow[]>([]);
  const [search, setSearch] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      await ensureShops();
      const q = forcedShopId ? `?shop=${encodeURIComponent(forcedShopId)}` : '';
      const [d, mv] = await Promise.all([
        api<StockResponse>('/stock' + q),
        api<{ ok: true; movements: StockMovementRow[] }>('/movements' + q),
      ]);
      setStockData(d);
      setMovements(mv.movements || []);
    } catch {
      // handled by api()
    } finally {
      setLoading(false);
    }
  }, [api, ensureShops, forcedShopId]);

  async function handleDeleteProduct(p: Product) {
    const label = [p.name, p.size].filter(Boolean).join(' ');
    if (
      !window.confirm(
        `ลบสินค้า "${label}" ถาวร?\nสินค้านี้จะถูกลบออกจากทุกเครื่องหน้าร้านเมื่อซิงค์ (ประวัติบิลขายเดิมยังคงอยู่)`
      )
    ) {
      return;
    }
    try {
      await api(`/products/${encodeURIComponent(p.id)}`, { method: 'DELETE' });
      toast.success(`ลบสินค้า "${label}" แล้ว`);
      await load();
    } catch {
      // handled by api()
    }
  }

  async function handleDeleteMovement(m: StockMovementRow) {
    const label = `${MOVE_LABEL[m.type] || m.type} ${m.name} ${m.size || ''} (${m.qty > 0 ? `+${m.qty}` : m.qty} ${m.unit})`;
    if (!window.confirm(
        `กลับยอดรายการ "${m.doc_no}" (${label})?\nระบบจะเพิ่มรายการปรับสต๊อกหักล้างกัน และส่งไปทุกเครื่องเมื่อซิงค์`
      )) {
      return;
    }
    try {
      await api(`/movements/${encodeURIComponent(m.id)}`, { method: 'DELETE' });
      toast.success(`กลับยอดรายการ ${m.doc_no} แล้ว`);
      await load();
    } catch {
      // handled by api()
    }
  }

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
                <div className="flex items-center gap-1">
                  {!p.active && <Badge variant="off">ปิดขาย</Badge>}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 text-red-600 hover:bg-red-50 hover:text-red-700"
                    title="ลบสินค้า"
                    onClick={() => handleDeleteProduct(p)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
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
                  <TableHead />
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
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-red-600 hover:bg-red-50 hover:text-red-700"
                        onClick={() => handleDeleteProduct(p)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        ลบ
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">ไม่พบสินค้า</div>
          )}
          <div className="p-3 text-xs text-muted-foreground">
            <Badge variant="warn">ใกล้หมด</Badge> ต่ำกว่าหรือเท่ากับจุดสั่งซื้อ ·{' '}
            <Badge variant="void">ติดลบ</Badge> มักเกิดจากหลายเครื่องขายพร้อมกันตอนออฟไลน์
            ให้ปรับยอดที่สาขา
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">ความเคลื่อนไหวสต๊อกล่าสุด (รับเข้า / เบิกออก / ปรับสต๊อก)</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {movements.length ? (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>เลขเอกสาร</TableHead>
                    <TableHead>วันเวลา</TableHead>
                    {shops.length > 1 && <TableHead>สาขา</TableHead>}
                    <TableHead>ประเภท</TableHead>
                    <TableHead>สินค้า</TableHead>
                    <TableHead className="text-right">จำนวน</TableHead>
                    <TableHead>ผู้ทำ / หมายเหตุ</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {movements.map((m) => (
                    <TableRow key={m.id}>
                      <TableCell className="font-mono text-xs">{m.doc_no}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        {(m.created_at || '').slice(0, 16)}
                      </TableCell>
                      {shops.length > 1 && (
                        <TableCell className="text-xs">
                          {m.shop_code || m.shop_name || '-'}
                        </TableCell>
                      )}
                      <TableCell>
                        <Badge
                          variant={m.type === 'IN' ? 'ok' : m.type === 'OUT' ? 'warn' : 'off'}
                        >
                          {MOVE_LABEL[m.type] || m.type}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs font-medium">
                        {[m.name, m.size && `เบอร์ ${m.size}`].filter(Boolean).join(' ') || '-'}
                      </TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">
                        {m.qty > 0 ? `+${int(m.qty)}` : int(m.qty)} {m.unit}
                      </TableCell>
                      <TableCell className="max-w-[200px] truncate text-xs text-muted-foreground">
                        {[nameOf(m.person), m.note].filter(Boolean).join(' · ') || '-'}
                      </TableCell>
                      <TableCell className="text-right">
                        {m.can_reverse !== 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-red-600 hover:bg-red-50 hover:text-red-700"
                            onClick={() => handleDeleteMovement(m)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            กลับยอด
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="py-8 text-center text-sm text-muted-foreground">
              ยังไม่มีรายการรับเข้า / เบิกออก / ปรับสต๊อก
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
