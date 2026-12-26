import { Fragment, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Download, Pencil, Timer } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { bkkDay, int, thDay } from '@/lib/format';
import { hoursCsv, hoursText, STATE_TH } from '@/lib/hours';
import { nameOf } from '@/lib/names';
import type { ApiFn, HoursShift, Shop, StaffHours } from '@/types';

interface HoursPageProps {
  api: ApiFn;
  shops: Shop[];
  forcedShopId?: string | null;
}

const shiftMonth = (month: string, n: number): string => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
const monthTh = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('th-TH', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// "2026-12-25 22:55:53" → "25 ธ.ค. 22:55"
const dt = (s: string): string => `${thDay(s.slice(0, 10))} ${s.slice(11, 16)}`;
const toInput = (s: string): string => s.slice(0, 16).replace(' ', 'T');
// ช่องกรอกไม่มีวินาที ถ้าไม่ได้แก้ให้ใช้ค่าเดิม วินาทีจะได้ไม่หาย
const fromInput = (v: string, original: string | null): string =>
  original && toInput(original) === v ? original : `${v.replace('T', ' ')}:00`;

const STATE_BADGE = { ok: 'ok', open: 'off', review: 'warn' } as const;

export function HoursPage({ api, shops, forcedShopId }: HoursPageProps) {
  const thisMonth = bkkDay().slice(0, 7);
  const [month, setMonth] = useState(thisMonth);
  const [shop, setShop] = useState('');
  const [role, setRole] = useState('staff');
  const [staff, setStaff] = useState<StaffHours[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [openStaff, setOpenStaff] = useState<string | null>(null);

  const [editing, setEditing] = useState<HoursShift | null>(null);
  const [inTime, setInTime] = useState('');
  const [outTime, setOutTime] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const effectiveShop = forcedShopId || shop;

  useEffect(() => {
    let stale = false; // กดเปลี่ยนเดือนเร็วๆ ไม่ให้คำตอบเก่ามาทับ
    setLoading(true);
    setFailed(false);
    api<{ ok: true; staff: StaffHours[] }>('/hours?' + new URLSearchParams({ month, shop: effectiveShop, role }))
      .then((d) => !stale && setStaff(d.staff))
      .catch(() => {
        if (stale) return;
        setStaff([]);
        setFailed(true);
      })
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [api, month, effectiveShop, role, reload]);

  const totals = useMemo(
    () => ({
      seconds: staff.reduce((n, p) => n + p.seconds, 0),
      review: staff.reduce((n, p) => n + p.review, 0),
    }),
    [staff]
  );

  function openEdit(s: HoursShift) {
    setEditing(s);
    setInTime(toInput(s.opened_at));
    // กะที่ลืมปิด เวลาออกเดิมใช้ไม่ได้ ให้เจ้าของกรอกเอง
    setOutTime(s.state === 'review' || !s.closed_at ? '' : toInput(s.closed_at));
    setReason(s.edit?.reason || '');
  }

  const save = useCallback(
    async (opts: RequestInit, done: string) => {
      if (!editing) return;
      setBusy(true);
      try {
        await api(`/shifts/${encodeURIComponent(editing.id)}/time`, opts);
        setEditing(null);
        setReload((n) => n + 1);
        toast.success(done);
      } catch {
        // handled by api()
      } finally {
        setBusy(false);
      }
    },
    [api, editing]
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    const body = {
      opened_at: fromInput(inTime, editing.opened_at),
      closed_at: fromInput(outTime, editing.closed_at),
      reason,
    };
    save({ method: 'POST', body: JSON.stringify(body) }, 'แก้เวลาแล้ว');
  }

  function skipShift() {
    if (!editing) return;
    const at = editing.opened_at;
    const body = { opened_at: at, closed_at: at, reason: reason.trim() || 'ไม่นับกะนี้' };
    save({ method: 'POST', body: JSON.stringify(body) }, 'ไม่นับกะนี้แล้ว');
  }

  function downloadCsv() {
    // \ufeff ทำให้ Excel อ่านภาษาไทยถูก
    const url = URL.createObjectURL(new Blob(['\ufeff' + hoursCsv(staff, nameOf)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `packpos-hours-${month}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold">
            <Timer className="h-5 w-5 text-emerald-700" />
            ชั่วโมงพนักงาน
          </h1>
          <p className="text-xs text-muted-foreground">
            นับจากเวลาเข้า-ออกงาน ไม่รวมช่วงพักระหว่างกะ กะข้ามคืนนับเป็นของวันที่เริ่มงาน
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="เดือนก่อนหน้า">
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="min-w-[120px] text-center text-sm font-semibold">{monthTh(month)}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={month >= thisMonth}
              onClick={() => setMonth(shiftMonth(month, 1))}
              aria-label="เดือนถัดไป"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          {!forcedShopId && (
            <Select value={shop} onChange={(e) => setShop(e.target.value)} className="w-40" aria-label="เลือกสาขา">
              <option value="">ทุกสาขา</option>
              {shops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </Select>
          )}
          <Select value={role} onChange={(e) => setRole(e.target.value)} className="w-36" aria-label="แสดงชั่วโมงของใคร">
            <option value="staff">เฉพาะพนักงาน</option>
            <option value="">ทุกคน</option>
          </Select>
          <Button variant="outline" size="sm" onClick={downloadCsv} disabled={loading || !staff.length}>
            <Download className="h-4 w-4" />
            CSV
          </Button>
        </div>
      </div>

      {!loading && totals.review > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
          มี {int(totals.review)} กะที่ยาวเกิน 16 ชม. หรือลืมปิด ยังไม่รวมในยอด กดชื่อพนักงานแล้วแก้เวลาให้ถูกก่อน
        </div>
      )}

      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {loading ? (
            <div className="py-12 text-center text-sm text-muted-foreground">กำลังโหลด...</div>
          ) : failed ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              โหลดชั่วโมงไม่สำเร็จ
              <Button variant="outline" size="sm" className="ml-2" onClick={() => setReload((n) => n + 1)}>
                ลองใหม่
              </Button>
            </div>
          ) : !staff.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">ไม่มีการเข้างานในเดือนนี้</div>
          ) : (
            <ul className="divide-y divide-border">
              {staff.map((p) => {
                const open = openStaff === p.staff;
                return (
                  <li key={p.staff}>
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setOpenStaff(open ? null : p.staff)}
                      className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left hover:bg-slate-50"
                    >
                      {open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{nameOf(p.staff) || '(ไม่มีชื่อ)'}</span>
                        <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          ทำงาน {int(p.days)} วัน
                          {p.open > 0 && <Badge variant="off">กำลังทำงาน</Badge>}
                          {p.review > 0 && <Badge variant="warn">ต้องตรวจสอบ {int(p.review)} กะ</Badge>}
                        </span>
                      </span>
                      <span className="shrink-0 text-right font-bold">{hoursText(p.seconds)}</span>
                    </button>
                    {open && <ShiftList shifts={p.shifts} onEdit={openEdit} />}
                  </li>
                );
              })}
              <li className="flex items-center justify-between bg-slate-50 px-4 py-3 text-sm font-semibold">
                <span>รวม {int(staff.length)} คน</span>
                <span>{hoursText(totals.seconds)}</span>
              </li>
            </ul>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(editing)} onOpenChange={(o) => !o && !busy && setEditing(null)}>
        <DialogContent>
          {editing && (
            <>
              <DialogHeader>
                <DialogTitle>แก้เวลาเข้า-ออกงาน</DialogTitle>
                <DialogDescription>
                  {nameOf(editing.staff)} · เวลาจริง {dt(editing.raw_opened_at)} –{' '}
                  {editing.raw_closed_at ? dt(editing.raw_closed_at) : 'ยังไม่ปิดกะ'}
                  {editing.last_bill_at ? ` · บิลสุดท้าย ${dt(editing.last_bill_at)}` : ' · ไม่มีบิล'}
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={submit} className="grid gap-3">
                <label className="grid gap-1 text-sm">
                  เวลาเข้า
                  <Input type="datetime-local" value={inTime} onChange={(e) => setInTime(e.target.value)} required />
                </label>
                <label className="grid gap-1 text-sm">
                  เวลาออก
                  <Input type="datetime-local" value={outTime} onChange={(e) => setOutTime(e.target.value)} required />
                </label>
                <label className="grid gap-1 text-sm">
                  เหตุผล
                  <Input
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="เช่น ลืมปิดกะ"
                    maxLength={200}
                    required
                  />
                </label>
                <p className="text-xs text-muted-foreground">มีผลเฉพาะหน้าชั่วโมงพนักงาน ยอดขายและกะเดิมไม่เปลี่ยน</p>
                <div className="flex flex-wrap justify-end gap-2">
                  {editing.edit && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={busy}
                      onClick={() => save({ method: 'DELETE' }, 'ใช้เวลาเดิมแล้ว')}
                    >
                      ใช้เวลาเดิม
                    </Button>
                  )}
                  <Button type="button" variant="outline" disabled={busy} onClick={skipShift}>
                    ไม่นับกะนี้
                  </Button>
                  <Button type="submit" disabled={busy}>
                    บันทึก
                  </Button>
                </div>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ShiftList({ shifts, onEdit }: { shifts: HoursShift[]; onEdit: (s: HoursShift) => void }) {
  return (
    <div className="border-t border-border bg-slate-50/60 px-4 py-2 sm:pl-11">
      {shifts.map((s, i) => {
        const skipped = Boolean(s.edit) && s.opened_at === s.closed_at;
        const daySeconds = shifts.filter((x) => x.day === s.day).reduce((n, x) => n + x.seconds, 0);
        return (
          <Fragment key={s.id}>
            {s.day !== shifts[i - 1]?.day && (
              <div className="flex justify-between pt-2 text-xs font-semibold">
                <span>{thDay(s.day)}</span>
                <span>{hoursText(daySeconds)}</span>
              </div>
            )}
            <div className="flex items-center gap-2 py-1.5 text-sm">
              <div className="min-w-0 flex-1">
                <div>
                  {skipped ? dt(s.opened_at) : `${dt(s.opened_at)} – ${s.closed_at ? dt(s.closed_at) : 'ยังไม่ปิดกะ'}`}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  {s.shop_name} · เครื่อง {s.device_no} · {int(s.bills)} บิล
                  {s.state !== 'ok' && <Badge variant={STATE_BADGE[s.state]}>{STATE_TH[s.state]}</Badge>}
                  {s.edit && (
                    <span className="text-sky-700">
                      {skipped ? 'ไม่นับ' : 'แก้เวลา'}โดย {nameOf(s.edit.edited_by)}: {s.edit.reason}
                    </span>
                  )}
                </div>
              </div>
              {s.state === 'ok' && <span className="shrink-0 text-right">{hoursText(s.seconds)}</span>}
              {s.state !== 'open' && (
                <Button variant="outline" size="sm" onClick={() => onEdit(s)} aria-label={`แก้เวลา ${dt(s.opened_at)}`}>
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
