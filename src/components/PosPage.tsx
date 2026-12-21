import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, Eye, Maximize2, Minus, Plus, Printer, QrCode, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { int, money, r2, sortProducts } from '@/lib/format';
import { formatPromptPayId, generatePromptPayQrDataUrl } from '@/lib/promptpay';
import { buildReceipt } from '@/lib/slip';
import { cn } from '@/lib/utils';
import type { Product, Sale, SettingsMap } from '@/types';

interface PosPageProps {
  products: Product[];
  staffList: string[];
  settings: SettingsMap;
  readOnly: boolean;
  onRefresh: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

export function PosPage({
  products,
  staffList,
  settings,
  readOnly,
  onRefresh,
  onPreview,
}: PosPageProps) {
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [discount, setDiscount] = useState('');
  const [note, setNote] = useState('');
  const [payment, setPayment] = useState<'CASH' | 'TRANSFER'>('CASH');
  const [paid, setPaid] = useState('');
  const [staff, setStaff] = useState('');
  const [autoPrint, setAutoPrint] = useState(true);
  const [busy, setBusy] = useState(false);
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const paidRef = useRef<HTMLInputElement>(null);
  const scanBuf = useRef('');
  const scanTime = useRef(0);

  const activeProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter(
        (p) =>
          p.active === 1 &&
          (!q || `${p.name} ${p.size} ${p.barcode}`.toLowerCase().includes(q))
      )
      .sort(sortProducts);
  }, [products, search]);

  const cartLines = useMemo(() => {
    return Object.entries(cart)
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => {
        const p = products.find((x) => x.id === id);
        if (!p) return null;
        return { p, qty, subtotal: r2(p.price * qty) };
      })
      .filter(Boolean) as { p: Product; qty: number; subtotal: number }[];
  }, [cart, products]);

  const subtotal = r2(cartLines.reduce((s, l) => s + l.subtotal, 0));
  const discVal = r2(Math.max(0, Number(discount) || 0));
  const afterDisc = r2(Math.max(0, subtotal - discVal));
  const vatAdded = settings.vat_mode === 'EXCLUDED' ? r2(afterDisc * 0.07) : 0;
  const total = r2(afterDisc + vatAdded);
  const paidNum = payment === 'CASH' ? Number(paid) || 0 : total;
  const change = r2(paidNum - total);

  // สร้าง Dynamic PromptPay QR อัตโนมัติเมื่อเลือก "โอนเงิน" และมียอด > 0
  useEffect(() => {
    let active = true;
    if (payment === 'TRANSFER' && settings.promptpay_id && total > 0) {
      generatePromptPayQrDataUrl(settings.promptpay_id, total, 260)
        .then((url) => {
          if (active) setQrUrl(url);
        })
        .catch(() => {
          if (active) setQrUrl(null);
        });
    } else {
      setQrUrl(null);
    }
    return () => {
      active = false;
    };
  }, [payment, settings.promptpay_id, total]);

  const addToCart = useCallback((p: Product) => {
    if (p.stock_qty <= 0) {
      toast.error(`${p.name} สต๊อกหมด`);
      return;
    }
    setCart((prev) => {
      const nextQty = (prev[p.id] || 0) + 1;
      if (nextQty > p.stock_qty) {
        toast.error(`คงเหลือเพียง ${p.stock_qty} ${p.unit}`);
        return prev;
      }
      return { ...prev, [p.id]: nextQty };
    });
  }, []);

  const handleBarcodeLookup = useCallback(
    (code: string) => {
      const clean = code.trim().toLowerCase();
      if (!clean) return false;
      const exact = products.find(
        (p) => p.active === 1 && p.barcode && p.barcode.toLowerCase() === clean
      );
      if (exact) {
        addToCart(exact);
        toast.success(`เพิ่ม ${exact.name}${exact.size ? ` ${exact.size}` : ''} แล้ว`);
        return true;
      }
      return false;
    },
    [products, addToCart]
  );

  function setQty(p: Product, nextQty: number) {
    if (nextQty <= 0) {
      setCart((prev) => {
        const copy = { ...prev };
        delete copy[p.id];
        return copy;
      });
      return;
    }
    if (nextQty > p.stock_qty) {
      toast.error(`คงเหลือเพียง ${p.stock_qty} ${p.unit}`);
      return;
    }
    setCart((prev) => ({ ...prev, [p.id]: nextQty }));
  }

  const handleCheckout = useCallback(async () => {
    if (!cartLines.length) return;
    if (discVal > subtotal) {
      toast.error('ส่วนลดมากกว่ายอดสินค้าไม่ได้');
      return;
    }
    if (payment === 'CASH' && paidNum < total) {
      toast.error('รับเงินไม่พอ');
      return;
    }
    setBusy(true);
    try {
      const created = await api.createSale({
        items: cartLines.map((l) => ({ product_id: l.p.id, qty: l.qty })),
        payment,
        paid: paidNum,
        discount: discVal,
        note: note.trim(),
        staff,
      });
      setLastSale(created);
      setCart({});
      setDiscount('');
      setNote('');
      setPaid('');
      toast.success(`บันทึกบิล #${created.receipt_no} แล้ว`);
      onRefresh();
      if (autoPrint) {
        const html = buildReceipt(created, settings, false);
        if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
          onPreview({ title: `ใบเสร็จ #${created.receipt_no}`, html });
        } else {
          api.printHtml(html, `ใบเสร็จ #${created.receipt_no}`).catch(() => {});
        }
      }
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }, [cartLines, discVal, subtotal, payment, paidNum, total, note, staff, onRefresh, autoPrint, settings]);

  // คีย์ลัดหน้าร้าน + จับสัญญาณเครื่องสแกนบาร์โค้ดอัตโนมัติ (USB / Bluetooth HID)
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName || '';
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        setPayment((p) => (p === 'CASH' ? 'TRANSFER' : 'CASH'));
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        setPayment('CASH');
        setTimeout(() => {
          paidRef.current?.focus();
          paidRef.current?.select();
        }, 0);
        return;
      }
      if (e.key === 'F9' || ((e.ctrlKey || e.metaKey) && e.key === 'Enter')) {
        e.preventDefault();
        if (!busy && !readOnly && cartLines.length > 0) {
          handleCheckout();
        }
        return;
      }
      if (e.key === 'Escape') {
        if (search) {
          e.preventDefault();
          setSearch('');
        } else if (!inInput && cartLines.length > 0) {
          e.preventDefault();
          setCart({});
        }
        return;
      }

      // ถ้าไม่ได้พิมพ์อยู่ในช่อง input → จับข้อความที่เครื่องสแกนบาร์โค้ดส่งมาเร็วๆ (< 80ms)
      if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const now = Date.now();
        if (e.key === 'Enter') {
          if (scanBuf.current.length >= 3 && now - scanTime.current < 150) {
            e.preventDefault();
            const code = scanBuf.current;
            scanBuf.current = '';
            if (!handleBarcodeLookup(code)) {
              toast.error(`ไม่พบสินค้าบาร์โค้ด "${code}"`);
            }
          } else {
            scanBuf.current = '';
          }
        } else if (e.key.length === 1) {
          if (now - scanTime.current > 80) scanBuf.current = '';
          scanBuf.current += e.key;
          scanTime.current = now;
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, readOnly, cartLines.length, search, handleCheckout, handleBarcodeLookup]);

  return (
    <div className="grid grid-cols-1 gap-4 lg:h-[calc(100vh-2rem)] lg:grid-cols-12">
      {/* Left: Product Grid */}
      <div className="flex min-h-0 flex-col gap-3 lg:col-span-7 xl:col-span-8">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            ref={searchRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && search.trim()) {
                e.preventDefault();
                if (handleBarcodeLookup(search)) {
                  setSearch('');
                } else if (activeProducts.length === 1) {
                  addToCart(activeProducts[0]);
                  setSearch('');
                } else {
                  toast.error(`ไม่พบสินค้า "${search.trim()}"`);
                }
              }
            }}
            placeholder="ค้นหาสินค้า / ยิงบาร์โค้ด แล้วกด Enter (F2)"
            className="pl-9 pr-9"
          />
          <Barcode className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-muted-foreground/70" />
        </div>

        <div className="grid flex-1 auto-rows-max grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-3 xl:grid-cols-4">
          {activeProducts.map((p) => {
            const inCart = cart[p.id] || 0;
            const out = p.stock_qty <= 0;
            const low = !out && p.min_qty > 0 && p.stock_qty <= p.min_qty;
            return (
              <button
                key={p.id}
                onClick={() => addToCart(p)}
                disabled={out}
                className={cn(
                  'relative flex cursor-pointer flex-col justify-between rounded-xl border bg-card p-3 text-left shadow-xs transition-all hover:border-emerald-600 hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-45',
                  inCart > 0 && 'border-emerald-600 ring-1 ring-emerald-600/30'
                )}
              >
                {inCart > 0 && (
                  <span className="absolute right-2 top-2 rounded-full bg-emerald-700 px-2 py-0.5 text-xs font-bold text-white">
                    {inCart}
                  </span>
                )}
                <div>
                  <div className="pr-7 font-semibold leading-snug text-foreground">{p.name}</div>
                  {p.size && <div className="text-xs text-muted-foreground">เบอร์ {p.size}</div>}
                </div>
                <div className="mt-3 flex items-end justify-between gap-1">
                  <div className="text-base font-bold tabular-nums text-emerald-700">
                    {money(p.price)} ฿
                  </div>
                  <Badge variant={out ? 'void' : low ? 'warn' : 'off'}>
                    {int(p.stock_qty)} {p.unit}
                  </Badge>
                </div>
              </button>
            );
          })}
          {!activeProducts.length && (
            <div className="col-span-full py-12 text-center text-sm text-muted-foreground">
              ไม่พบสินค้า — ไปที่เมนู "สินค้า" เพื่อเพิ่มรายการ
            </div>
          )}
        </div>

        <div className="hidden flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground md:flex">
          <span>
            <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
              F2
            </kbd>{' '}
            ค้นหา / ยิงบาร์โค้ด
          </span>
          <span>
            <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
              F4
            </kbd>{' '}
            เงินสด/โอน
          </span>
          <span>
            <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
              F8
            </kbd>{' '}
            ช่องรับเงิน
          </span>
          <span>
            <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
              F9
            </kbd>{' '}
            ชำระเงิน
          </span>
          <span>
            <kbd className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground">
              Esc
            </kbd>{' '}
            ล้าง
          </span>
        </div>
      </div>

      {/* Right: Cart & Payment */}
      <Card className="flex min-h-0 flex-col p-4 lg:col-span-5 xl:col-span-4">
        <div className="flex items-center justify-between border-b border-border pb-2.5">
          <h2 className="text-base font-bold">ตะกร้าสินค้า</h2>
          {cartLines.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setCart({})}>
              <Trash2 className="h-3.5 w-3.5" />
              ล้าง
            </Button>
          )}
        </div>

        <div className="my-2.5 flex-1 space-y-2 overflow-y-auto pr-1">
          {cartLines.map(({ p, qty, subtotal: lineSub }) => (
            <div
              key={p.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-border bg-secondary/60 px-2.5 py-2"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">
                  {p.name} {p.size}
                </div>
                <div className="text-xs text-muted-foreground">
                  {money(p.price)} ฿ / {p.unit}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => setQty(p, qty - 1)}
                >
                  <Minus className="h-3 w-3" />
                </Button>
                <span className="w-7 text-center text-sm font-semibold tabular-nums">{qty}</span>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-7 w-7"
                  onClick={() => setQty(p, qty + 1)}
                >
                  <Plus className="h-3 w-3" />
                </Button>
              </div>
              <div className="w-20 text-right text-sm font-semibold tabular-nums">
                {money(lineSub)}
              </div>
            </div>
          ))}
          {!cartLines.length && (
            <div className="py-10 text-center text-sm text-muted-foreground">
              คลิกสินค้าด้านซ้ายเพื่อเพิ่มลงตะกร้า
            </div>
          )}
        </div>

        <div className="space-y-2.5 border-t border-border pt-3 text-sm">
          <div className="grid grid-cols-2 gap-2">
            <Input
              type="number"
              min={0}
              step="0.01"
              value={discount}
              onChange={(e) => setDiscount(e.target.value)}
              placeholder="ส่วนลด (฿)"
            />
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="หมายเหตุบิล"
            />
          </div>

          {staffList.length > 0 && (
            <Select value={staff} onChange={(e) => setStaff(e.target.value)} className="w-full">
              <option value="">-- พนักงาน (ไม่ระบุ) --</option>
              {staffList.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          )}

          <div className="rounded-lg bg-slate-900 p-3 text-white">
            {vatAdded > 0 && (
              <div className="mb-1 flex justify-between text-xs text-slate-300">
                <span>VAT 7%</span>
                <span>+{money(vatAdded)} ฿</span>
              </div>
            )}
            <div className="flex items-baseline justify-between">
              <span className="text-sm text-slate-300">ยอดสุทธิ</span>
              <span className="text-2xl font-bold tabular-nums text-emerald-400">
                {money(total)} ฿
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant={payment === 'CASH' ? 'default' : 'outline'}
              onClick={() => setPayment('CASH')}
            >
              เงินสด
            </Button>
            <Button
              type="button"
              variant={payment === 'TRANSFER' ? 'default' : 'outline'}
              onClick={() => setPayment('TRANSFER')}
            >
              โอนเงิน
            </Button>
          </div>

          {payment === 'CASH' && (
            <div className="space-y-1.5">
              <Input
                ref={paidRef}
                type="number"
                min={0}
                step="0.01"
                value={paid}
                onChange={(e) => setPaid(e.target.value)}
                placeholder="รับเงินมา (฿) (F8)"
                className="text-base font-semibold"
              />
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setPaid(String(total))}
                >
                  พอดี
                </Button>
                {[100, 500, 1000].map((v) => (
                  <Button
                    key={v}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setPaid(String(v))}
                  >
                    {v}
                  </Button>
                ))}
              </div>
              {paidNum >= total && total > 0 && (
                <div className="flex justify-between text-sm font-semibold text-emerald-700">
                  <span>เงินทอน</span>
                  <span>{money(change)} ฿</span>
                </div>
              )}
            </div>
          )}

          {payment === 'TRANSFER' && total > 0 && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5">
              {qrUrl ? (
                <div className="flex items-center gap-3">
                  <img
                    src={qrUrl}
                    alt="PromptPay QR"
                    className="h-20 w-20 shrink-0 rounded-md border border-border bg-white p-1"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-1 text-xs font-semibold text-emerald-800">
                      <QrCode className="h-3.5 w-3.5" />
                      พร้อมเพย์ล็อกยอด
                    </div>
                    <div className="text-base font-bold tabular-nums text-emerald-900">
                      {money(total)} ฿
                    </div>
                    <div className="truncate font-mono text-[11px] text-slate-600">
                      {formatPromptPayId(settings.promptpay_id)}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() => setQrOpen(true)}
                    >
                      <Maximize2 className="h-3 w-3" />
                      ขยายให้ลูกค้าสแกน
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-600">
                  ตั้งค่า <b>รหัสพร้อมเพย์</b> ในเมนู "ตั้งค่า" เพื่อแสดง QR ล็อกยอดโอนอัตโนมัติ
                </div>
              )}
            </div>
          )}

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-600">
            <Checkbox checked={autoPrint} onCheckedChange={(v) => setAutoPrint(Boolean(v))} />
            พิมพ์ใบเสร็จอัตโนมัติหลังขาย
          </label>

          <Button
            className="h-11 w-full bg-emerald-700 text-base font-semibold hover:bg-emerald-800"
            disabled={!cartLines.length || busy || readOnly}
            onClick={handleCheckout}
          >
            {busy ? 'กำลังบันทึก...' : 'ชำระเงิน / บันทึกบิล (F9)'}
          </Button>

          {lastSale && (
            <div className="flex items-center justify-between rounded-md bg-secondary px-2.5 py-1.5 text-xs">
              <span className="truncate text-muted-foreground">
                ล่าสุด: #{lastSale.receipt_no}
              </span>
              <div className="flex gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2"
                  onClick={() =>
                    onPreview({
                      title: `ใบเสร็จ #${lastSale.receipt_no}`,
                      html: buildReceipt(lastSale, settings, true),
                    })
                  }
                >
                  <Eye className="h-3 w-3" />
                  ดู
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2"
                  onClick={() =>
                    api
                      .printHtml(
                        buildReceipt(lastSale, settings, true),
                        `ใบเสร็จ #${lastSale.receipt_no}`
                      )
                      .catch(() => {})
                  }
                >
                  <Printer className="h-3 w-3" />
                  พิมพ์ซ้ำ
                </Button>
              </div>
            </div>
          )}
        </div>
      </Card>

      <Dialog open={qrOpen} onOpenChange={setQrOpen}>
        <DialogContent className="w-[min(360px,92vw)] text-center">
          <DialogHeader className="items-center pr-0">
            <DialogTitle>สแกนจ่ายพร้อมเพย์</DialogTitle>
          </DialogHeader>
          {qrUrl && (
            <div className="flex flex-col items-center gap-3">
              <div className="rounded-xl border border-border bg-white p-3 shadow-xs">
                <img src={qrUrl} alt="PromptPay QR" className="h-60 w-60" />
              </div>
              <div>
                <div className="text-sm text-muted-foreground">{settings.shop_name}</div>
                <div className="text-3xl font-bold tabular-nums text-emerald-700">
                  {money(total)} ฿
                </div>
                <div className="mt-0.5 font-mono text-xs text-muted-foreground">
                  พร้อมเพย์: {formatPromptPayId(settings.promptpay_id)}
                </div>
              </div>
              <div className="flex w-full gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setQrOpen(false)}>
                  ปิด
                </Button>
                <Button
                  className="flex-1 bg-emerald-700 hover:bg-emerald-800"
                  disabled={busy || readOnly}
                  onClick={() => {
                    setQrOpen(false);
                    handleCheckout();
                  }}
                >
                  ยืนยันรับโอนแล้ว
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
