import { useEffect, useState } from 'react';
import { Boxes, CheckCircle2, ClipboardCheck, Clock, LogOut } from 'lucide-react';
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
import { int, isLongShift, LONG_SHIFT_TEXT, money, nowStr, r2 } from '@/lib/format';
import { cn } from '@/lib/utils';
import { nameOf } from '@/lib/names';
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

function fmtDt(s?: string | null): string {
  if (!s) return '';
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/);
  if (!m) return s;
  return m[4] ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}` : `${m[3]}-${m[2]}-${m[1]}`;
}

function DiffLine({ label, diff }: { label: string; diff: number | null }) {
  if (diff === null) return null;
  return (
    <div
      className={cn(
        'flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium',
        diff === 0
          ? 'bg-emerald-50 text-emerald-800'
          : diff > 0
            ? 'bg-sky-50 text-sky-800'
            : 'bg-red-50 text-red-800'
      )}
    >
      <span>{label}</span>
      <span className="font-bold">
        {diff === 0
          ? 'ตรงยอด (0.00)'
          : `${diff > 0 ? '+' : ''}${money(diff)} (${diff > 0 ? 'เกิน' : 'ขาด'})`}
      </span>
    </div>
  );
}

export function ShiftModal({
  open,
  onOpenChange,
  activeShift,
  loggedInUser,
  accountRole,
  readOnly,
  onChanged,
  onLogout,
}: ShiftModalProps) {
  const isStaff = accountRole === 'staff';
  const mustSummarize = isStaff && Boolean(activeShift);
  const roleLabel =
    accountRole === 'admin' ? 'แอดมิน' : accountRole === 'staff' ? 'พนักงาน' : 'เจ้าของร้าน';
  const [busy, setBusy] = useState(false);
  const [actualCash, setActualCash] = useState('');
  const [actualTransfer, setActualTransfer] = useState('');
  const [note, setNote] = useState('');
  const [closedSummary, setClosedSummary] = useState<Shift | null>(null);

  useEffect(() => {
    if (!open) return;
    setActualCash('');
    setActualTransfer('');
    setNote('');
    setClosedSummary(null);
    onChanged();
  }, [open, onChanged]);

  const displayShift = activeShift || closedSummary;
  const expectedCash = displayShift ? r2(displayShift.cash_sales) : 0;
  const expectedTransfer = displayShift ? r2(displayShift.transfer_sales) : 0;
  const diffOf = (typed: string, expected: number) =>
    typed.trim() !== '' && Number.isFinite(Number(typed)) ? r2(Number(typed) - expected) : null;
  const previewDiff = diffOf(actualCash, expectedCash);
  const transferDiff = diffOf(actualTransfer, expectedTransfer);
  const optional = isStaff ? '' : ' · ไม่บังคับ';
  const missingCount = isStaff && (previewDiff === null || transferDiff === null);

  async function handleSummarize() {
    if (!activeShift) return;
    for (const [typed, label] of [
      [actualCash, 'ยอดเงินสดที่นับได้'],
      [actualTransfer, 'ยอดเงินโอนที่ตรวจได้'],
    ]) {
      const n = Number(typed);
      if (!Number.isFinite(n) || n < 0) {
        toast.error(`${label}ต้องไม่ติดลบ`);
        return;
      }
    }
    setBusy(true);
    try {
      const closed = await api.closeShift({
        shift_id: activeShift.id,
        actual_cash: actualCash.trim() === '' ? null : r2(Number(actualCash)),
        actual_transfer: actualTransfer.trim() === '' ? null : r2(Number(actualTransfer)),
        note: note.trim(),
      });
      setClosedSummary(closed);
      await api.syncNow().catch(() => {});
      toast.success('บันทึกสรุปยอดเรียบร้อยแล้ว สามารถกดออกจากระบบได้');
      onChanged();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogoutNow() {
    if (mustSummarize) {
      toast.warning('กรุณากดปุ่ม "สรุปยอด" ก่อนออกจากระบบ');
      return;
    }
    setBusy(true);
    try {
      await api.syncLogout();
      toast.success('ออกจากระบบเรียบร้อยแล้ว');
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
            <ClipboardCheck className="h-5 w-5 text-emerald-700" />
            สรุปยอดการทำงาน
          </DialogTitle>
          <DialogDescription>
            {isStaff ? (
              <>
                กดปุ่ม <b>สรุปยอด</b> เพื่อส่งข้อมูลให้เจ้าของร้านก่อน จึงจะสามารถกด <b>ออกจากระบบ</b> ได้
              </>
            ) : (
              <>
                ตรวจสอบสรุปยอดการทำงานรอบนี้ (สิทธิ์ <b>{roleLabel}</b> สามารถออกจากระบบได้ทันที)
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {!activeShift && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm font-medium text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>สรุปยอดเรียบร้อยแล้ว ตอนนี้สามารถกดออกจากระบบได้</span>
            </div>
          )}

          {activeShift && isLongShift(activeShift.opened_at, nowStr()) && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
              กะนี้{LONG_SHIFT_TEXT}
            </div>
          )}

          {displayShift && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-1.5 text-xs text-emerald-800">
                    <span>ผู้ใช้งาน</span>
                    <Badge variant={isStaff ? 'off' : 'warn'}>{roleLabel}</Badge>
                  </div>
                  <div className="text-lg font-bold text-emerald-950">
                    {nameOf(displayShift.staff || loggedInUser) || '-'}
                  </div>
                </div>
                <div className="text-right text-xs text-emerald-900">
                  <Badge variant={activeShift ? 'ok' : 'off'}>
                    {activeShift ? 'ยังไม่สรุปยอด' : 'สรุปยอดแล้ว'}
                  </Badge>
                  <div className="mt-1 flex items-center justify-end gap-1">
                    <Clock className="h-3 w-3" />
                    เข้างาน {fmtDt(displayShift.opened_at)}
                  </div>
                  {displayShift.closed_at && (
                    <div className="text-[11px] text-emerald-800">
                      สรุปเมื่อ {fmtDt(displayShift.closed_at)}
                    </div>
                  )}
                </div>
              </div>

              <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                <div className="rounded-lg bg-white p-2.5 shadow-xs">
                  <div className="text-muted-foreground">ยอดขายรวม</div>
                  <div className="text-sm font-bold">{money(displayShift.total_sales)}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {int(displayShift.bill_count)} บิล
                    {displayShift.void_count > 0 ? ` · ยกเลิก ${displayShift.void_count}` : ''}
                  </div>
                </div>
                <div className="rounded-lg bg-white p-2.5 shadow-xs">
                  <div className="text-muted-foreground">ขายเงินสด</div>
                  <div className="text-sm font-bold text-emerald-700">
                    {money(displayShift.cash_sales)}
                  </div>
                </div>
                <div className="rounded-lg bg-white p-2.5 shadow-xs">
                  <div className="text-muted-foreground">ขายโอนเงิน</div>
                  <div className="text-sm font-bold text-sky-700">
                    {money(displayShift.transfer_sales)}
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
                    รับเข้า <b>{int(displayShift.stock_in_count || 0)}</b> ครั้ง (+
                    {int(displayShift.stock_in_qty || 0)})
                  </span>
                  <span className="text-amber-700">
                    เบิกออก <b>{int(displayShift.stock_out_count || 0)}</b> ครั้ง (-
                    {int(displayShift.stock_out_qty || 0)})
                  </span>
                </div>
              </div>
            </div>
          )}

          {activeShift && (
            <div className="grid gap-3">
              <label className="grid gap-1 text-xs font-medium text-slate-700">
                ยอดเงินสดที่นับได้จริง (บาท{optional})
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

              <DiffLine label="ส่วนต่างเงินสด (นับจริง - ยอดขายสด)" diff={previewDiff} />

              <label className="grid gap-1 text-xs font-medium text-slate-700">
                ยอดเงินโอนที่ตรวจได้จริง (บาท{optional})
                <Input
                  type="number"
                  step="0.01"
                  min="0"
                  value={actualTransfer}
                  onChange={(e) => setActualTransfer(e.target.value)}
                  placeholder={`ยอดขายโอนในระบบ ${money(expectedTransfer)}`}
                  disabled={readOnly || busy}
                />
              </label>
              <DiffLine label="ส่วนต่างเงินโอน (ตรวจได้ - ยอดขายโอน)" diff={transferDiff} />

              {Boolean(previewDiff && transferDiff) &&
                r2((previewDiff || 0) + (transferDiff || 0)) === 0 && (
                  <p className="text-xs text-sky-700">ยอดรวมตรง อาจเลือกวิธีจ่ายสลับกัน</p>
                )}

              {missingCount && (
                <p className="text-xs text-amber-700">
                  กรอกเงินสดและเงินโอนให้ครบก่อนสรุปยอด (ไม่มีให้ใส่ 0)
                </p>
              )}

              <label className="grid gap-1 text-xs font-medium text-slate-700">
                หมายเหตุ (ไม่บังคับ)
                <Input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="เช่น ส่งมอบของเรียบร้อย"
                  disabled={readOnly || busy}
                />
              </label>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              ปิด
            </Button>
            {activeShift && (
              <Button
                type="button"
                disabled={readOnly || busy || missingCount}
                onClick={handleSummarize}
              >
                <ClipboardCheck className="h-4 w-4" />
                {busy ? 'กำลังสรุปยอด...' : 'สรุปยอด'}
              </Button>
            )}
            <Button
              type="button"
              variant="destructive"
              disabled={busy || mustSummarize}
              onClick={handleLogoutNow}
              title={mustSummarize ? 'กรุณากดปุ่ม สรุปยอด ก่อนออกจากระบบ' : 'ออกจากระบบ'}
            >
              <LogOut className="h-4 w-4" />
              ออกจากระบบ
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
