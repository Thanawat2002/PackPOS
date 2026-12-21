import { useEffect, useState } from 'react';
import { Boxes, Clock, LogOut } from 'lucide-react';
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
import { cn } from '@/lib/utils';
import type { SettingsMap, Shift } from '@/types';

interface ShiftModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeShift: Shift | null;
  staffList: string[];
  loggedInUser: string;
  accountRole: string;
  settings: SettingsMap;
  readOnly: boolean;
  onChanged: () => void;
  onLogout: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
}

export function ShiftModal({
  open,
  onOpenChange,
  activeShift,
  loggedInUser,
  readOnly,
  onChanged,
  onLogout,
}: ShiftModalProps) {
  const [busy, setBusy] = useState(false);
  const [actualCash, setActualCash] = useState('');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!open) return;
    setActualCash('');
    setNote('');
    onChanged();
  }, [open, onChanged]);

  const expectedCash = activeShift ? r2(activeShift.cash_sales) : 0;
  const countedNum = actualCash.trim() === '' ? null : Number(actualCash);
  const previewDiff =
    countedNum != null && Number.isFinite(countedNum) ? r2(countedNum - expectedCash) : null;

  async function handleConfirmLogout() {
    if (actualCash.trim() !== '') {
      const n = Number(actualCash);
      if (!Number.isFinite(n) || n < 0) {
        toast.error('ยอดเงินสดที่นับได้ต้องไม่ติดลบ');
        return;
      }
    }
    setBusy(true);
    try {
      if (activeShift) {
        await api.closeShift({
          shift_id: activeShift.id,
          actual_cash: actualCash.trim() === '' ? null : r2(Number(actualCash)),
          note: note.trim(),
        });
      }
      await api.syncLogout();
      toast.success('บันทึกสรุปยอดและออกจากระบบเรียบร้อยแล้ว');
      onOpenChange(false);
      onLogout();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LogOut className="h-5 w-5 text-emerald-700" />
            สรุปยอด & ออกจากระบบ
          </DialogTitle>
          <DialogDescription>
            ตรวจสอบสรุปยอดขายและรายการสต๊อกในรอบการทำงานนี้ ระบบจะส่งข้อมูลให้เจ้าของร้านทันทีเมื่อออกจากระบบ
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs text-emerald-800">ผู้ใช้งาน</div>
                <div className="text-lg font-bold text-emerald-950">
                  {activeShift?.staff || loggedInUser || '-'}
                </div>
              </div>
              <div className="text-right text-xs text-emerald-900">
                <Badge variant="ok">กำลังทำงาน</Badge>
                {activeShift && (
                  <div className="mt-1 flex items-center justify-end gap-1">
                    <Clock className="h-3 w-3" />
                    เข้างาน {activeShift.opened_at}
                  </div>
                )}
              </div>
            </div>

            {activeShift && (
              <>
                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg bg-white p-2.5 shadow-xs">
                    <div className="text-muted-foreground">ยอดขายรวม</div>
                    <div className="text-sm font-bold">{money(activeShift.total_sales)}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {int(activeShift.bill_count)} บิล
                      {activeShift.void_count > 0 ? ` · ยกเลิก ${activeShift.void_count}` : ''}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white p-2.5 shadow-xs">
                    <div className="text-muted-foreground">ขายเงินสด</div>
                    <div className="text-sm font-bold text-emerald-700">
                      {money(activeShift.cash_sales)}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white p-2.5 shadow-xs">
                    <div className="text-muted-foreground">ขายโอนเงิน</div>
                    <div className="text-sm font-bold text-sky-700">
                      {money(activeShift.transfer_sales)}
                    </div>
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs shadow-xs">
                  <div className="flex items-center gap-1.5 font-medium text-slate-700">
                    <Boxes className="h-3.5 w-3.5 text-emerald-700" />
                    รายการสต๊อกรอบนี้
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-emerald-700">
                      รับเข้า <b>{int(activeShift.stock_in_count || 0)}</b> ครั้ง (+
                      {int(activeShift.stock_in_qty || 0)})
                    </span>
                    <span className="text-amber-700">
                      เบิกออก <b>{int(activeShift.stock_out_count || 0)}</b> ครั้ง (-
                      {int(activeShift.stock_out_qty || 0)})
                    </span>
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="grid gap-3">
            <label className="grid gap-1 text-xs font-medium text-slate-700">
              ยอดเงินสดที่นับได้จริง (บาท · ไม่บังคับ)
              <Input
                type="number"
                step="0.01"
                min="0"
                value={actualCash}
                onChange={(e) => setActualCash(e.target.value)}
                placeholder={`ยอดขายเงินสดในระบบ ${money(expectedCash)}`}
                disabled={readOnly || busy}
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
                <span>ส่วนต่างเงินสด (นับจริง - ยอดขายสด)</span>
                <span className="font-bold">
                  {previewDiff === 0
                    ? 'ตรงยอด (0.00)'
                    : `${previewDiff > 0 ? '+' : ''}${money(previewDiff)} (${previewDiff > 0 ? 'เกิน' : 'ขาด'})`}
                </span>
              </div>
            )}

            <label className="grid gap-1 text-xs font-medium text-slate-700">
              หมายเหตุก่อนออกงาน (ไม่บังคับ)
              <Input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="เช่น ส่งมอบของเรียบร้อย"
                disabled={readOnly || busy}
              />
            </label>

            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                ยกเลิก
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={readOnly || busy}
                onClick={handleConfirmLogout}
              >
                <LogOut className="h-4 w-4" />
                {busy ? 'กำลังบันทึกและซิงค์...' : 'ยืนยันสรุปยอด & ออกจากระบบ'}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
