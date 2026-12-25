import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Banknote,
  Barcode,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  Maximize2,
  Minus,
  Plus,
  Printer,
  QrCode,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { int, money, r2, sortProducts } from '@/lib/format';
import { formatPromptPayId, generatePromptPayQrDataUrl } from '@/lib/promptpay';
import { buildReceipt } from '@/lib/slip';
import { cn } from '@/lib/utils';
import type { Product, Sale, SettingsMap, Shift } from '@/types';

interface PosPageProps {
  products: Product[];
  categories: string[];
  staffList: string[];
  activeShift: Shift | null;
  settings: SettingsMap;
  readOnly: boolean;
  onRefresh: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

type StockFilter = 'all' | 'in' | 'low';

export function PosPage({
  products,
  categories: savedCategories,
  staffList,
  activeShift,
  settings,
  readOnly,
  onRefresh,
  onPreview,
}: PosPageProps) {
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<StockFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [discount, setDiscount] = useState('');
  const [note, setNote] = useState('');
  const [payment, setPayment] = useState<'CASH' | 'TRANSFER' | 'MIXED'>('CASH');
  const [paid, setPaid] = useState('');
  const [transferPaid, setTransferPaid] = useState('');
  const [staff, setStaff] = useState(activeShift?.staff || '');

  useEffect(() => {
    if (activeShift?.staff) {
      setStaff(activeShift.staff);
    }
  }, [activeShift?.id, activeShift?.staff]);
  const [autoPrint, setAutoPrint] = useState(settings.auto_print !== '0');
  const showQr = settings.show_qr !== '0';

  useEffect(() => {
    setAutoPrint(settings.auto_print !== '0');
  }, [settings.auto_print]);
  const [showExtras, setShowExtras] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const paidRef = useRef<HTMLInputElement>(null);
  const scanBuf = useRef('');
  const scanTime = useRef(0);

  const { categories, categoryCounts, hasUncategorized, activeCount } = useMemo(() => {
    const counts = new Map<string, number>();
    let uncat = 0;
    let totalActive = 0;
    for (const p of products) {
      if (p.active !== 1) continue;
      totalActive += 1;
      const c = (p.category || '').trim();
      if (c) {
        counts.set(c, (counts.get(c) || 0) + 1);
      } else {
        uncat += 1;
      }
    }
    const ordered = [
      ...new Set([
        ...savedCategories.map((c) => c.trim()).filter((c) => c && counts.has(c)),
        ...[...counts.keys()].sort((a, b) => a.localeCompare(b, 'th')),
      ]),
    ];
    return {
      categories: ordered,
      categoryCounts: counts,
      hasUncategorized: uncat > 0,
      activeCount: totalActive,
    };
  }, [products, savedCategories]);

  const effectiveCategory =
    categoryFilter === 'ALL' ||
    (categoryFilter === '__NONE__' && hasUncategorized) ||
    categories.includes(categoryFilter)
      ? categoryFilter
      : 'ALL';

  const activeProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => {
        if (p.active !== 1) return false;
        if (effectiveCategory === '__NONE__') {
          if ((p.category || '').trim() !== '') return false;
        } else if (effectiveCategory !== 'ALL') {
          if ((p.category || '').trim() !== effectiveCategory) return false;
        }
        if (stockFilter === 'in' && p.stock_qty <= 0) return false;
        if (stockFilter === 'low' && !(p.stock_qty > 0 && p.min_qty > 0 && p.stock_qty <= p.min_qty)) {
          return false;
        }
        return !q || `${p.name} ${p.size} ${p.barcode} ${p.category || ''}`.toLowerCase().includes(q);
      })
      .sort(sortProducts);
  }, [products, search, stockFilter, effectiveCategory]);

  const groupedByCategory = useMemo(() => {
    if (effectiveCategory !== 'ALL' || categories.length === 0) return null;
    const map = new Map<string, Product[]>();
    const uncat: Product[] = [];
    for (const p of activeProducts) {
      const c = (p.category || '').trim();
      if (c) {
        const arr = map.get(c);
        if (arr) arr.push(p);
        else map.set(c, [p]);
      } else {
        uncat.push(p);
      }
    }
    const groups: { name: string; items: Product[] }[] = [];
    for (const cat of categories) {
      const items = map.get(cat);
      if (items?.length) groups.push({ name: cat, items });
    }
    if (uncat.length) groups.push({ name: 'อื่นๆ', items: uncat });
    return groups;
  }, [activeProducts, categories, effectiveCategory]);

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

  const totalItems = cartLines.reduce((s, l) => s + l.qty, 0);
  const subtotal = r2(cartLines.reduce((s, l) => s + l.subtotal, 0));
  const discVal = r2(Math.max(0, Number(discount) || 0));
  const afterDisc = r2(Math.max(0, subtotal - discVal));
  const vatAdded = settings.vat_mode === 'EXCLUDED' ? r2(afterDisc * 0.07) : 0;
  const total = r2(afterDisc + vatAdded);
  const rawTransfer = transferPaid.trim() === '' ? null : r2(Math.max(0, Number(transferPaid) || 0));
  const rawCash = paid.trim() === '' ? null : r2(Math.max(0, Number(paid) || 0));
  const transferNum =
    payment === 'MIXED'
      ? rawTransfer ?? 0
      : payment === 'TRANSFER'
        ? total
        : 0;
  const cashNeeded = payment === 'MIXED' ? r2(Math.max(0, total - transferNum)) : total;
  const cashInputNum =
    payment === 'CASH'
      ? rawCash ?? 0
      : payment === 'MIXED'
        ? rawCash ?? 0
        : 0;
  const paidNum =
    payment === 'CASH'
      ? cashInputNum
      : payment === 'MIXED'
        ? r2(cashInputNum + transferNum)
        : total;
  const change = r2(paidNum - total);
  const qrAmount = payment === 'MIXED' ? transferNum : total;
  const mixedValid =
    total > 0 &&
    rawCash !== null &&
    rawTransfer !== null &&
    rawCash > 0 &&
    rawTransfer > 0 &&
    Math.abs(r2(rawCash + rawTransfer) - total) < 0.005;

  // ปิด Mobile Cart Sheet อัตโนมัติถ้าตะกร้าว่าง
  useEffect(() => {
    if (!cartLines.length && mobileCartOpen) {
      setMobileCartOpen(false);
    }
  }, [cartLines.length, mobileCartOpen]);

  // สร้าง Dynamic PromptPay QR อัตโนมัติเมื่อเปิดแสดง QR และเลือก "โอนเงิน" หรือ "ผสม" ที่มียอดโอน > 0
  useEffect(() => {
    let active = true;
    if (showQr && (payment === 'TRANSFER' || payment === 'MIXED') && settings.promptpay_id && qrAmount > 0) {
      generatePromptPayQrDataUrl(settings.promptpay_id, qrAmount, 260)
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
  }, [showQr, payment, settings.promptpay_id, qrAmount]);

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
    if (payment === 'TRANSFER' && !showQr && rawTransfer !== null && rawTransfer + 0.001 < total) {
      toast.error('ยอดโอนไม่พอ');
      return;
    }
    if (payment === 'MIXED' && !mixedValid) {
      toast.error('กรุณากรอกยอดเงินสดและเงินโอนให้รวมเท่ากับยอดสินค้า');
      return;
    }
    setBusy(true);
    try {
      const created = await api.createSale({
        items: cartLines.map((l) => ({ product_id: l.p.id, qty: l.qty })),
        payment,
        paid: paidNum,
        cash_amount: payment === 'MIXED' ? cashInputNum : undefined,
        transfer_amount: payment === 'MIXED' ? transferNum : undefined,
        discount: discVal,
        note: note.trim(),
        staff,
      });
      setLastSale(created);
      setCart({});
      setDiscount('');
      setNote('');
      setPaid('');
      setTransferPaid('');
      setMobileCartOpen(false);
      toast.success(`บันทึกบิล #${created.receipt_no} แล้ว`);
      onRefresh();
      if (autoPrint) {
        const html = buildReceipt(created, settings, false);
        if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
          onPreview({ title: `ใบเสร็จ #${created.receipt_no}`, html });
        } else {
          api
            .printHtml(html, `ใบเสร็จ #${created.receipt_no}`)
            .catch((err) => toast.error(String(err)));
        }
      }
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }, [
    cartLines,
    discVal,
    subtotal,
    payment,
    showQr,
    rawTransfer,
    mixedValid,
    paidNum,
    cashInputNum,
    transferNum,
    total,
    note,
    staff,
    onRefresh,
    autoPrint,
    settings,
    onPreview,
  ]);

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
        setPayment((p) => (p === 'CASH' ? 'TRANSFER' : p === 'TRANSFER' ? 'MIXED' : 'CASH'));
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
        if (mobileCartOpen) {
          e.preventDefault();
          setMobileCartOpen(false);
        } else if (search) {
          e.preventDefault();
          setSearch('');
        } else if (!inInput && cartLines.length > 0) {
          e.preventDefault();
          setCart({});
        }
        return;
      }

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
  }, [busy, readOnly, cartLines.length, search, mobileCartOpen, handleCheckout, handleBarcodeLookup]);

  const hasExtras = discVal > 0 || Boolean(note.trim()) || Boolean(staff);

  const renderCartContent = (isMobileSheet: boolean) => (
    <div className="flex h-full min-h-0 flex-col">
      {/* Cart Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-emerald-700" />
          <h2 className="text-base font-bold text-slate-900">ตะกร้าสินค้า</h2>
          {totalItems > 0 && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-800">
              {totalItems} ชิ้น
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {cartLines.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-xs text-slate-500 hover:text-red-600"
              onClick={() => setCart({})}
            >
              <Trash2 className="h-3.5 w-3.5" />
              ล้าง
            </Button>
          )}
          {isMobileSheet && (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={() => setMobileCartOpen(false)}
            >
              <X className="h-5 w-5" />
            </Button>
          )}
        </div>
      </div>

      {/* Cart Items List — generous scrollable area */}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2.5">
        {cartLines.map(({ p, qty, subtotal: lineSub }) => (
          <div
            key={p.id}
            className="flex items-center gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-slate-900">
                {p.name}
                {p.size ? ` · ${p.size}` : ''}
              </div>
              <div className="text-xs text-slate-500">
                {money(p.price)} ฿ / {p.unit}
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setQty(p, qty - 1)}
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 active:scale-95"
              >
                <Minus className="h-3.5 w-3.5" />
              </button>
              <span className="w-7 text-center text-sm font-bold tabular-nums">{qty}</span>
              <button
                type="button"
                onClick={() => setQty(p, qty + 1)}
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 active:scale-95"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="w-18 text-right text-sm font-bold tabular-nums text-slate-900">
              {money(lineSub)}
            </div>
          </div>
        ))}

        {!cartLines.length && (
          <div className="flex h-full min-h-[160px] flex-col items-center justify-center gap-2 text-center text-slate-400">
            <ShoppingBag className="h-10 w-10 stroke-[1.5] opacity-40" />
            <div className="text-sm font-medium">ยังไม่มีสินค้าในตะกร้า</div>
            <div className="text-xs">แตะที่สินค้าด้านซ้าย หรือยิงบาร์โค้ดเพื่อเพิ่ม</div>
          </div>
        )}
      </div>

      {/* Collapsible Extras (Discount / Note / Staff) */}
      <div className="shrink-0 border-t border-slate-200 bg-slate-50/60 px-3 py-2">
        <button
          type="button"
          onClick={() => setShowExtras((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-between text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          <span className="inline-flex items-center gap-1.5">
            <SlidersHorizontal className="h-3.5 w-3.5" />
            ส่วนลด / หมายเหตุ{staffList.length > 0 ? ' / พนักงาน' : ''}
            {hasExtras && (
              <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                {discVal > 0 ? `ลด ${money(discVal)}฿` : 'กำหนดแล้ว'}
              </span>
            )}
          </span>
          {showExtras ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>

        {showExtras && (
          <div className="mt-2 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <Input
                type="number"
                min={0}
                step="0.01"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
                placeholder="ส่วนลด (฿)"
                className="h-9 bg-white text-sm"
              />
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="หมายเหตุบิล"
                className="h-9 bg-white text-sm"
              />
            </div>
            {staffList.length > 0 && (
              <Select
                value={staff}
                onChange={(e) => setStaff(e.target.value)}
                className="h-9 w-full bg-white text-sm"
              >
                <option value="">-- พนักงาน (ไม่ระบุ) --</option>
                {staffList.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            )}
          </div>
        )}
      </div>

      {/* Payment Footer */}
      <div className="shrink-0 space-y-2.5 border-t border-slate-200 bg-white px-3.5 py-3">
        {/* Total Banner */}
        <div className="flex items-center justify-between rounded-xl bg-slate-900 px-3.5 py-2.5 text-white">
          <div>
            <div className="text-xs text-slate-400">ยอดสุทธิ</div>
            {(discVal > 0 || vatAdded > 0) && (
              <div className="text-[11px] text-slate-400">
                {discVal > 0 && `ลด -${money(discVal)} `}
                {vatAdded > 0 && `VAT +${money(vatAdded)}`}
              </div>
            )}
          </div>
          <div className="text-2xl font-bold tabular-nums text-emerald-400">
            {money(total)} <span className="text-sm font-medium text-emerald-300">฿</span>
          </div>
        </div>

        {/* Payment Method Segmented Toggle */}
        <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setPayment('CASH')}
            className={cn(
              'flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg text-xs font-semibold transition-all sm:text-sm',
              payment === 'CASH'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-500 hover:text-slate-900'
            )}
          >
            <Banknote className="h-4 w-4 text-emerald-600" />
            เงินสด
          </button>
          <button
            type="button"
            onClick={() => setPayment('TRANSFER')}
            className={cn(
              'flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg text-xs font-semibold transition-all sm:text-sm',
              payment === 'TRANSFER'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-500 hover:text-slate-900'
            )}
          >
            <QrCode className="h-4 w-4 text-blue-600" />
            โอน / QR
          </button>
          <button
            type="button"
            onClick={() => {
              setPayment('MIXED');
              setPaid('');
            }}
            className={cn(
              'flex h-9 cursor-pointer items-center justify-center gap-1 rounded-lg text-xs font-semibold transition-all sm:text-sm',
              payment === 'MIXED'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-500 hover:text-slate-900'
            )}
          >
            <ArrowLeftRight className="h-4 w-4 text-violet-600" />
            ผสม
          </button>
        </div>

        {/* Mixed Payment (Cash + Transfer) */}
        {payment === 'MIXED' && (
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5">
            <div className="grid grid-cols-2 gap-2">
              <label className="grid gap-1 text-[11px] font-semibold text-emerald-700">
                <span className="inline-flex items-center gap-1">
                  <Banknote className="h-3.5 w-3.5 text-emerald-600" />
                  รับเงินสด (฿)
                </span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={paid}
                  onChange={(e) => setPaid(e.target.value)}
                  placeholder={rawTransfer !== null && cashNeeded > 0 ? `พอดี ${money(cashNeeded)}` : 'เช่น 20'}
                  className="h-9 bg-white text-sm font-bold tabular-nums"
                />
              </label>
              <label className="grid gap-1 text-[11px] font-semibold text-blue-700">
                <span className="inline-flex items-center gap-1">
                  <QrCode className="h-3.5 w-3.5 text-blue-600" />
                  รับเงินโอน (฿)
                </span>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={transferPaid}
                  onChange={(e) => setTransferPaid(e.target.value)}
                  placeholder={rawCash !== null && transferNum > 0 ? `พอดี ${money(transferNum)}` : 'เช่น 20'}
                  className="h-9 bg-white text-sm font-bold tabular-nums"
                />
              </label>
            </div>
            {total > 0 && (
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-600">
                  รวม{' '}
                  <b className="tabular-nums text-slate-900">
                    {money(r2((rawCash ?? 0) + (rawTransfer ?? 0)))}
                  </b>{' '}
                  / {money(total)} ฿
                </span>
                {mixedValid ? (
                  <span className="rounded bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                    ครบยอดพอดี
                  </span>
                ) : r2((rawCash ?? 0) + (rawTransfer ?? 0)) < total ? (
                  <span className="font-semibold text-red-600">
                    ขาดอีก {money(r2(total - ((rawCash ?? 0) + (rawTransfer ?? 0))))} ฿
                  </span>
                ) : (
                  <span className="font-semibold text-red-600">
                    เกิน {money(r2((rawCash ?? 0) + (rawTransfer ?? 0) - total))} ฿
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        {/* Cash Input + Quick Cash Chips */}
        {payment === 'CASH' && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Input
                ref={paidRef}
                type="number"
                inputMode="decimal"
                min={0}
                step="0.01"
                value={paid}
                onChange={(e) => setPaid(e.target.value)}
                placeholder="รับเงินมา (฿)"
                className="h-10 flex-1 text-base font-bold tabular-nums"
              />
              {paidNum >= total && total > 0 && (
                <div className="shrink-0 rounded-lg bg-emerald-50 px-2.5 py-1.5 text-right">
                  <div className="text-[10px] leading-none text-emerald-700">เงินทอน</div>
                  <div className="text-sm font-bold tabular-nums text-emerald-800">
                    {money(change)} ฿
                  </div>
                </div>
              )}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              <button
                type="button"
                onClick={() => setPaid(String(total))}
                className="h-8 cursor-pointer rounded-lg border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 active:scale-95"
              >
                พอดี
              </button>
              {[100, 500, 1000].map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setPaid(String(v))}
                  className="h-8 cursor-pointer rounded-lg border border-slate-200 bg-white text-xs font-semibold tabular-nums text-slate-700 hover:bg-slate-100 active:scale-95"
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Transfer Amount Input (when QR is disabled) */}
        {payment === 'TRANSFER' && !showQr && (
          <div className="space-y-1.5 rounded-xl border border-blue-200/80 bg-blue-50/50 p-2.5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={transferPaid}
                  onChange={(e) => setTransferPaid(e.target.value)}
                  placeholder={total > 0 ? `ยอดโอน (พอดี ${money(total)} ฿)` : 'ยอดโอน (฿)'}
                  className="h-10 bg-white text-base font-bold tabular-nums"
                />
              </div>
              <button
                type="button"
                onClick={() => setTransferPaid(total > 0 ? String(total) : '')}
                className="h-10 shrink-0 cursor-pointer rounded-lg border border-blue-200 bg-white px-3 text-xs font-semibold text-blue-700 hover:bg-blue-50 active:scale-95"
              >
                พอดี
              </button>
            </div>
            {rawTransfer !== null && total > 0 && rawTransfer + 0.001 < total && (
              <div className="text-xs font-semibold text-red-600">
                ยอดโอนขาดอีก {money(r2(total - rawTransfer))} ฿
              </div>
            )}
            {rawTransfer !== null && total > 0 && rawTransfer > total + 0.001 && (
              <div className="text-xs font-semibold text-emerald-700">
                โอนเกิน {money(r2(rawTransfer - total))} ฿
              </div>
            )}
          </div>
        )}

        {/* PromptPay QR Strip */}
        {showQr && (payment === 'TRANSFER' || payment === 'MIXED') && qrAmount > 0 && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5">
            {qrUrl ? (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setQrOpen(true)}
                  className="shrink-0 cursor-pointer rounded-lg border border-emerald-200 bg-white p-1 transition-transform hover:scale-105"
                  title="คลิกเพื่อขยาย QR"
                >
                  <img src={qrUrl} alt="PromptPay QR" className="h-16 w-16" />
                </button>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-emerald-800">
                    พร้อมเพย์ล็อกยอด {money(qrAmount)} ฿
                  </div>
                  <div className="truncate font-mono text-[11px] text-slate-600">
                    {formatPromptPayId(settings.promptpay_id)}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-1.5 h-7 bg-white px-2.5 text-xs"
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

        {/* Checkout CTA */}
        <Button
          className="h-12 w-full rounded-xl bg-emerald-600 text-base font-bold text-white shadow-sm hover:bg-emerald-700 active:scale-[0.99]"
          disabled={!cartLines.length || busy || readOnly || (payment === 'MIXED' && !mixedValid)}
          onClick={handleCheckout}
        >
          {busy
            ? 'กำลังบันทึก...'
            : cartLines.length
              ? `ชำระเงิน · ${money(total)} ฿`
              : 'เลือกสินค้าเพื่อเริ่มขาย'}
        </Button>

        {/* Auto-print + Last Sale Reprint */}
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <Checkbox
              checked={autoPrint}
              onCheckedChange={(v) => {
                const next = Boolean(v);
                setAutoPrint(next);
                api.saveSettings({ auto_print: next ? '1' : '0' }).catch(() => {});
              }}
            />
            <span>พิมพ์สลิปอัตโนมัติ</span>
          </label>
          {lastSale && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  onPreview({
                    title: `ใบเสร็จ #${lastSale.receipt_no}`,
                    html: buildReceipt(lastSale, settings, true),
                  })
                }
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 hover:bg-slate-100 hover:text-slate-900"
              >
                <Eye className="h-3 w-3" />#{lastSale.receipt_no}
              </button>
              <button
                type="button"
                onClick={() =>
                  api
                    .printHtml(
                      buildReceipt(lastSale, settings, true),
                      `ใบเสร็จ #${lastSale.receipt_no}`
                    )
                    .catch((err) => toast.error(String(err)))
                }
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 hover:bg-slate-100 hover:text-slate-900"
                title="พิมพ์ซ้ำ"
              >
                <Printer className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 lg:flex-row lg:gap-4">
      {/* Left: Product Catalog */}
      <div className="flex min-h-0 flex-1 flex-col gap-2.5">
        {/* Search & Filter Row */}
        <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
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
              placeholder="ค้นหาสินค้า / ยิงบาร์โค้ด (F2)"
              className="h-11 rounded-xl border-slate-200 bg-white pl-10 pr-10 text-sm shadow-2xs"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <Barcode className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {(
              [
                ['all', 'ทั้งหมด'],
                ['in', 'พร้อมขาย'],
                ['low', 'ใกล้หมด'],
              ] as [StockFilter, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setStockFilter(id)}
                className={cn(
                  'h-9 cursor-pointer rounded-xl px-3 text-xs font-semibold transition-colors',
                  stockFilter === id
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Category Tabs */}
        {categories.length > 0 && (
          <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setCategoryFilter('ALL')}
              className={cn(
                'shrink-0 cursor-pointer rounded-full px-3 py-1.5 text-xs font-semibold transition-colors',
                effectiveCategory === 'ALL'
                  ? 'bg-emerald-600 text-white shadow-2xs'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
              )}
            >
              ทั้งหมด ({activeCount})
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={cn(
                  'shrink-0 cursor-pointer rounded-full px-3 py-1.5 text-xs font-semibold transition-colors',
                  effectiveCategory === cat
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                )}
              >
                {cat} ({categoryCounts.get(cat) || 0})
              </button>
            ))}
            {hasUncategorized && (
              <button
                type="button"
                onClick={() => setCategoryFilter('__NONE__')}
                className={cn(
                  'shrink-0 cursor-pointer rounded-full px-3 py-1.5 text-xs font-semibold transition-colors',
                  effectiveCategory === '__NONE__'
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-100'
                )}
              >
                อื่นๆ
              </button>
            )}
          </div>
        )}

        {/* Product Grid */}
        {(() => {
          const renderCard = (p: Product) => {
            const inCart = cart[p.id] || 0;
            const out = p.stock_qty <= 0;
            const low = !out && p.min_qty > 0 && p.stock_qty <= p.min_qty;
            return (
              <div
                key={p.id}
                onClick={() => !out && addToCart(p)}
                role="button"
                tabIndex={out ? -1 : 0}
                onKeyDown={(e) => {
                  if (!out && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    addToCart(p);
                  }
                }}
                className={cn(
                  'group relative flex min-h-[112px] select-none flex-col justify-between rounded-2xl border bg-white p-3 text-left shadow-2xs transition-all',
                  out
                    ? 'cursor-not-allowed border-slate-200/70 opacity-45'
                    : 'cursor-pointer border-slate-200/90 hover:border-emerald-500 hover:shadow-sm active:scale-[0.97]',
                  inCart > 0 && 'border-emerald-600 bg-emerald-50/30 ring-1 ring-emerald-600/25'
                )}
              >
                {inCart > 0 && (
                  <div
                    className="absolute right-2 top-2 z-10 flex items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => setQty(p, inCart - 1)}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-white text-emerald-700 shadow-xs ring-1 ring-emerald-200 hover:bg-emerald-50 active:scale-90"
                      aria-label="ลดจำนวน"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="flex h-6 min-w-6 items-center justify-center rounded-full bg-emerald-600 px-1.5 text-xs font-bold tabular-nums text-white shadow-xs">
                      {inCart}
                    </span>
                  </div>
                )}

                {p.image && (
                  <img
                    src={p.image}
                    alt={p.name}
                    loading="lazy"
                    className="mb-2 aspect-[3/2] w-full rounded-xl bg-slate-50 object-cover"
                  />
                )}

                <div className={cn(inCart > 0 && !p.image && 'pr-14')}>
                  <div className="line-clamp-2 text-[15px] font-semibold leading-snug text-slate-900">
                    {p.name}
                  </div>
                  {p.size && <div className="mt-0.5 text-xs text-slate-500">เบอร์ {p.size}</div>}
                </div>

                <div className="mt-3 flex items-end justify-between gap-1">
                  <div className="text-base font-extrabold tabular-nums text-emerald-700">
                    {money(p.price)}
                    <span className="ml-0.5 text-xs font-medium">฿</span>
                  </div>
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums',
                      out
                        ? 'bg-red-100 text-red-700'
                        : low
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-slate-100 text-slate-600'
                    )}
                  >
                    {int(p.stock_qty)} {p.unit}
                  </span>
                </div>
              </div>
            );
          };

          if (groupedByCategory) {
            return (
              <div
                className={cn(
                  'min-h-0 flex-1 space-y-4 overflow-y-auto pr-0.5',
                  cartLines.length > 0 && 'pb-20 lg:pb-0'
                )}
              >
                {groupedByCategory.map((group) => (
                  <section key={group.name} className="space-y-2">
                    <div className="flex items-center gap-2 pt-0.5">
                      <span className="text-xs font-bold text-slate-700">{group.name}</span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium tabular-nums text-slate-500">
                        {group.items.length}
                      </span>
                      <div className="h-px flex-1 bg-slate-200" />
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
                      {group.items.map(renderCard)}
                    </div>
                  </section>
                ))}
                {!groupedByCategory.length && (
                  <div className="py-16 text-center text-sm text-slate-400">
                    ไม่พบสินค้า — ไปที่เมนู &quot;สินค้า&quot; เพื่อเพิ่มรายการ
                  </div>
                )}
              </div>
            );
          }

          return (
            <div
              className={cn(
                'grid min-h-0 flex-1 auto-rows-max grid-cols-2 gap-2.5 overflow-y-auto pr-0.5 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5',
                cartLines.length > 0 && 'pb-20 lg:pb-0'
              )}
            >
              {activeProducts.map(renderCard)}

              {!activeProducts.length && (
                <div className="col-span-full py-16 text-center text-sm text-slate-400">
                  ไม่พบสินค้า — ไปที่เมนู &quot;สินค้า&quot; เพื่อเพิ่มรายการ
                </div>
              )}
            </div>
          );
        })()}

        {/* Desktop Keyboard Shortcuts Bar */}
        <div className="hidden shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-slate-200/80 bg-white px-3 py-1.5 text-[11px] text-slate-500 lg:flex">
          <span>
            <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold text-slate-700">
              F2
            </kbd>{' '}
            ค้นหา/บาร์โค้ด
          </span>
          <span>
            <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold text-slate-700">
              F4
            </kbd>{' '}
            เงินสด/โอน
          </span>
          <span>
            <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold text-slate-700">
              F8
            </kbd>{' '}
            ช่องรับเงิน
          </span>
          <span>
            <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold text-slate-700">
              F9
            </kbd>{' '}
            ชำระเงิน
          </span>
          <span>
            <kbd className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-semibold text-slate-700">
              Esc
            </kbd>{' '}
            ล้าง
          </span>
        </div>
      </div>

      {/* Desktop Right Cart Panel (>= lg) */}
      <div className="hidden h-full min-h-0 w-[360px] shrink-0 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs lg:flex xl:w-[390px]">
        {renderCartContent(false)}
      </div>

      {/* Mobile Floating Cart Bar (< lg) */}
      {cartLines.length > 0 && !mobileCartOpen && (
        <button
          type="button"
          onClick={() => setMobileCartOpen(true)}
          className="fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 flex h-14 cursor-pointer items-center justify-between rounded-2xl bg-emerald-600 px-4 text-white shadow-lg shadow-emerald-900/20 transition-transform active:scale-[0.98] md:bottom-4 md:left-[88px] lg:hidden"
        >
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-white/20 px-2 text-xs font-bold tabular-nums">
              {totalItems}
            </span>
            <div className="text-left">
              <div className="text-xs text-emerald-100">ตะกร้าสินค้า</div>
              <div className="text-base font-extrabold leading-tight tabular-nums">
                {money(total)} ฿
              </div>
            </div>
          </div>
          <div className="inline-flex items-center gap-1 rounded-xl bg-white/15 px-3 py-1.5 text-sm font-bold">
            ชำระเงิน
            <ChevronRight className="h-4 w-4" />
          </div>
        </button>
      )}

      {/* Mobile Full-Height Checkout Drawer (< lg) */}
      {mobileCartOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:hidden">
          {renderCartContent(true)}
        </div>
      )}

      {/* Enlarged PromptPay QR Modal */}
      <Dialog open={qrOpen} onOpenChange={setQrOpen}>
        <DialogContent className="w-[min(360px,94vw)] overflow-hidden p-0 text-center">
          <DialogHeader className="sr-only">
            <DialogTitle>สแกน QR เพื่อโอนเข้าบัญชี</DialogTitle>
          </DialogHeader>
          {qrUrl && (
            <div className="flex flex-col bg-white">
              {/* Top THAI QR PAYMENT Header */}
              <div className="flex items-center justify-center gap-3 bg-[#103866] px-5 py-3 text-white">
                <img
                  src="/thai-qr-center.png"
                  alt="THAI QR"
                  className="h-14 w-14 shrink-0 rounded-xl bg-white p-1 object-contain"
                />
                <div className="text-left leading-none">
                  <div className="text-xl font-extrabold tracking-wider">THAI QR</div>
                  <div className="mt-1 text-sm font-semibold tracking-[0.16em] text-white/95">
                    PAYMENT
                  </div>
                </div>
              </div>

              {/* Card Body */}
              <div className="flex flex-col items-center px-5 pb-4 pt-4">
                <img
                  src="/promptpay-banner.png"
                  alt="PromptPay"
                  className="mb-2.5 h-16 w-auto max-w-[224px] object-contain"
                />

                <img src={qrUrl} alt="PromptPay QR" className="h-56 w-56" />

                <div className="mt-2.5 text-sm font-semibold text-[#16A085]">
                  สแกน QR เพื่อโอนเข้าบัญชี
                </div>
                <div className="mt-1 text-base font-bold text-slate-900">
                  ชื่อ: {settings.shop_name}
                </div>
                <div className="mt-0.5 font-mono text-sm text-slate-600">
                  พร้อมเพย์: {formatPromptPayId(settings.promptpay_id)}
                </div>
                <div className="mt-1.5 text-2xl font-extrabold tabular-nums text-[#0D3B66]">
                  {money(qrAmount)} ฿
                </div>
              </div>

              {/* Footer Strip */}
              <div className="border-t-2 border-[#16A085] bg-slate-50/70 px-4 py-2.5 text-xs text-slate-500">
                Accepts all banks | รับเงินได้จากทุกธนาคาร
              </div>

              {/* Action Buttons */}
              <div className="flex gap-2 border-t border-slate-200 bg-white p-3">
                <Button variant="outline" className="flex-1" onClick={() => setQrOpen(false)}>
                  ปิด
                </Button>
                <Button
                  className="flex-1 bg-emerald-600 hover:bg-emerald-700"
                  disabled={busy || readOnly || (payment === 'MIXED' && !mixedValid)}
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
