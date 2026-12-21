import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeftRight, Clock, History, Printer, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { int, money, r2 } from '@/lib/format';
import { buildShiftReport } from '@/lib/slip';
import { cn } from '@/lib/utils';
import type { SettingsMap, Shift } from '@/types';

interface ShiftModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeShift: Shift | null;
  staffList: string[];
  loggedInUser: string;
  settings: SettingsMap;
  readOnly: boolean;
  onChanged: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

export function ShiftModal({
  open,
  onOpenChange,
  activeShift,
  staffList,
  loggedInUser,
  settings,
  readOnly,
  onChanged,
  onPreview,
}: ShiftModalProps) {
  const [tab, setTab] = useState<'current' | 'history'>('current');
  const [history, setHistory] = useState<Shift[]>([]);
  const [busy, setBusy] = useState(false);

  // Open shift form
  const [openStaff, setOpenStaff] = useState('');
  const [openingCash, setOpeningCash] = useState('0');
  const [openNote, setOpenNote] = useState('');

  // Close shift form
  const [actualCash, setActualCash] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [editOpeningCash, setEditOpeningCash] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab('current');
    setOpenStaff((cur) => cur || staffList[0] || loggedInUser || '');
    setOpeningCash('0');
    setOpenNote('');
    setActualCash('');
    setCloseNote('');
    setEditOpeningCash(activeShift ? String(activeShift.opening_cash) : '0');
    api.listShifts(30).then(setHistory).catch(() => {});
  }, [open, staffList, loggedInUser, activeShift]);

  async function handleSaveOpeningCash() {
    if (!activeShift) return;
    const cash = Number(editOpeningCash || 0);
    if (!Number.isFinite(cash) || cash < 0) {
      toast.error('เงินทอนตั้งต้นต้องไม่ติดลบ');
      return;
    }
    setBusy(true);
    try {
      await api.updateShiftOpeningCash(activeShift.id, r2(cash));
      toast.success('อัปเดตเงินทอนตั้งต้นแล้ว');
      onChanged();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenShift(e: FormEvent) {
    e.preventDefault();
    const staff = openStaff.trim();
    if (!staff) {
      toast.error('กรุณาระบุชื่อพนักงานเปิดกะ');
      return;
    }
    const cash = Number(openingCash || 0);
    if (!Number.isFinite(cash) || cash < 0) {
      toast.error('เงินทอนตั้งต้นต้องไม่ติดลบ');
      return;
    }
    setBusy(true);
    try {
      const sh = await api.openShift({
        staff,
        opening_cash: r2(cash),
        note: openNote.trim(),
      });
      toast.success(`เปิดกะของ ${sh.staff} เรียบร้อยแล้ว`);
      onChanged();
      onOpenChange(false);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseShift(opts: { print?: boolean; handover?: boolean }) {
    if (!activeShift) return;
    if (actualCash.trim() === '') {
      toast.error('กรุณากรอกยอดเงินสดที่นับได้จริงในลิ้นชัก');
      return;
    }
    const counted = Number(actualCash);
    if (!Number.isFinite(counted) || counted < 0) {
      toast.error('ยอดเงินสดที่นับได้ต้องไม่ติดลบ');
      return;
    }
    setBusy(true);
    try {
      const closed = await api.closeShift({
        shift_id: activeShift.id,
        actual_cash: r2(counted),
        note: closeNote.trim(),
      });
      toast.success(`ปิดกะของ ${closed.staff} แล้ว (ระบบกำลังซิงค์ยอดให้เจ้าของร้าน)`);
      if (opts.print) {
        const html = buildShiftReport(closed, settings);
        api.printHtml(html, `สรุปกะ ${closed.staff}`).catch(() => {
          onPreview({ title: `สรุปกะ ${closed.staff}`, html });
        });
      }
      onChanged();
      api.listShifts(30).then(setHistory).catch(() => {});
      if (opts.handover) {
        // เตรียมฟอร์มเปิดกะให้พนักงานคนถัดไปทันที โดยใช้ยอดเงินที่นับได้เป็นเงินตั้งต้นแนะนำ
        setOpenStaff('');
        setOpeningCash(String(r2(counted)));
        setOpenNote(`รับช่วงต่อจาก ${closed.staff}`);
        setActualCash('');
        setCloseNote('');
      } else {
        onOpenChange(false);
      }
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  const expectedCash = activeShift ? r2(activeShift.expected_cash) : 0;
  const countedNum = actualCash.trim() === '' ? null : Number(actualCash);
  const previewDiff =
    countedNum != null && Number.isFinite(countedNum) ? r2(countedNum - expectedCash) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="h-5 w-5 text-emerald-700" />
            จัดการกะพนักงาน / เปลี่ยนกะ
          </DialogTitle>
          <DialogDescription>
            เปิดกะก่อนเริ่มขาย และปิดกะเพื่อสรุปยอดส่งให้เจ้าของร้านดูบนเว็บแบบอัตโนมัติ
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-1.5 border-b border-border pb-2">
          <Button
            type="button"
            size="sm"
            variant={tab === 'current' ? 'default' : 'outline'}
            onClick={() => setTab('current')}
          >
            <Clock className="h-3.5 w-3.5" />
            {activeShift ? 'กะปัจจุบัน (เปิดอยู่)' : 'เปิดกะใหม่'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={tab === 'history' ? 'default' : 'outline'}
            onClick={() => {
              setTab('history');
              api.listShifts(30).then(setHistory).catch(() => {});
            }}
          >
            <History className="h-3.5 w-3.5" />
            ประวัติกะ ({history.length})
          </Button>
        </div>

        {tab === 'current' ? (
          activeShift ? (
            <div className="space-y-4">
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs text-emerald-800">พนักงานประจำกะนี้</div>
                    <div className="text-lg font-bold text-emerald-950">{activeShift.staff}</div>
                  </div>
                  <div className="text-right text-xs text-emerald-900">
                    <Badge variant="ok">กำลังเปิดกะ</Badge>
                    <div className="mt-1">เปิดเมื่อ {activeShift.opened_at}</div>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div className="rounded-lg bg-white p-2 shadow-xs">
                    <div className="text-muted-foreground">ยอดขายรวม</div>
                    <div className="text-sm font-bold">{money(activeShift.total_sales)}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {int(activeShift.bill_count)} บิล
                      {activeShift.void_count > 0 ? ` · ยกเลิก ${activeShift.void_count}` : ''}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white p-2 shadow-xs">
                    <div className="text-muted-foreground">ขายเงินสด</div>
                    <div className="text-sm font-bold text-emerald-700">
                      {money(activeShift.cash_sales)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white p-2 shadow-xs">
                    <div className="text-muted-foreground">ขายโอนเงิน</div>
                    <div className="text-sm font-bold text-sky-700">
                      {money(activeShift.transfer_sales)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white p-2 shadow-xs">
                    <div className="text-muted-foreground">เงินสดที่ควรมี</div>
                    <div className="text-sm font-bold">{money(expectedCash)}</div>
                    <div className="text-[11px] text-muted-foreground">
                      ตั้งต้น {money(activeShift.opening_cash)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid gap-3">
                <div className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-secondary/40 p-2.5">
                  <label className="grid flex-1 gap-1 text-xs font-medium text-slate-700">
                    เงินทอนตั้งต้นในลิ้นชัก (แก้ไขได้ระหว่างกะ)
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editOpeningCash}
                      onChange={(e) => setEditOpeningCash(e.target.value)}
                      disabled={readOnly || busy}
                    />
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={
                      readOnly ||
                      busy ||
                      Number(editOpeningCash || 0) === activeShift.opening_cash
                    }
                    onClick={handleSaveOpeningCash}
                  >
                    บันทึกเงินตั้งต้น
                  </Button>
                </div>

                <label className="grid gap-1 text-xs font-medium text-slate-700">
                  ยอดเงินสดที่นับได้จริงในลิ้นชัก (บาท)
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={actualCash}
                    onChange={(e) => setActualCash(e.target.value)}
                    placeholder={`ยอดที่ควรมี ${money(expectedCash)}`}
                    disabled={readOnly || busy}
                    autoFocus
                  />
                </label>

                {previewDiff !== null && (
                  <div
                    className={cn(
                      'flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium',
                      previewDiff === 0
                        ? 'bg-emerald-50 text-emerald-800'
                        : previewDiff > 0
                          ? 'bg-sky-50 text-sky-800'
                          : 'bg-red-50 text-red-800'
                    )}
                  >
                    <span>ส่วนต่างเงินสด (นับจริง - ควรมี)</span>
                    <span className="font-bold">
                      {previewDiff === 0
                        ? 'ตรงยอด (0.00)'
                        : `${previewDiff > 0 ? '+' : ''}${money(previewDiff)} (${previewDiff > 0 ? 'เกิน' : 'ขาด'})`}
                    </span>
                  </div>
                )}

                <label className="grid gap-1 text-xs font-medium text-slate-700">
                  หมายเหตุปิดกะ (ไม่บังคับ)
                  <Input
                    value={closeNote}
                    onChange={(e) => setCloseNote(e.target.value)}
                    placeholder="เช่น ส่งมอบเงินทอนให้กะบ่ายครบถ้วน"
                    disabled={readOnly || busy}
                  />
                </label>

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={readOnly || busy}
                    onClick={() => handleCloseShift({ print: false, handover: false })}
                  >
                    ปิดกะอย่างเดียว
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={readOnly || busy}
                    onClick={() => handleCloseShift({ print: true, handover: false })}
                  >
                    <Printer className="h-4 w-4" />
                    ปิดกะ + พิมพ์สลิป
                  </Button>
                  <Button
                    type="button"
                    disabled={readOnly || busy}
                    onClick={() => handleCloseShift({ print: true, handover: true })}
                  >
                    <ArrowLeftRight className="h-4 w-4" />
                    ปิดกะ & เปลี่ยนกะคนถัดไป
                  </Button>
                </div>
              </div>
            </div>
          ) : (
            <form onSubmit={handleOpenShift} className="grid gap-3">
              <div className="grid gap-1.5">
                <label className="text-xs font-medium text-slate-700">ชื่อพนักงานเปิดกะ</label>
                {staffList.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {staffList.map((name) => (
                      <Button
                        key={name}
                        type="button"
                        size="sm"
                        variant={openStaff === name ? 'default' : 'outline'}
                        onClick={() => setOpenStaff(name)}
                      >
                        {name}
                      </Button>
                    ))}
                  </div>
                )}
                <Input
                  value={openStaff}
                  onChange={(e) => setOpenStaff(e.target.value)}
                  placeholder="พิมพ์หรือเลือกชื่อพนักงาน"
                  disabled={readOnly || busy}
                  required
                />
              </div>

              <label className="grid gap-1 text-xs font-medium text-slate-700">
                เงินทอนตั้งต้นในลิ้นชัก (บาท)
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={openingCash}
                  onChange={(e) => setOpeningCash(e.target.value)}
                  disabled={readOnly || busy}
                  required
                />
              </label>

              <label className="grid gap-1 text-xs font-medium text-slate-700">
                หมายเหตุเปิดกะ (ไม่บังคับ)
                <Input
                  value={openNote}
                  onChange={(e) => setOpenNote(e.target.value)}
                  placeholder="เช่น กะเช้า / กะบ่าย"
                  disabled={readOnly || busy}
                />
              </label>

              <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                  ยกเลิก
                </Button>
                <Button type="submit" disabled={readOnly || busy}>
                  <Wallet className="h-4 w-4" />
                  {busy ? 'กำลังเปิดกะ...' : 'เริ่มเปิดกะ'}
                </Button>
              </div>
            </form>
          )
        ) : (
          <div className="max-h-[55vh] space-y-2 overflow-y-auto pr-1">
            {history.length ? (
              history.map((sh) => {
                const diff = sh.cash_diff ?? 0;
                return (
                  <div
                    key={sh.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold">{sh.staff || '-'}</span>
                        <Badge variant={sh.status === 'OPEN' ? 'ok' : 'off'}>
                          {sh.status === 'OPEN' ? 'กำลังเปิดกะ' : 'ปิดกะแล้ว'}
                        </Badge>
                        {sh.status === 'CLOSED' && sh.cash_diff != null && (
                          <Badge variant={diff < 0 ? 'void' : diff === 0 ? 'ok' : 'warn'}>
                            {diff === 0
                              ? 'เงินตรง'
                              : `${diff > 0 ? '+' : ''}${money(diff)}`}
                          </Badge>
                        )}
                      </div>
                      <div className="text-muted-foreground">
                        เปิด {sh.opened_at}
                        {sh.closed_at ? ` · ปิด ${sh.closed_at}` : ''}
                      </div>
                      <div>
                        ขายรวม <b>{money(sh.total_sales)}</b> ({int(sh.bill_count)} บิล · สด{' '}
                        {money(sh.cash_sales)} · โอน {money(sh.transfer_sales)})
                      </div>
                    </div>
                    {sh.status === 'CLOSED' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const html = buildShiftReport(sh, settings);
                          onPreview({ title: `สรุปกะ ${sh.staff}`, html });
                        }}
                      >
                        <Printer className="h-3.5 w-3.5" />
                        ใบสรุป
                      </Button>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="py-8 text-center text-sm text-muted-foreground">
                ยังไม่มีประวัติการเปิดกะ
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
