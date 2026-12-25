import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, Lock, MonitorSmartphone, Trash2, Unlock } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
import { ExpText, LicBadge, RelTimeBadge } from '@/components/StatusBadges';
import { int, PLAN_TH } from '@/lib/format';
import type { AccountDevice, ApiFn, BranchAccount, LicenseKey, PlanType, Shop } from '@/types';

interface ShopsPageProps {
  api: ApiFn;
  shops: Shop[];
  reloadShops: () => Promise<Shop[]>;
}

export function ShopsPage({ api, shops, reloadShops }: ShopsPageProps) {
  const [accounts, setAccounts] = useState<BranchAccount[]>([]);
  const [licenses, setLicenses] = useState<LicenseKey[]>([]);
  const [createdBanner, setCreatedBanner] = useState<{ title: string; username: string } | null>(
    null
  );
  const [createdKey, setCreatedKey] = useState<LicenseKey | null>(null);

  // Create shop form
  const [shCode, setShCode] = useState('');
  const [shName, setShName] = useState('');
  const [shUser, setShUser] = useState('');
  const [shPass, setShPass] = useState('');
  const [shPlan, setShPlan] = useState<PlanType>('TRIAL');
  const [shBusy, setShBusy] = useState(false);

  // Create account form
  const [accShops, setAccShops] = useState<string[]>([]);
  const [accUser, setAccUser] = useState('');
  const [accPass, setAccPass] = useState('');
  const [accBusy, setAccBusy] = useState(false);

  // Edit account shops dialog
  const [editShopsUser, setEditShopsUser] = useState('');
  const [editShopCodes, setEditShopCodes] = useState<string[]>([]);
  const [editShopsBusy, setEditShopsBusy] = useState(false);
  const [editShopsErr, setEditShopsErr] = useState('');

  // Create license key form
  const [keyPlan, setKeyPlan] = useState<PlanType>('MONTHLY');
  const [keyNote, setKeyNote] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);

  // License dialog
  const [licShop, setLicShop] = useState<Shop | null>(null);
  const [licMax, setLicMax] = useState(5);
  const [licErr, setLicErr] = useState('');

  // Reset account password dialog
  const [resetUser, setResetUser] = useState('');
  const [resetPass, setResetPass] = useState('');
  const [resetErr, setResetErr] = useState('');

  // Account devices dialog
  const [devUser, setDevUser] = useState('');
  const [devList, setDevList] = useState<AccountDevice[]>([]);
  const [devLoading, setDevLoading] = useState(false);
  const [switchBusyUser, setSwitchBusyUser] = useState('');

  const loadAccounts = useCallback(async () => {
    const d = await api<{ ok: true; accounts: BranchAccount[] }>('/accounts');
    setAccounts(d.accounts);
  }, [api]);

  const loadLicenses = useCallback(async () => {
    const d = await api<{ ok: true; licenses: LicenseKey[] }>('/licenses');
    setLicenses(d.licenses);
  }, [api]);

  const loadAll = useCallback(async () => {
    try {
      const list = await reloadShops();
      if (list.length) {
        setAccShops((cur) => {
          const valid = cur.filter((c) => list.some((s) => s.code === c));
          return valid.length ? valid : [list[0].code];
        });
      }
      await Promise.all([loadAccounts(), loadLicenses()]);
    } catch {
      // handled by api()
    }
  }, [reloadShops, loadAccounts, loadLicenses]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleCreateShop(e: FormEvent) {
    e.preventDefault();
    const code = shCode.trim().toUpperCase();
    const name = shName.trim();
    const username = shUser.trim();
    if ((username || shPass) && !(username && shPass)) {
      toast.error('ใส่ชื่อผู้ใช้และรหัสผ่านของสาขาให้ครบ หรือเว้นว่างทั้งคู่');
      return;
    }
    setShBusy(true);
    try {
      const d = await api<{ ok: true; shop: Shop; username?: string }>('/shops', {
        method: 'POST',
        body: JSON.stringify({
          code,
          name,
          plan: shPlan,
          username: username || undefined,
          password: shPass || undefined,
        }),
      });
      setShCode('');
      setShName('');
      setShUser('');
      setShPass('');
      setShPlan('TRIAL');
      await loadAll();
      setCreatedBanner({
        title: `สร้างสาขา ${d.shop.name} (${d.shop.code}) แล้ว`,
        username: d.username || '',
      });
    } catch {
      // handled by api()
    } finally {
      setShBusy(false);
    }
  }

  async function handleCreateAccount(e: FormEvent) {
    e.preventDefault();
    if (!accShops.length) {
      toast.error('กรุณาเลือกอย่างน้อย 1 ร้าน');
      return;
    }
    setAccBusy(true);
    try {
      const d = await api<{ ok: true; username: string; shops: Shop[] }>('/accounts', {
        method: 'POST',
        body: JSON.stringify({
          shop_codes: accShops,
          username: accUser.trim(),
          password: accPass,
        }),
      });
      setAccUser('');
      setAccPass('');
      toast.success(`สร้างบัญชี ${d.username} (${d.shops.length} ร้าน) แล้ว`);
      await loadAccounts();
    } catch {
      // handled by api()
    } finally {
      setAccBusy(false);
    }
  }

  function openEditShops(a: BranchAccount) {
    setEditShopsUser(a.username);
    const codes = a.shops?.length ? a.shops.map((s) => s.code) : a.shop_code ? [a.shop_code] : [];
    setEditShopCodes(codes);
    setEditShopsErr('');
  }

  async function handleSaveAccountShops(e: FormEvent) {
    e.preventDefault();
    if (!editShopCodes.length) {
      setEditShopsErr('กรุณาเลือกอย่างน้อย 1 ร้าน');
      return;
    }
    setEditShopsBusy(true);
    setEditShopsErr('');
    try {
      await api(`/accounts/${encodeURIComponent(editShopsUser)}/shops`, {
        method: 'POST',
        body: JSON.stringify({ shop_codes: editShopCodes }),
      });
      toast.success(`อัปเดตร้านของ ${editShopsUser} แล้ว`);
      setEditShopsUser('');
      await loadAccounts();
    } catch (err) {
      setEditShopsErr(err instanceof Error ? err.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setEditShopsBusy(false);
    }
  }

  async function handleToggleBranchSwitch(a: BranchAccount) {
    const next = !a.allow_branch_switch;
    setSwitchBusyUser(a.username);
    try {
      await api(`/accounts/${encodeURIComponent(a.username)}/branch-switch`, {
        method: 'POST',
        body: JSON.stringify({ allow_branch_switch: next }),
      });
      toast.success(
        next
          ? `ปลดล็อกให้บัญชี ${a.username} เปลี่ยนสาขาบนเครื่องเดิมได้แล้ว`
          : `ล็อกบัญชี ${a.username} ไม่ให้เปลี่ยนสาขาบนเครื่องเดิมแล้ว`
      );
      await loadAccounts();
    } catch {
      // handled by api()
    } finally {
      setSwitchBusyUser('');
    }
  }

  async function openAccountDevices(username: string) {
    setDevUser(username);
    setDevList([]);
    setDevLoading(true);
    try {
      const d = await api<{ ok: true; devices: AccountDevice[] }>(
        `/accounts/${encodeURIComponent(username)}/devices`
      );
      setDevList(d.devices || []);
    } catch {
      // handled by api()
    } finally {
      setDevLoading(false);
    }
  }

  async function handleDeleteDevice(dev: AccountDevice) {
    const label = dev.device_name || dev.id.slice(0, 8);
    if (
      !window.confirm(
        `ปลดผูกเครื่อง "${label}" (${dev.shop_name} #${dev.device_no}) ออกจากระบบ?\nเครื่องนี้จะต้องเข้าสู่ระบบใหม่`
      )
    ) {
      return;
    }
    try {
      await api(`/devices/${encodeURIComponent(dev.id)}`, { method: 'DELETE' });
      toast.success(`ปลดผูกเครื่อง ${label} แล้ว`);
      setDevList((cur) => cur.filter((x) => x.id !== dev.id));
      await Promise.all([loadAccounts(), reloadShops()]);
    } catch {
      // handled by api()
    }
  }

  async function handleDeleteAccount(username: string) {
    if (
      !window.confirm(
        `ลบบัญชี ${username}?\n\nเครื่องที่เชื่อมไว้แล้วยังขายและซิงค์ได้ แต่เหลือสิทธิ์เท่าพนักงาน และจะใช้บัญชีนี้เชื่อมเครื่องใหม่ไม่ได้อีก`
      )
    ) {
      return;
    }
    try {
      await api(`/accounts/${encodeURIComponent(username)}`, { method: 'DELETE' });
      toast.success(`ลบบัญชี ${username} แล้ว`);
      await loadAccounts();
    } catch {
      // handled by api()
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    setResetErr('');
    try {
      await api(`/accounts/${encodeURIComponent(resetUser)}/password`, {
        method: 'POST',
        body: JSON.stringify({ password: resetPass }),
      });
      const u = resetUser;
      setResetUser('');
      setResetPass('');
      toast.success(`ตั้งรหัสใหม่ให้ ${u} แล้ว`);
      await loadAccounts();
    } catch (err) {
      setResetErr(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  }

  async function handleDeleteShop(shop: Shop) {
    const typed = window.prompt(
      `⚠️ ลบสาขา "${shop.name} (${shop.code})" ถาวร?\nข้อมูลทั้งหมดของสาขานี้ (สินค้า, สต๊อก, บิล, กะ, เครื่องที่เชื่อม) จะถูกลบทั้งหมดและกู้คืนไม่ได้!\n\nพิมพ์รหัสสาขา "${shop.code}" เพื่อยืนยัน:`
    );
    if (!typed || typed.trim().toUpperCase() !== shop.code.toUpperCase()) {
      if (typed !== null) toast.error('รหัสสาขาที่พิมพ์ไม่ตรงกัน ยกเลิกการลบ');
      return;
    }
    try {
      await api(`/shops/${encodeURIComponent(shop.code)}`, { method: 'DELETE' });
      toast.success(`ลบสาขา ${shop.name} (${shop.code}) แล้ว`);
      await loadAll();
    } catch {
      // handled by api()
    }
  }

  function openLicModal(shop: Shop) {
    setLicShop(shop);
    setLicMax(shop.max_devices || 5);
    setLicErr('');
  }

  async function submitShopLicense(payload: { action?: 'extend' | 'set'; plan?: PlanType }) {
    if (!licShop) return;
    setLicErr('');
    try {
      await api(`/shops/${encodeURIComponent(licShop.code)}/license`, {
        method: 'POST',
        body: JSON.stringify({ ...payload, max_devices: Number(licMax) || 5 }),
      });
      setLicShop(null);
      toast.success('อัปเดตสิทธิ์การใช้งานแล้ว');
      await loadAll();
    } catch (err) {
      setLicErr(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด');
    }
  }

  async function handleCreateKey(e: FormEvent) {
    e.preventDefault();
    setKeyBusy(true);
    try {
      const { license } = await api<{ ok: true; license: LicenseKey }>('/licenses', {
        method: 'POST',
        body: JSON.stringify({ plan: keyPlan, note: keyNote.trim() }),
      });
      setKeyNote('');
      setCreatedKey(license);
      await loadLicenses();
    } catch {
      // handled by api()
    } finally {
      setKeyBusy(false);
    }
  }

  async function handleDeleteKey(code: string) {
    if (!window.confirm(`ลบรหัส ${code}?`)) return;
    try {
      await api(`/licenses/${encodeURIComponent(code)}`, { method: 'DELETE' });
      toast.success('ลบรหัสแล้ว');
      await loadLicenses();
    } catch {
      // handled by api()
    }
  }

  return (
    <section className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>สาขาทั้งหมด</CardTitle>
        </CardHeader>
        <CardContent>
          {shops.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>รหัส</TableHead>
                  <TableHead>ชื่อ</TableHead>
                  <TableHead>แพ็กเกจ</TableHead>
                  <TableHead>ใช้ได้ถึง</TableHead>
                  <TableHead className="text-right">เครื่อง</TableHead>
                  <TableHead>อัปเดตล่าสุด</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shops.map((s) => (
                  <TableRow key={s.id}>
                    <TableCell>
                      <b>{s.code}</b>
                    </TableCell>
                    <TableCell>{s.name}</TableCell>
                    <TableCell>
                      <LicBadge shop={s} />
                    </TableCell>
                    <TableCell>
                      <ExpText shop={s} />
                    </TableCell>
                    <TableCell className="text-right">
                      {int(s.device_count || 0)} / {int(s.max_devices || 5)}
                    </TableCell>
                    <TableCell>
                      <RelTimeBadge iso={s.last_seen} />
                    </TableCell>
                    <TableCell className="space-x-1.5 whitespace-nowrap text-right">
                      <Button variant="outline" size="sm" onClick={() => openLicModal(s)}>
                        จัดการสิทธิ์
                      </Button>
                      <Button variant="destructive" size="sm" onClick={() => handleDeleteShop(s)}>
                        <Trash2 className="h-3.5 w-3.5" />
                        ลบสาขา
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">ยังไม่มีสาขา</div>
          )}

          {createdBanner && (
            <div className="mt-3 rounded-lg bg-amber-100 p-3.5 text-sm">
              <div className="font-semibold">{createdBanner.title}</div>
              <div className="mt-1">
                {createdBanner.username ? (
                  <>
                    บัญชีสาขา: <b>{createdBanner.username}</b> · ใช้เข้าสู่ระบบในโปรแกรม PackPOS
                    ได้ทันที
                  </>
                ) : (
                  'ยังไม่มีบัญชีสาขา · สร้างได้ที่ส่วน "บัญชีสาขา" หรือใช้บัญชีเจ้าของเข้าสู่ระบบ'
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                className="mt-2"
                onClick={() => setCreatedBanner(null)}
              >
                ปิด
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>บัญชีลูกค้า / ร้านค้า</CardTitle>
          <CardDescription>
            1 บัญชีสามารถผูกได้หลายร้าน (เช่น Flash + ร้านกระท่อม) — ใช้เข้าทั้งโปรแกรม PackPOS และหน้าเว็บดูยอดขายเฉพาะร้านของตัวเอง
          </CardDescription>
        </CardHeader>
        <CardContent>
          {accounts.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>ชื่อผู้ใช้</TableHead>
                  <TableHead>ร้านที่เข้าถึงได้</TableHead>
                  <TableHead>สลับสาขาในเครื่อง</TableHead>
                  <TableHead>สร้างเมื่อ</TableHead>
                  <TableHead>สถานะ</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.map((a) => {
                  const locked = Boolean(a.locked_until && new Date(a.locked_until) > new Date());
                  const list = a.shops?.length
                    ? a.shops
                    : a.shop_code
                      ? [{ id: a.shop_code, code: a.shop_code, name: a.shop_name }]
                      : [];
                  const devCount = a.device_count ?? 0;
                  return (
                    <TableRow key={a.username}>
                      <TableCell>
                        <b>{a.username}</b>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {list.map((s) => (
                            <Badge key={s.code} variant="off">
                              {s.name} ({s.code})
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant={a.allow_branch_switch ? 'outline' : 'secondary'}
                          size="sm"
                          disabled={switchBusyUser === a.username}
                          onClick={() => handleToggleBranchSwitch(a)}
                          className={
                            a.allow_branch_switch
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                              : 'text-slate-700'
                          }
                          title="คลิกเพื่อสลับการล็อก/ปลดล็อกการเปลี่ยนสาขาบนเครื่องเดิม"
                        >
                          {a.allow_branch_switch ? (
                            <>
                              <Unlock className="h-3.5 w-3.5" />
                              เปลี่ยนสาขาได้
                            </>
                          ) : (
                            <>
                              <Lock className="h-3.5 w-3.5" />
                              ล็อกสาขา
                            </>
                          )}
                        </Button>
                      </TableCell>
                      <TableCell>{(a.created_at || '').slice(0, 10)}</TableCell>
                      <TableCell>
                        {locked ? (
                          <Badge variant="warn">ล็อกชั่วคราว</Badge>
                        ) : (
                          <Badge variant="ok">ใช้งานได้</Badge>
                        )}
                      </TableCell>
                      <TableCell className="space-x-1.5 whitespace-nowrap text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openAccountDevices(a.username)}
                        >
                          <MonitorSmartphone className="h-3.5 w-3.5" />
                          เครื่อง ({int(devCount)})
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => openEditShops(a)}>
                          จัดการร้าน
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setResetUser(a.username);
                            setResetPass('');
                            setResetErr('');
                          }}
                        >
                          ตั้งรหัสใหม่
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => handleDeleteAccount(a.username)}
                        >
                          ลบ
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">ยังไม่มีบัญชีลูกค้า</div>
          )}

          <form className="mt-4 space-y-3 border-t border-border pt-4" onSubmit={handleCreateAccount}>
            <div>
              <div className="mb-1.5 text-xs font-medium text-slate-600">
                เลือกร้านที่บัญชีนี้เข้าถึงได้ (เลือกได้หลายร้าน)
              </div>
              <div className="flex flex-wrap gap-2">
                {shops.map((s) => {
                  const checked = accShops.includes(s.code);
                  return (
                    <label
                      key={s.code}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs hover:bg-secondary"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(v) =>
                          setAccShops((cur) =>
                            v ? [...new Set([...cur, s.code])] : cur.filter((c) => c !== s.code)
                          )
                        }
                      />
                      <span>
                        {s.name} ({s.code})
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-2.5">
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              ชื่อผู้ใช้ (a-z 0-9 _ . -)
              <Input
                value={accUser}
                onChange={(e) => setAccUser(e.target.value)}
                required
                pattern="[a-zA-Z0-9_.\-]{3,32}"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="เช่น sm-staff"
                className="w-44"
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              รหัสผ่าน (อย่างน้อย 6 ตัว)
              <Input
                type="password"
                value={accPass}
                onChange={(e) => setAccPass(e.target.value)}
                required
                minLength={6}
                autoComplete="new-password"
                className="w-44"
              />
            </label>
            <Button type="submit" disabled={accBusy || !shops.length}>
              สร้างบัญชี
            </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>เพิ่มสาขา</CardTitle>
        </CardHeader>
        <CardContent>
          <form className="flex flex-wrap items-end gap-2.5" onSubmit={handleCreateShop}>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              รหัสสาขา (A-Z, 0-9 ยาว 2-6 ตัว)
              <Input
                value={shCode}
                onChange={(e) => setShCode(e.target.value)}
                required
                maxLength={6}
                pattern="[A-Za-z0-9]{2,6}"
                placeholder="เช่น BK"
                className="w-40 uppercase"
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              ชื่อสาขา (ใช้เป็นหัวใบเสร็จเริ่มต้น)
              <Input
                value={shName}
                onChange={(e) => setShName(e.target.value)}
                required
                placeholder="เช่น สาขาบางเขน"
                className="w-64"
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              ชื่อผู้ใช้ของสาขา (ไม่บังคับ)
              <Input
                value={shUser}
                onChange={(e) => setShUser(e.target.value)}
                pattern="[a-zA-Z0-9_.\-]{3,32}"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="เช่น bk-staff"
                className="w-44"
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              รหัสผ่านของสาขา
              <Input
                type="password"
                value={shPass}
                onChange={(e) => setShPass(e.target.value)}
                minLength={6}
                autoComplete="new-password"
                className="w-44"
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              แพ็กเกจเริ่มต้น
              <Select
                value={shPlan}
                onChange={(e) => setShPlan(e.target.value as PlanType)}
                className="w-44"
              >
                <option value="TRIAL">ทดลองใช้ (14 วัน)</option>
                <option value="MONTHLY">รายเดือน (30 วัน)</option>
                <option value="YEARLY">รายปี (365 วัน)</option>
                <option value="LIFETIME">ถาวร</option>
              </Select>
            </label>
            <Button type="submit" disabled={shBusy}>
              สร้างสาขา
            </Button>
          </form>
          <p className="mt-3 text-xs text-muted-foreground">
            รหัสสาขาจะใช้นำหน้าเลขบิล (เปลี่ยนภายหลังไม่ได้) ·
            ใส่ชื่อผู้ใช้และรหัสผ่านเพื่อสร้างบัญชีสาขาไปพร้อมกันได้เลย
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>รหัสต่ออายุ (License Key)</CardTitle>
          <CardDescription>
            สร้างรหัสส่งให้สาขานำไปกรอกในโปรแกรม PackPOS เพื่อต่ออายุหรือเปลี่ยนแพ็กเกจได้ทันที
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form className="mb-4 flex flex-wrap items-end gap-2.5" onSubmit={handleCreateKey}>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              แพ็กเกจ
              <Select
                value={keyPlan}
                onChange={(e) => setKeyPlan(e.target.value as PlanType)}
                className="w-44"
              >
                <option value="MONTHLY">รายเดือน (30 วัน)</option>
                <option value="YEARLY">รายปี (365 วัน)</option>
                <option value="LIFETIME">ถาวร</option>
                <option value="TRIAL">ทดลองใช้ (14 วัน)</option>
              </Select>
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              หมายเหตุ (ไม่บังคับ)
              <Input
                value={keyNote}
                onChange={(e) => setKeyNote(e.target.value)}
                placeholder="เช่น โอนแล้ว 20/12"
                className="w-56"
              />
            </label>
            <Button type="submit" disabled={keyBusy}>
              สร้างรหัส
            </Button>
          </form>

          {createdKey && (
            <div className="mb-4 rounded-lg bg-amber-100 p-3.5 text-sm">
              <div className="font-semibold">
                สร้างรหัสต่ออายุแล้ว ({PLAN_TH[createdKey.plan] || createdKey.plan})
              </div>
              <code className="my-2 block break-all rounded-md bg-card px-2.5 py-2 font-mono text-sm">
                {createdKey.code}
              </code>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    navigator.clipboard
                      ?.writeText(createdKey.code)
                      .then(() => toast.success('คัดลอกรหัสแล้ว'))
                  }
                >
                  <Copy className="h-3.5 w-3.5" />
                  คัดลอกรหัส
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCreatedKey(null)}
                >
                  ปิด
                </Button>
              </div>
            </div>
          )}

          {licenses.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>รหัสต่ออายุ</TableHead>
                  <TableHead>แพ็กเกจ</TableHead>
                  <TableHead>สถานะ</TableHead>
                  <TableHead>หมายเหตุ</TableHead>
                  <TableHead>สร้างเมื่อ</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {licenses.map((k) => (
                  <TableRow key={k.code}>
                    <TableCell>
                      <code className="font-mono text-xs">{k.code}</code>
                    </TableCell>
                    <TableCell>
                      {PLAN_TH[k.plan] || k.plan}
                      {k.days ? ` (${k.days} วัน)` : ''}
                    </TableCell>
                    <TableCell>
                      {k.used_shop_id ? (
                        <Badge variant="off">ใช้แล้ว ({k.shop_code || '-'})</Badge>
                      ) : (
                        <Badge variant="ok">พร้อมใช้</Badge>
                      )}
                    </TableCell>
                    <TableCell>
                      {k.note || <span className="text-muted-foreground">-</span>}
                    </TableCell>
                    <TableCell>{(k.created_at || '').slice(0, 10)}</TableCell>
                    <TableCell className="text-right">
                      {!k.used_shop_id && (
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => handleDeleteKey(k.code)}
                        >
                          ลบ
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="py-6 text-center text-sm text-muted-foreground">ยังไม่มีรหัสต่ออายุ</div>
          )}
        </CardContent>
      </Card>

      <Dialog open={Boolean(licShop)} onOpenChange={(open) => !open && setLicShop(null)}>
        <DialogContent>
          {licShop && (
            <>
              <DialogHeader>
                <DialogTitle>
                  จัดการสิทธิ์ · {licShop.name} ({licShop.code})
                </DialogTitle>
                <DialogDescription className="flex flex-wrap items-center gap-1.5 pt-1">
                  ปัจจุบัน: <LicBadge shop={licShop} /> · ใช้ได้ถึง <ExpText shop={licShop} />
                </DialogDescription>
              </DialogHeader>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitShopLicense({});
                }}
                className="grid gap-3"
              >
                <label className="grid gap-1 text-xs font-medium text-slate-600">
                  จำนวนเครื่องสูงสุดต่อสาขา
                  <Input
                    type="number"
                    min={1}
                    max={99}
                    value={licMax}
                    onChange={(e) => setLicMax(Number(e.target.value))}
                    required
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => submitShopLicense({ action: 'extend', plan: 'MONTHLY' })}
                  >
                    +30 วัน (รายเดือน)
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => submitShopLicense({ action: 'extend', plan: 'YEARLY' })}
                  >
                    +1 ปี (รายปี)
                  </Button>
                  <Button
                    type="button"
                    onClick={() => submitShopLicense({ action: 'set', plan: 'LIFETIME' })}
                  >
                    ตั้งเป็นถาวร
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => submitShopLicense({ action: 'extend', plan: 'TRIAL' })}
                  >
                    +14 วัน (ทดลอง)
                  </Button>
                </div>
                {licErr && <div className="text-sm text-red-700">{licErr}</div>}
                <div className="mt-1 flex items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="destructive"
                    onClick={() => {
                      if (window.confirm(`ระงับสิทธิ์การใช้งานสาขา ${licShop.code}?`)) {
                        submitShopLicense({ action: 'set', plan: 'SUSPENDED' });
                      }
                    }}
                  >
                    ระงับสิทธิ์
                  </Button>
                  <div className="flex gap-2">
                    <Button type="button" variant="outline" onClick={() => setLicShop(null)}>
                      ปิด
                    </Button>
                    <Button type="submit">บันทึกจำนวนเครื่อง</Button>
                  </div>
                </div>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(editShopsUser)} onOpenChange={(open) => !open && setEditShopsUser('')}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>จัดการร้านค้าของ {editShopsUser}</DialogTitle>
            <DialogDescription>
              ติ๊กเลือกร้านที่บัญชีนี้สามารถเข้าใช้งานได้ (อย่างน้อย 1 ร้าน)
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveAccountShops} className="grid gap-3">
            <div className="grid gap-2">
              {shops.map((s) => {
                const checked = editShopCodes.includes(s.code);
                return (
                  <label
                    key={s.code}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border px-3 py-2 text-sm hover:bg-secondary"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(v) =>
                        setEditShopCodes((cur) =>
                          v ? [...new Set([...cur, s.code])] : cur.filter((c) => c !== s.code)
                        )
                      }
                    />
                    <span className="font-medium">{s.name}</span>
                    <span className="text-xs text-muted-foreground">({s.code})</span>
                  </label>
                );
              })}
            </div>
            {editShopsErr && <div className="text-sm text-red-700">{editShopsErr}</div>}
            <div className="mt-1 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setEditShopsUser('')}>
                ยกเลิก
              </Button>
              <Button type="submit" disabled={editShopsBusy}>
                บันทึก
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(devUser)} onOpenChange={(open) => !open && setDevUser('')}>
        <DialogContent className="w-[min(780px,95vw)] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <MonitorSmartphone className="h-5 w-5 text-emerald-700" />
              เครื่องที่ล็อกอินบัญชี {devUser}
            </DialogTitle>
            <DialogDescription>
              แสดงเครื่อง POS ที่เชื่อมต่อด้วยบัญชีนี้และบัญชีพนักงานภายใต้บัญชีนี้ทั้งหมด
            </DialogDescription>
          </DialogHeader>
          {devLoading ? (
            <div className="py-8 text-center text-sm text-muted-foreground">กำลังโหลดข้อมูลเครื่อง...</div>
          ) : devList.length ? (
            <div className="max-h-[60vh] overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>ชื่อเครื่อง / ระบบ</TableHead>
                    <TableHead>สาขาที่เชื่อมอยู่</TableHead>
                    <TableHead>บัญชีที่ล็อกอิน</TableHead>
                    <TableHead>เวอร์ชัน</TableHead>
                    <TableHead>ใช้งานล่าสุด</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {devList.map((d) => (
                    <TableRow key={d.id}>
                      <TableCell>
                        <div className="font-medium">{d.device_name || 'ไม่ระบุชื่อเครื่อง'}</div>
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span>{d.platform || '-'}</span>
                          <span>·</span>
                          <code className="font-mono text-[11px]">{d.id.slice(0, 8)}</code>
                          <button
                            type="button"
                            className="cursor-pointer text-slate-400 hover:text-slate-700"
                            title={`คัดลอก Device ID: ${d.id}`}
                            onClick={() =>
                              navigator.clipboard
                                ?.writeText(d.id)
                                .then(() => toast.success('คัดลอก Device ID แล้ว'))
                            }
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="font-medium">
                          {d.shop_name} ({d.shop_code})
                        </div>
                        <div className="text-xs text-muted-foreground">เครื่องที่ #{d.device_no}</div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium">{d.created_by || '-'}</span>
                          {d.account_type === 'staff' && <Badge variant="off">พนักงาน</Badge>}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          เชื่อมเมื่อ {(d.created_at || '').slice(0, 10)}
                        </div>
                      </TableCell>
                      <TableCell>
                        {d.app_version ? (
                          <code className="font-mono text-xs">v{d.app_version}</code>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <RelTimeBadge iso={d.last_seen || d.created_at} />
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => handleDeleteDevice(d)}
                          title="ปลดผูกเครื่องนี้ออกจากระบบ"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          ปลดผูก
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="py-8 text-center text-sm text-muted-foreground">
              ยังไม่มีเครื่องที่ล็อกอินด้วยบัญชีนี้
            </div>
          )}
          <div className="flex justify-end">
            <Button type="button" variant="outline" onClick={() => setDevUser('')}>
              ปิด
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(resetUser)} onOpenChange={(open) => !open && setResetUser('')}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>ตั้งรหัสผ่านใหม่ให้ {resetUser}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleResetPassword} className="grid gap-2.5">
            <Input
              type="password"
              value={resetPass}
              onChange={(e) => setResetPass(e.target.value)}
              placeholder="รหัสผ่านใหม่ (อย่างน้อย 6 ตัว)"
              minLength={6}
              autoComplete="new-password"
              required
            />
            {resetErr && <div className="text-sm text-red-700">{resetErr}</div>}
            <div className="mt-1 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setResetUser('')}>
                ยกเลิก
              </Button>
              <Button type="submit">บันทึก</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
