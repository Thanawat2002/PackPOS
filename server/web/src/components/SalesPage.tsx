import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
import { addDays, bkkDay, int, money, ROUND_DAY_HINT } from '@/lib/format';
import { cn } from '@/lib/utils';
import { nameOf } from '@/lib/names';
import type { ApiFn, Sale, SaleItem, Shop } from '@/types';

interface SalesPageProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
  ensureShops: () => Promise<Shop[]>;
}

export function SalesPage({ api, shops, forcedShopId, ensureShops }: SalesPageProps) {
  const today = bkkDay();
  const [shop, setShop] = useState('');
  const effectiveShop = forcedShopId || shop;
  const [from, setFrom] = useState(() => addDays(today, -6));
  const [to, setTo] = useState(today);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [sales, setSales] = useState<Sale[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, SaleItem[]>>({});

  const shopName = useCallback(
    (id: string) => shops.find((s) => s.id === id)?.name || '(ไม่ทราบสาขา)',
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
      const params = new URLSearchParams({ from, to, shop: effectiveShop, status });
      const d = await api<{ ok: true; sales: Sale[]; truncated?: boolean }>('/sales?' + params);
      setSales(d.sales);
      setTruncated(Boolean(d.truncated));
      setExpanded({});
    } catch {
      // handled by api()
    } finally {
      setLoading(false);
    }
  }, [api, ensureShops, from, to, effectiveShop, status]);

  useEffect(() => {
    load();
  }, [load]);

  const list = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sales.filter((s) => !q || `${s.receipt_no} ${s.staff || ''} ${nameOf(s.staff)}`.toLowerCase().includes(q));
  }, [sales, search]);

  const paidTotal = useMemo(
    () => list.filter((s) => s.status === 'PAID').reduce((a, s) => a + s.total, 0),
    [list]
  );

  async function toggleRow(sale: Sale) {
    if (expanded[sale.id]) {
      setExpanded((prev) => {
        const next = { ...prev };
        delete next[sale.id];
        return next;
      });
      return;
    }
    try {
      const { items } = await api<{ ok: true; items: SaleItem[] }>(
        `/sales/${encodeURIComponent(sale.id)}/items`
      );
      setExpanded((prev) => ({ ...prev, [sale.id]: items }));
    } catch {
      // handled by api()
    }
  }

  return (
    <section className={cn('space-y-4', loading && 'pointer-events-none opacity-60')}>
      <div className="flex flex-wrap items-center gap-2">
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
        <Input
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          className="w-auto"
        />
        <span className="text-muted-foreground">–</span>
        <Input
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          className="w-auto"
        />
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">ทุกสถานะ</option>
          <option value="PAID">ชำระแล้ว</option>
          <option value="VOID">ยกเลิก</option>
        </Select>
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="เลขบิล / พนักงาน"
          className="w-48"
        />
        <div className="flex-1" />
        <Button variant="outline" size="icon" onClick={load} title="โหลดใหม่">
          <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
        </Button>
      </div>

      <div className="text-sm text-muted-foreground">
        {int(list.length)} บิล · ยอดชำระแล้ว <b className="text-emerald-700">{money(paidTotal)} บาท</b>
        {truncated ? ' · แสดง 1,000 บิลล่าสุด ให้เลือกช่วงวันที่ให้แคบลง' : ''}
        <div className="text-xs">{ROUND_DAY_HINT}</div>
      </div>

      {/* Mobile Receipt Cards (< md) */}
      <div className="space-y-2 md:hidden">
        {list.map((s) => (
          <div
            key={s.id}
            onClick={() => toggleRow(s)}
            className="cursor-pointer rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs active:scale-[0.99]"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono text-sm font-bold text-slate-900">#{s.receipt_no}</div>
                <div className="text-xs text-slate-400">
                  {(s.created_at || '').slice(0, 16)} · {shopName(s.shop_id)}
                </div>
              </div>
              {s.status === 'VOID' ? (
                <Badge variant="void">ยกเลิก</Badge>
              ) : (
                <Badge variant="ok">ชำระแล้ว</Badge>
              )}
            </div>
            <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-2">
              <div className="text-xs text-slate-500">
                {s.payment === 'MIXED'
                  ? `ผสม (สด ${money(s.cash_amount || 0)} / โอน ${money(s.transfer_amount || 0)})`
                  : s.payment === 'CASH'
                    ? 'เงินสด'
                    : 'โอนเงิน'}
                {s.staff ? ` · ${nameOf(s.staff)}` : ''}
              </div>
              <div className="text-base font-extrabold tabular-nums text-emerald-700">
                {money(s.total)} ฿
              </div>
            </div>
            {expanded[s.id] && (
              <div className="mt-2.5 space-y-1 rounded-xl bg-slate-50 p-2.5 text-xs">
                {expanded[s.id].map((item, idx) => (
                  <div key={idx} className="flex justify-between gap-2">
                    <span className="truncate">
                      {item.name} {item.size} × {int(item.qty)} {item.unit}
                    </span>
                    <b className="shrink-0 tabular-nums">{money(item.subtotal)}</b>
                  </div>
                ))}
                {Number(s.discount) > 0 && (
                  <div className="text-slate-500">ส่วนลด -{money(s.discount)} บาท</div>
                )}
                {s.note && <div className="text-slate-500">หมายเหตุ: {s.note}</div>}
                {s.status === 'VOID' && (
                  <div className="text-red-700">
                    ยกเลิกเมื่อ {s.voided_at || ''} · {s.void_reason || '-'}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        {!list.length && (
          <div className="rounded-2xl border border-slate-200 bg-white py-10 text-center text-sm text-slate-400">
            ไม่พบบิล
          </div>
        )}
      </div>

      {/* Desktop Table (>= md) */}
      <Card className="hidden overflow-hidden rounded-2xl border-slate-200 md:block">
        <CardContent className="p-0">
          {list.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>เลขบิล</TableHead>
                  <TableHead>วันเวลา</TableHead>
                  <TableHead>สาขา</TableHead>
                  <TableHead>พนักงาน</TableHead>
                  <TableHead>ชำระ</TableHead>
                  <TableHead className="text-right">ยอด</TableHead>
                  <TableHead>สถานะ</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {list.map((s) => (
                  <Fragment key={s.id}>
                    <TableRow
                      className="cursor-pointer hover:bg-secondary"
                      onClick={() => toggleRow(s)}
                    >
                      <TableCell>{s.receipt_no}</TableCell>
                      <TableCell>{(s.created_at || '').slice(0, 16)}</TableCell>
                      <TableCell>{shopName(s.shop_id)}</TableCell>
                      <TableCell>{nameOf(s.staff) || <span className="text-muted-foreground">-</span>}</TableCell>
                      <TableCell>
                        {s.payment === 'MIXED'
                          ? `ผสม (${money(s.cash_amount || 0)}+${money(s.transfer_amount || 0)})`
                          : s.payment === 'CASH'
                            ? 'เงินสด'
                            : 'โอน'}
                      </TableCell>
                      <TableCell className="text-right">{money(s.total)}</TableCell>
                      <TableCell>
                        {s.status === 'VOID' ? (
                          <Badge variant="void" title={s.void_reason || ''}>
                            ยกเลิก
                          </Badge>
                        ) : (
                          <Badge variant="ok">ชำระแล้ว</Badge>
                        )}
                      </TableCell>
                    </TableRow>
                    {expanded[s.id] && (
                      <TableRow className="bg-secondary">
                        <TableCell colSpan={7} className="whitespace-normal">
                          <div className="space-y-1">
                            {expanded[s.id].map((item, idx) => (
                              <div key={idx}>
                                {item.name} {item.size} · {int(item.qty)} {item.unit} ×{' '}
                                {money(item.price)} = <b>{money(item.subtotal)}</b>
                              </div>
                            ))}
                            {Number(s.discount) > 0 && (
                              <div className="text-muted-foreground">
                                ส่วนลด -{money(s.discount)} บาท
                              </div>
                            )}
                            {s.note && (
                              <div className="text-muted-foreground">หมายเหตุ: {s.note}</div>
                            )}
                            {s.payment === 'CASH' && (
                              <div className="text-muted-foreground">
                                รับเงิน {money(s.paid)} · ทอน {money(s.change)}
                              </div>
                            )}
                            {s.payment === 'MIXED' && (
                              <div className="text-muted-foreground">
                                เงินสด {money(s.cash_amount || 0)} · โอน {money(s.transfer_amount || 0)}
                                {Number(s.change) > 0 ? ` · ทอน ${money(s.change)}` : ''}
                              </div>
                            )}
                            {s.status === 'VOID' && (
                              <div className="text-red-700">
                                ยกเลิกเมื่อ {s.voided_at || ''} · เหตุผล: {s.void_reason || '-'}
                              </div>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">ไม่พบบิล</div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
