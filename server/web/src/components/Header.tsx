import { useState, type FormEvent } from 'react';
import { ArrowLeftRight, KeyRound, LogOut, Package } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { getToken, type ActiveStoreSelection } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { PageId, UserRole } from '@/types';

const NAV_ITEMS: { id: PageId; label: string; roles?: UserRole[] }[] = [
  { id: 'overview', label: 'ภาพรวม' },
  { id: 'stock', label: 'สต๊อก' },
  { id: 'sales', label: 'บิล' },
  { id: 'staff', label: 'พนักงาน', roles: ['shop'] },
  { id: 'shops', label: 'สาขา', roles: ['admin'] },
];

interface HeaderProps {
  page: PageId;
  onNavigate: (page: PageId) => void;
  username: string;
  role: UserRole;
  activeShop: ActiveStoreSelection;
  shopCount: number;
  canSwitchStore: boolean;
  onSwitchStore: () => void;
  onLogout: () => void;
}

export function Header({
  page,
  onNavigate,
  username,
  role,
  activeShop,
  shopCount,
  canSwitchStore,
  onSwitchStore,
  onLogout,
}: HeaderProps) {
  const [pwOpen, setPwOpen] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPassword2, setNewPassword2] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [busy, setBusy] = useState(false);

  function openPwModal() {
    setOldPassword('');
    setNewPassword('');
    setNewPassword2('');
    setPwErr('');
    setPwOpen(true);
  }

  async function handlePwSubmit(e: FormEvent) {
    e.preventDefault();
    setPwErr('');
    if (newPassword !== newPassword2) {
      setPwErr('รหัสผ่านใหม่ 2 ช่องไม่ตรงกัน');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/admin/password', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + getToken(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
      }).catch(() => null);
      if (!res) {
        setPwErr('เชื่อมต่อระบบไม่ได้');
        return;
      }
      if (res.status === 401) {
        setPwOpen(false);
        onLogout();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!data.ok) {
        setPwErr(data.error || 'เปลี่ยนรหัสผ่านไม่สำเร็จ');
        return;
      }
      setPwOpen(false);
      toast.success('เปลี่ยนรหัสผ่านแล้ว');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-x-4 bg-slate-900 px-3 text-white sm:px-5">
        <div className="flex items-center gap-2 py-3 text-lg font-bold">
          <Package className="h-5 w-5 text-emerald-400" />
          PackPOS
        </div>

        <nav className="order-3 flex basis-full gap-1 overflow-x-auto sm:order-none sm:flex-1 sm:basis-auto">
          {NAV_ITEMS.filter((item) => !item.roles || item.roles.includes(role)).map((item) => (
            <button
              key={item.id}
              onClick={() => onNavigate(item.id)}
              className={cn(
                'cursor-pointer whitespace-nowrap border-b-[3px] border-transparent px-3 py-2.5 text-sm font-medium text-slate-300 transition-colors hover:bg-slate-800 hover:text-white sm:py-3.5',
                page === item.id && 'border-emerald-400 text-white'
              )}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2 text-sm text-slate-300">
          {activeShop &&
            (canSwitchStore ? (
              <button
                type="button"
                onClick={onSwitchStore}
                title="สลับร้านค้า"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded bg-emerald-900/80 px-2.5 py-1 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-800"
              >
                <span>
                  {activeShop === 'ALL'
                    ? `รวมทุกร้าน (${shopCount} ร้าน)`
                    : `${activeShop.name} (${activeShop.code})`}
                </span>
                <ArrowLeftRight className="h-3 w-3" />
              </button>
            ) : activeShop !== 'ALL' ? (
              <span className="rounded bg-emerald-900/70 px-2 py-0.5 text-xs font-medium text-emerald-300">
                {activeShop.name} ({activeShop.code})
              </span>
            ) : null)}
          <span className="hidden sm:inline">{username}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={openPwModal}
            className="border-slate-600 bg-transparent text-slate-200 hover:bg-slate-800 hover:text-white"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span className="hidden xs:inline sm:inline">เปลี่ยนรหัสผ่าน</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onLogout}
            className="border-slate-600 bg-transparent text-slate-200 hover:bg-slate-800 hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            ออกจากระบบ
          </Button>
        </div>
      </header>

      <Dialog open={pwOpen} onOpenChange={setPwOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>เปลี่ยนรหัสผ่าน</DialogTitle>
            <DialogDescription>
              เปลี่ยนแล้ว เครื่องอื่นที่ login ค้างไว้จะถูกออกจากระบบ
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePwSubmit} className="grid gap-2.5">
            <Input
              type="password"
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              placeholder="รหัสผ่านเดิม"
              autoComplete="current-password"
              required
            />
            <Input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="รหัสผ่านใหม่ (อย่างน้อย 8 ตัว)"
              autoComplete="new-password"
              minLength={8}
              required
            />
            <Input
              type="password"
              value={newPassword2}
              onChange={(e) => setNewPassword2(e.target.value)}
              placeholder="พิมพ์รหัสผ่านใหม่อีกครั้ง"
              autoComplete="new-password"
              minLength={8}
              required
            />
            {pwErr && <div className="text-sm text-red-700">{pwErr}</div>}
            <div className="mt-1 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setPwOpen(false)}>
                ยกเลิก
              </Button>
              <Button type="submit" disabled={busy}>
                บันทึก
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
