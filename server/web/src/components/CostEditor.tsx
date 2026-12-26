import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { History, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { bkkDay, byProduct, int, money, thDay } from '@/lib/format';
import { nameOf } from '@/lib/names';
import { cn } from '@/lib/utils';
import type { ApiFn, CostsResponse, Product, ProductCost, Shop } from '@/types';

interface CostEditorProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
  shop: string; // กรองที่แสดง ว่าง = ทุกสาขา
  onSaved: () => void;
}

const COST_RE = /^\d{1,7}(\.\d{1,4})?$/;
const fullDay = (d: string): string => `${thDay(d)} ${Number(d.slice(0, 4)) + 543}`;
// ต้นทุนต่อหน่วยอาจมีเกิน 2 ตำแหน่ง เช่น 0.125
const costText = (n: number): string => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export function CostEditor({ api, shops, forcedShopId, shop, onSaved }: CostEditorProps) {
  const today = bkkDay();
  const [products, setProducts] = useState<Product[]>([]);
  const [costs, setCosts] = useState<ProductCost[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [from, setFrom] = useState(today);
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [historyOf, setHistoryOf] = useState<Product | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await api<CostsResponse>('/costs' + (forcedShopId ? `?shop=${encodeURIComponent(forcedShopId)}` : ''));
      setProducts(d.products.sort(byProduct));
      setCosts(d.costs);
      setState('ready');
    } catch {
      setState('failed');
    }
  }, [api, forcedShopId]);

  useEffect(() => {
    load();
  }, [load]);

  const costsOf = useMemo(() => {
    const map = new Map<string, ProductCost[]>();
    for (const c of costs) map.set(c.product_id, [...(map.get(c.product_id) || []), c]);
    return map;
  }, [costs]);

  const inShop = products.filter((p) => !shop || p.shop_id === shop);
  const missing = inShop.filter((p) => !costsOf.has(p.id)).length;
  const q = search.trim().toLowerCase();
  const rows = inShop.filter(
    (p) => (!onlyMissing || !costsOf.has(p.id)) && (!q || `${p.name} ${p.size}`.toLowerCase().includes(q))
  );

  const filled = Object.entries(drafts).filter(([, v]) => v.trim());
  const invalid = filled.filter(([, v]) => !COST_RE.test(v.trim())).length;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!filled.length || invalid) return;
    setBusy(true);
    try {
      const items = filled.map(([product_id, v]) => ({ product_id, cost: Number(v) }));
      await api('/costs', { method: 'POST', body: JSON.stringify({ effective_from: from, items }) });
      setDrafts({});
      toast.success(`บันทึกต้นทุน ${int(items.length)} รายการแล้ว`);
      onSaved();
      await load();
    } catch {
      // handled by api()
    } finally {
      setBusy(false);
    }
  }

  async function remove(c: ProductCost) {
    if (!window.confirm(`ลบต้นทุน ${costText(c.cost)} ฿ ที่เริ่มใช้ ${fullDay(c.effective_from)}?\nกำไรของช่วงนั้นจะคิดใหม่`)) return;
    setBusy(true);
    try {
      await api(`/costs/${encodeURIComponent(c.product_id)}/${c.effective_from}`, { method: 'DELETE' });
      toast.success('ลบต้นทุนแล้ว');
      onSaved();
      await load();
    } catch {
      // handled by api()
    } finally {
      setBusy(false);
    }
  }

  const history = historyOf ? costsOf.get(historyOf.id) || [] : [];

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ค้นหาสินค้า" aria-label="ค้นหาสินค้า" className="w-48" />
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-600">
          <Checkbox checked={onlyMissing} onCheckedChange={(v) => setOnlyMissing(Boolean(v))} />
          เฉพาะที่ยังไม่มีต้นทุน ({int(missing)})
        </label>
      </div>

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {state === 'loading' ? (
            <div className="py-12 text-center text-sm text-muted-foreground">กำลังโหลด...</div>
          ) : state === 'failed' ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              โหลดต้นทุนไม่สำเร็จ
              <Button type="button" variant="outline" size="sm" className="ml-2" onClick={load}>
                ลองใหม่
              </Button>
            </div>
          ) : !rows.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">ไม่พบสินค้า</div>
          ) : (
            <ul className="divide-y divide-border">
              {rows.map((p) => {
                const list = costsOf.get(p.id) || [];
                const now = list.find((c) => c.effective_from <= today);
                const draft = drafts[p.id] || '';
                const bad = Boolean(draft.trim()) && !COST_RE.test(draft.trim());
                const shown = draft.trim() && !bad ? Number(draft) : now?.cost;
                const label = [p.name, p.size].filter(Boolean).join(' ');
                return (
                  <li key={p.id} className="flex items-center gap-2 px-3 py-2 sm:px-4">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">
                        {label}
                        {!forcedShopId && !shop && shops.length > 1 && (
                          <span className="ml-1.5 text-xs font-normal text-muted-foreground">{shops.find((s) => s.id === p.shop_id)?.name}</span>
                        )}
                        {!p.active && <Badge variant="off" className="ml-1.5">ปิดขาย</Badge>}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        <span>ขาย {money(p.price)}</span>
                        {now ? <span>ทุน {costText(now.cost)}</span> : <Badge variant="warn">{list.length ? 'ต้นทุนยังไม่ถึงวันเริ่มใช้' : 'ยังไม่มีต้นทุน'}</Badge>}
                        {shown !== undefined && (
                          <span className={cn(p.price < shown ? 'font-semibold text-red-700' : 'text-emerald-700')}>
                            {p.price < shown ? 'ขาดทุน' : 'กำไร'} {money(Math.abs(p.price - shown))}/{p.unit}
                          </span>
                        )}
                      </div>
                    </div>
                    {list.length > 0 && (
                      <Button type="button" variant="ghost" size="icon" title="ประวัติต้นทุน" aria-label={`ประวัติต้นทุน ${label}`} onClick={() => setHistoryOf(p)}>
                        <History className="h-4 w-4" />
                      </Button>
                    )}
                    <Input
                      value={draft}
                      onChange={(e) => setDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder={now ? costText(now.cost) : 'ต้นทุน'}
                      aria-label={`ต้นทุนใหม่ ${label}`}
                      aria-invalid={bad}
                      className={cn('w-24 shrink-0 text-right sm:w-28', bad ? 'border-red-400 bg-red-50' : draft.trim() && 'border-amber-400 bg-amber-50')}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <div className="sticky bottom-[76px] z-10 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-md md:bottom-3">
        <label className="flex items-center gap-2 text-sm">
          เริ่มใช้วันที่
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required className="w-40" />
        </label>
        <span className={cn('order-first w-full text-xs sm:order-none sm:w-auto sm:flex-1', invalid ? 'text-red-700' : 'text-muted-foreground')}>
          {invalid ? `มี ${int(invalid)} ช่องที่ไม่ใช่ตัวเลขที่ใช้ได้` : 'บิลก่อนวันที่นี้ใช้ต้นทุนเดิม'}
        </span>
        <Button type="submit" className="ml-auto" disabled={busy || !filled.length || invalid > 0}>
          บันทึก{filled.length ? ` ${int(filled.length)} รายการ` : ''}
        </Button>
      </div>

      <Dialog open={Boolean(historyOf)} onOpenChange={(o) => !o && setHistoryOf(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>ประวัติต้นทุน</DialogTitle>
            <DialogDescription>{[historyOf?.name, historyOf?.size].filter(Boolean).join(' ')}</DialogDescription>
          </DialogHeader>
          <ul className="max-h-[60vh] divide-y divide-border overflow-y-auto">
            {history.map((c) => (
              <li key={c.effective_from} className="flex items-center gap-2 py-2 text-sm">
                <div className="flex-1">
                  เริ่มใช้ {fullDay(c.effective_from)}
                  <div className="text-xs text-muted-foreground">โดย {nameOf(c.edited_by)}</div>
                </div>
                <b className="tabular-nums">{costText(c.cost)} ฿</b>
                <Button type="button" variant="ghost" size="icon" disabled={busy} className="text-red-600" aria-label={`ลบต้นทุนที่เริ่มใช้ ${fullDay(c.effective_from)}`} onClick={() => remove(c)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
            {!history.length && <li className="py-6 text-center text-sm text-muted-foreground">ไม่มีต้นทุนแล้ว</li>}
          </ul>
        </DialogContent>
      </Dialog>
    </form>
  );
}
