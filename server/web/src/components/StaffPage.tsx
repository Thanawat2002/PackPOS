import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RefreshCw, UserPlus } from 'lucide-react';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { ApiFn, BranchAccount, ShopBrief } from '@/types';

interface StaffPageProps {
  api: ApiFn;
  ownerShops: ShopBrief[];
  activeShop: ShopBrief | null;
  onNamesChanged: () => Promise<void>;
}

export function StaffPage({ api, ownerShops, activeShop, onNamesChanged }: StaffPageProps) {
  const [staff, setStaff] = useState<BranchAccount[]>([]);
  const [loading, setLoading] = useState(false);

  // Create staff form
  const [selectedCodes, setSelectedCodes] = useState<string[]>(() =>
    activeShop ? [activeShop.code] : ownerShops[0] ? [ownerShops[0].code] : []
  );
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);

  // Edit shops dialog
  const [editUser, setEditUser] = useState('');
  const [editCodes, setEditCodes] = useState<string[]>([]);
  const [editBusy, setEditBusy] = useState(false);
  const [editErr, setEditErr] = useState('');

  // Display name dialog
  const [nameUser, setNameUser] = useState('');
  const [nameText, setNameText] = useState('');
  const [nameBusy, setNameBusy] = useState(false);

  // Reset password dialog
  const [resetUser, setResetUser] = useState('');
  const [resetPass, setResetPass] = useState('');
  const [resetErr, setResetErr] = useState('');

  useEffect(() => {
    if (activeShop) {
      setSelectedCodes([activeShop.code]);
    } else if (ownerShops.length) {
      setSelectedCodes((cur) => {
        const valid = cur.filter((c) => ownerShops.some((s) => s.code === c));
        return valid.length ? valid : [ownerShops[0].code];
      });
    }
  }, [activeShop, ownerShops]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await api<{ ok: true; staff: BranchAccount[] }>('/staff');
      setStaff(d.staff);
    } catch {
      // handled by api()
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!selectedCodes.length) {
      toast.error('กรุณาเลือกอย่างน้อย 1 ร้าน');
      return;
    }
    setBusy(true);
    try {
      const d = await api<{ ok: true; username: string; shops: ShopBrief[] }>('/staff', {
        method: 'POST',
        body: JSON.stringify({
          shop_codes: selectedCodes,
          username: username.trim(),
          password,
          display_name: newName,
        }),
      });
      setUsername('');
      setPassword('');
      setNewName('');
      toast.success(`สร้างบัญชีพนักงาน ${d.username} แล้ว`);
      await Promise.all([load(), onNamesChanged()]);
    } catch {
      // handled by api()
    } finally {
      setBusy(false);
    }
  }

  function openEditShops(a: BranchAccount) {
    setEditUser(a.username);
    const codes = a.shops?.length ? a.shops.map((s) => s.code) : a.shop_code ? [a.shop_code] : [];
    setEditCodes(codes);
    setEditErr('');
  }

  async function handleSaveShops(e: FormEvent) {
    e.preventDefault();
    if (!editCodes.length) {
      setEditErr('กรุณาเลือกอย่างน้อย 1 ร้าน');
      return;
    }
    setEditBusy(true);
    setEditErr('');
    try {
      await api(`/staff/${encodeURIComponent(editUser)}/shops`, {
        method: 'POST',
        body: JSON.stringify({ shop_codes: editCodes }),
      });
      toast.success(`อัปเดตร้านของพนักงาน ${editUser} แล้ว`);
      setEditUser('');
      await load();
    } catch (err) {
      setEditErr(err instanceof Error ? err.message : 'บันทึกไม่สำเร็จ');
    } finally {
      setEditBusy(false);
    }
  }

  async function handleSaveName(e: FormEvent) {
    e.preventDefault();
    setNameBusy(true);
    try {
      await api(`/staff/${encodeURIComponent(nameUser)}/name`, {
        method: 'POST',
        body: JSON.stringify({ display_name: nameText }),
      });
      toast.success('บันทึกชื่อที่แสดงแล้ว');
      setNameUser('');
      await Promise.all([load(), onNamesChanged()]);
    } catch {
      // handled by api()
    } finally {
      setNameBusy(false);
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    setResetErr('');
    try {
      await api(`/staff/${encodeURIComponent(resetUser)}/password`, {
        method: 'POST',
        body: JSON.stringify({ password: resetPass }),
      });
      toast.success(`เปลี่ยนรหัสผ่านของ ${resetUser} แล้ว`);
      setResetUser('');
      setResetPass('');
    } catch (err) {
      setResetErr(err instanceof Error ? err.message : 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
    }
  }

  async function handleDelete(u: string) {
    if (!window.confirm(`ลบบัญชีพนักงาน "${u}"? พนักงานจะไม่สามารถล็อกอินเข้าระบบได้อีก`)) return;
    try {
      await api(`/staff/${encodeURIComponent(u)}`, { method: 'DELETE' });
      toast.success(`ลบบัญชีพนักงาน ${u} แล้ว`);
      await load();
    } catch {
      // handled by api()
    }
  }

  return (
    <section className={cn('space-y-4', loading && 'pointer-events-none opacity-60')}>
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2">
          <div>
            <CardTitle>บัญชีพนักงาน</CardTitle>
            <CardDescription>
              สร้างบัญชีให้พนักงานใช้เข้าสู่ระบบในโปรแกรม PackPOS เฉพาะร้านที่รับผิดชอบ (ไม่สามารถเข้าหน้าเว็บดูยอดขายได้)
            </CardDescription>
          </div>
          <Button variant="outline" size="icon" onClick={load} title="โหลดใหม่">
            <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
          </Button>
        </CardHeader>
        <CardContent>
          {staff.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>พนักงาน</TableHead>
                  <TableHead>ร้านที่รับผิดชอบ</TableHead>
                  <TableHead>สร้างเมื่อ</TableHead>
                  <TableHead>สถานะ</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {staff.map((a) => {
                  const locked = Boolean(a.locked_until && new Date(a.locked_until) > new Date());
                  const list = a.shops?.length
                    ? a.shops
                    : a.shop_code
                      ? [{ id: a.shop_code, code: a.shop_code, name: a.shop_name }]
                      : [];
                  return (
                    <TableRow key={a.username}>
                      <TableCell>
                        <b>{a.display_name || a.username}</b>
                        {a.display_name && (
                          <div className="text-xs text-muted-foreground">{a.username}</div>
                        )}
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
                      <TableCell>{(a.created_at || '').slice(0, 10)}</TableCell>
                      <TableCell>
                        {locked ? (
                          <Badge variant="warn">ล็อกชั่วคราว</Badge>
                        ) : (
                          <Badge variant="ok">ใช้งานได้</Badge>
                        )}
                      </TableCell>
                      <TableCell className="space-x-1.5 text-right">
                        {ownerShops.length > 1 && (
                          <Button variant="outline" size="sm" onClick={() => openEditShops(a)}>
                            จัดการร้าน
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setNameUser(a.username);
                            setNameText(a.display_name || '');
                          }}
                        >
                          แก้ชื่อ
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
                          onClick={() => handleDelete(a.username)}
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
            <div className="py-6 text-center text-sm text-muted-foreground">ยังไม่มีบัญชีพนักงาน</div>
          )}

          <form className="mt-4 space-y-3 border-t border-border pt-4" onSubmit={handleCreate}>
            <div>
              <div className="mb-1.5 text-xs font-medium text-slate-600">
                ร้านที่พนักงานคนนี้รับผิดชอบ
              </div>
              <div className="flex flex-wrap gap-2">
                {ownerShops.map((s) => {
                  const checked = selectedCodes.includes(s.code);
                  return (
                    <label
                      key={s.code}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs hover:bg-secondary"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={(v) =>
                          setSelectedCodes((cur) =>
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
                ชื่อผู้ใช้พนักงาน (a-z 0-9 _ . -)
                <Input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  required
                  pattern="[a-zA-Z0-9_.\-]{3,32}"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="เช่น cashier-1"
                  className="w-48"
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                ชื่อที่แสดง (ไม่บังคับ)
                <Input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  maxLength={40}
                  autoComplete="off"
                  placeholder="เช่น ตาล"
                  className="w-48"
                />
              </label>
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                รหัสผ่าน (อย่างน้อย 6 ตัว)
                <Input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={6}
                  autoComplete="new-password"
                  className="w-48"
                />
              </label>
              <Button type="submit" disabled={busy || !ownerShops.length}>
                <UserPlus className="h-4 w-4" />
                สร้างบัญชีพนักงาน
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Dialog open={Boolean(editUser)} onOpenChange={(open) => !open && setEditUser('')}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>จัดการร้านของพนักงาน {editUser}</DialogTitle>
            <DialogDescription>
              ติ๊กเลือกร้านที่พนักงานคนนี้สามารถเข้าสู่ระบบได้ (อย่างน้อย 1 ร้าน)
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveShops} className="grid gap-3">
            <div className="grid gap-2">
              {ownerShops.map((s) => {
                const checked = editCodes.includes(s.code);
                return (
                  <label
                    key={s.code}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md border border-border px-3 py-2 text-sm hover:bg-secondary"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(v) =>
                        setEditCodes((cur) =>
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
            {editErr && <div className="text-sm text-red-700">{editErr}</div>}
            <div className="mt-1 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setEditUser('')}>
                ยกเลิก
              </Button>
              <Button type="submit" disabled={editBusy}>
                บันทึก
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(nameUser)} onOpenChange={(open) => !open && setNameUser('')}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>ชื่อที่แสดงของ {nameUser}</DialogTitle>
            <DialogDescription>
              ใช้แสดงในรายงาน บิล และโปรแกรม PackPOS รวมถึงประวัติเก่า พนักงานยังเข้าสู่ระบบด้วย {nameUser}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveName} className="grid gap-2.5">
            <Input
              value={nameText}
              onChange={(e) => setNameText(e.target.value)}
              placeholder={`เว้นว่างเพื่อแสดง ${nameUser}`}
              aria-label="ชื่อที่แสดง"
              maxLength={40}
              autoComplete="off"
            />
            <div className="mt-1 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setNameUser('')}>
                ยกเลิก
              </Button>
              <Button type="submit" disabled={nameBusy}>
                บันทึก
              </Button>
            </div>
          </form>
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
