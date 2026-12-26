import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  ClipboardCheck,
  DatabaseBackup,
  Eye,
  KeyRound,
  LogOut,
  Printer,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { mergeEdits } from '@/lib/form';
import { PLAN_TH } from '@/lib/format';
import { nameOf } from '@/lib/names';
import { buildReceipt } from '@/lib/slip';
import type { AutoBackupStatus, LicenseStatus, SettingsMap, Shift, VatMode } from '@/types';

interface SettingsPageProps {
  settings: SettingsMap;
  staffList: string[];
  username: string;
  accountRole: string;
  activeShift: Shift | null;
  license: LicenseStatus | null;
  onRefresh: () => void;
  onOpenShiftModal: () => void;
  onRequestLogout: () => void;
  onPreview: (preview: { title: string; html: string }) => void;
  onCheckUpdate: () => void;
}

function fmtDt(s?: string | null): string {
  if (!s) return '';
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?))?/);
  if (!m) return s;
  return m[4] ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}` : `${m[3]}-${m[2]}-${m[1]}`;
}

export function SettingsPage({
  settings,
  staffList,
  username,
  accountRole,
  activeShift,
  license,
  onRefresh,
  onOpenShiftModal,
  onRequestLogout,
  onPreview,
  onCheckUpdate,
}: SettingsPageProps) {
  const isStaff = accountRole === 'staff';
  const mustSummarize = isStaff && Boolean(activeShift);
  const roleLabel =
    accountRole === 'admin' ? 'แอดมิน' : accountRole === 'staff' ? 'พนักงาน' : 'เจ้าของร้าน';
  const [form, setForm] = useState<SettingsMap>(settings);
  const [printers, setPrinters] = useState<string[]>([]);
  const [staffText, setStaffText] = useState(staffList.join('\n'));
  const [licCode, setLicCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [autoBackup, setAutoBackup] = useState<AutoBackupStatus | null>(null);

  // sync โหลดค่าใหม่ได้ระหว่างที่ผู้ใช้กำลังพิมพ์ จึงต้องไม่ทับช่องที่แก้ค้างไว้
  const baseForm = useRef(settings);
  useEffect(() => {
    const base = baseForm.current;
    baseForm.current = settings;
    setForm((prev) => mergeEdits(prev, base, settings));
  }, [settings]);

  const baseStaff = useRef(staffText);
  useEffect(() => {
    const base = baseStaff.current;
    const next = staffList.join('\n');
    baseStaff.current = next;
    setStaffText((prev) => (prev === base ? next : prev));
  }, [staffList]);

  useEffect(() => {
    api.listPrinters().then(setPrinters).catch(() => {});
    api.autoBackupStatus().then(setAutoBackup).catch(() => {});
  }, []);

  function handleImageUpload(key: 'logo' | 'qr_image', e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      toast.error('ไฟล์รูปต้องมีขนาดไม่เกิน 512 KB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setForm((prev) => ({ ...prev, [key]: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (isStaff) {
        const { printer, paper_width, auto_print } = form;
        await api.saveSettings({ printer, paper_width, auto_print });
      } else {
        await api.saveSettings(form);
        const names = staffText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean);
        await api.saveStaff(names);
        setStaffText(names.join('\n'));
      }
      toast.success('บันทึกการตั้งค่าแล้ว');
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  function buildTestHtml() {
    const afterDisc = 24;
    const total = form.vat_mode === 'EXCLUDED' ? Math.round(afterDisc * 107) / 100 : afterDisc;
    return buildReceipt(
      {
        id: 'test',
        shop_id: '',
        receipt_no: 'TEST-000001',
        payment: 'CASH',
        status: 'PAID',
        total,
        discount: 5,
        note: 'ตัวอย่างหมายเหตุ',
        paid: 50,
        change: Math.round((50 - total) * 100) / 100,
        void_reason: '',
        voided_at: null,
        staff: 'พนักงาน',
        created_at: new Date().toLocaleString('sv-SE').slice(0, 19),
        updated_at: '',
        items: [
          {
            id: '1',
            shop_id: '',
            sale_id: 'test',
            product_id: '1',
            name: 'กล่องไปรษณีย์',
            size: '2B',
            unit: 'ใบ',
            price: 12,
            qty: 2,
            subtotal: 24,
            created_at: '',
          },
          {
            id: '2',
            shop_id: '',
            sale_id: 'test',
            product_id: '2',
            name: 'ถุงไปรษณีย์',
            size: '25x35',
            unit: 'ใบ',
            price: 5,
            qty: 1,
            subtotal: 5,
            created_at: '',
          },
        ],
      },
      form,
      false
    );
  }

  async function handleRedeem(e: FormEvent) {
    e.preventDefault();
    if (!licCode.trim()) return;
    setBusy(true);
    try {
      await api.licenseRedeem(licCode.trim());
      setLicCode('');
      toast.success('เปิดใช้งานรหัสต่ออายุแล้ว');
      onRefresh();
    } catch (err) {
      toast.error(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleBackup() {
    try {
      const dest = await api.backupDb();
      if (dest) toast.success('สำรองฐานข้อมูลแล้ว');
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function handleRestore() {
    if (
      !(await api.confirm(
        'ข้อมูลปัจจุบันจะถูกแทนที่ด้วยไฟล์สำรอง (ระบบจะสำรองไฟล์เดิมไว้ให้ก่อน) ต้องการดำเนินการต่อหรือไม่?',
        'กู้คืนฐานข้อมูล'
      ))
    ) {
      return;
    }
    try {
      const src = await api.restoreDb();
      if (src) {
        toast.success('กู้คืนฐานข้อมูลแล้ว');
        onRefresh();
      }
    } catch (err) {
      toast.error(String(err));
    }
  }

  async function handleLogout() {
    onRequestLogout();
  }

  return (
    <div className="space-y-4">
      <form onSubmit={handleSaveSettings} className="space-y-4">
        {!isStaff && (
          <Card>
            <CardHeader>
              <CardTitle>ข้อมูลร้านและใบเสร็จ</CardTitle>
              <CardDescription>ซิงค์ร่วมกันทุกเครื่องในสาขาเดียวกัน</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                ชื่อร้าน (หัวใบเสร็จ)
                <Input
                  value={form.shop_name}
                  onChange={(e) => setForm({ ...form, shop_name: e.target.value })}
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                เบอร์โทร
                <Input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600 sm:col-span-2">
                ที่อยู่ร้าน
                <Input
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                เลขประจำตัวผู้เสียภาษี (Tax ID)
                <Input
                  value={form.tax_id}
                  onChange={(e) => setForm({ ...form, tax_id: e.target.value })}
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                ภาษีมูลค่าเพิ่ม (VAT 7%)
                <Select
                  value={form.vat_mode}
                  onChange={(e) => setForm({ ...form, vat_mode: e.target.value as VatMode })}
                >
                  <option value="NONE">ไม่คิด VAT</option>
                  <option value="INCLUDED">ราคารวม VAT 7% แล้ว</option>
                  <option value="EXCLUDED">บวก VAT 7% เพิ่มจากราคาสินค้า</option>
                </Select>
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600 sm:col-span-2">
                รหัสพร้อมเพย์ (Dynamic PromptPay QR ล็อกยอดโอนอัตโนมัติ)
                <Input
                  value={form.promptpay_id}
                  onChange={(e) => setForm({ ...form, promptpay_id: e.target.value })}
                  placeholder="เบอร์มือถือ 10 หลัก (08xxxxxxxx) หรือ เลขบัตรประชาชน / Tax ID 13 หลัก"
                  className="font-mono"
                />
              </label>
              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 sm:col-span-2">
                <Checkbox
                  checked={form.show_qr !== '0'}
                  onCheckedChange={(v) => setForm({ ...form, show_qr: v ? '1' : '0' })}
                />
                <div className="text-xs">
                  <div className="font-semibold text-slate-800">แสดง QR Code พร้อมเพย์หน้าขาย</div>
                  <div className="text-slate-500">
                    ปิดได้หากร้านมีป้าย QR Code แปะไว้หน้าร้านอยู่แล้ว
                  </div>
                </div>
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600 sm:col-span-2">
                ข้อความท้ายใบเสร็จ
                <Input
                  value={form.footer}
                  onChange={(e) => setForm({ ...form, footer: e.target.value })}
                />
              </label>

              <div className="space-y-1.5">
                <div className="text-xs font-medium text-slate-600">โลโก้หัวใบเสร็จ</div>
                <div className="flex items-center gap-2">
                  <Input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => handleImageUpload('logo', e)}
                  />
                  {form.logo && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setForm({ ...form, logo: '' })}
                    >
                      ลบ
                    </Button>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-medium text-slate-600">QR Code ท้ายใบเสร็จ</div>
                <div className="flex items-center gap-2">
                  <Input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => handleImageUpload('qr_image', e)}
                  />
                  {form.qr_image && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setForm({ ...form, qr_image: '' })}
                    >
                      ลบ
                    </Button>
                  )}
                </div>
                <Input
                  value={form.qr_label}
                  onChange={(e) => setForm({ ...form, qr_label: e.target.value })}
                  placeholder="ข้อความใต้ QR (เช่น สแกนแอดไลน์ร้าน)"
                />
              </div>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>{isStaff ? 'เครื่องพิมพ์' : 'เครื่องพิมพ์และรายชื่อพนักงาน'}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              เครื่องพิมพ์ใบเสร็จ (เฉพาะเครื่องนี้)
              <Select
                value={form.printer}
                onChange={(e) => setForm({ ...form, printer: e.target.value })}
              >
                <option value="">(ใช้เครื่องพิมพ์เริ่มต้นของระบบ)</option>
                {printers.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </Select>
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              ขนาดกระดาษ
              <Select
                value={form.paper_width}
                onChange={(e) => setForm({ ...form, paper_width: e.target.value as '58' | '80' })}
              >
                <option value="58">58mm</option>
                <option value="80">80mm</option>
              </Select>
            </label>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 sm:col-span-2">
              <Checkbox
                checked={form.auto_print !== '0'}
                onCheckedChange={(v) => setForm({ ...form, auto_print: v ? '1' : '0' })}
              />
              <div className="text-xs">
                <div className="font-semibold text-slate-800">
                  พิมพ์สลิปอัตโนมัติหลังชำระเงิน (เฉพาะเครื่องนี้)
                </div>
                <div className="text-slate-500">
                  ปิดได้หากเครื่องนี้ไม่ได้เชื่อมต่อเครื่องพิมพ์ใบเสร็จ
                </div>
              </div>
            </label>
            {!isStaff && (
              <label className="grid gap-1 text-xs font-medium text-slate-600 sm:col-span-2">
                รายชื่อพนักงาน (1 บรรทัดต่อ 1 คน)
                <textarea
                  rows={3}
                  value={staffText}
                  onChange={(e) => setStaffText(e.target.value)}
                  className="w-full rounded-md border border-input bg-card px-3 py-2 text-sm focus:border-ring focus:outline-none focus:ring-2 focus:ring-ring/20"
                  placeholder="เช่น&#10;สมชาย&#10;สมหญิง"
                />
              </label>
            )}
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <Button type="submit" disabled={busy}>
                บันทึกการตั้งค่า
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => onPreview({ title: 'ตัวอย่างใบเสร็จ', html: buildTestHtml() })}
              >
                <Eye className="h-4 w-4" />
                ดูตัวอย่างใบเสร็จ
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  api
                    .printHtml(buildTestHtml(), 'ทดสอบพิมพ์')
                    .then(() => toast.success('ส่งคำสั่งพิมพ์แล้ว'))
                    .catch((err) => toast.error(String(err)))
                }
              >
                <Printer className="h-4 w-4" />
                ทดสอบพิมพ์
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-emerald-700" />
            สิทธิ์การใช้งาน (License)
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {license && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant={license.read_only ? 'void' : license.state === 'active' ? 'ok' : 'warn'}>
                {PLAN_TH[license.plan] || license.plan}
              </Badge>
              {license.expires_at && (
                <span className="text-muted-foreground">
                  หมดอายุ:{' '}
                  {new Date(license.expires_at).toLocaleDateString('th-TH', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}
                </span>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  api
                    .licenseCheck()
                    .then(() => {
                      toast.success('ตรวจสอบสิทธิ์ล่าสุดแล้ว');
                      onRefresh();
                    })
                    .catch((e) => toast.error(String(e)))
                }
              >
                <RefreshCw className="h-3.5 w-3.5" />
                เช็กสิทธิ์
              </Button>
            </div>
          )}
          <form onSubmit={handleRedeem} className="flex flex-wrap gap-2">
            <Input
              value={licCode}
              onChange={(e) => setLicCode(e.target.value)}
              placeholder="กรอกรหัสต่ออายุ เช่น PACK-XXXX-XXXX-XXXX"
              className="w-72 uppercase"
            />
            <Button type="submit" disabled={busy || !licCode.trim()}>
              เปิดใช้งานรหัส
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>สำรองข้อมูล / อัปเดต / ออกจากสาขา</CardTitle>
          {username && (
            <CardDescription className="flex flex-wrap items-center gap-2 pt-0.5">
              <span>
                บัญชีที่เข้าสู่ระบบปัจจุบัน: <b className="text-foreground">{nameOf(username)}</b>
              </span>
              <Badge variant={isStaff ? 'off' : 'warn'}>{roleLabel}</Badge>
              {activeShift && (
                <span className="text-emerald-700">· เข้างานเมื่อ {fmtDt(activeShift.opened_at)}</span>
              )}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={handleBackup}>
            <DatabaseBackup className="h-4 w-4" />
            สำรองฐานข้อมูล (.db)
          </Button>
          {!isStaff && (
            <Button variant="outline" onClick={handleRestore}>
              <Upload className="h-4 w-4" />
              กู้คืนฐานข้อมูล
            </Button>
          )}
          <Button variant="outline" onClick={onCheckUpdate}>
            <RefreshCw className="h-4 w-4" />
            เช็กอัปเดตโปรแกรม
          </Button>
          <div className="flex-1" />
          <Button variant="outline" onClick={onOpenShiftModal}>
            <ClipboardCheck className="h-4 w-4" />
            {activeShift ? 'สรุปยอด' : 'ดูสรุปยอด'}
          </Button>
          <Button
            variant="destructive"
            disabled={mustSummarize}
            title={mustSummarize ? 'กรุณากดปุ่ม สรุปยอด ก่อนออกจากระบบ' : 'ออกจากระบบ'}
            onClick={handleLogout}
          >
            <LogOut className="h-4 w-4" />
            ออกจากระบบ
          </Button>
          {autoBackup && (
            <div className="w-full text-xs text-muted-foreground">
              {autoBackup.error ? (
                <span className="text-red-700">{autoBackup.error}</span>
              ) : (
                <>
                  สำรองอัตโนมัติทุกวัน เก็บย้อนหลัง 7 ไฟล์ · ล่าสุด{' '}
                  {autoBackup.latest ? fmtDt(autoBackup.latest) : 'ยังไม่มี'}
                </>
              )}
              <div className="break-all">{autoBackup.dir}</div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
