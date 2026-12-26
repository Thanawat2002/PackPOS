import { useState, type FormEvent } from 'react';
import {
  ArrowLeftRight,
  BarChart3,
  Boxes,
  KeyRound,
  LogOut,
  Package,
  ReceiptText,
  Store,
  Timer,
  TrendingUp,
  Users,
} from 'lucide-react';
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
import { nameOf } from '@/lib/names';
import { cn } from '@/lib/utils';
import type { PageId, UserRole } from '@/types';

const NAV_ITEMS: { id: PageId; label: string; short?: string; icon: typeof BarChart3; roles?: UserRole[] }[] = [
  { id: 'overview', label: 'ภาพรวม', icon: BarChart3 },
  { id: 'stock', label: 'สต๊อก', icon: Boxes },
  { id: 'sales', label: 'บิล', icon: ReceiptText },
  { id: 'profit', label: 'กำไร', icon: TrendingUp },
  { id: 'shifts', label: 'เข้า-ออกงาน', short: 'เข้า-ออก', icon: ArrowLeftRight },
  { id: 'hours', label: 'ชั่วโมง', icon: Timer },
  { id: 'staff', label: 'พนักงาน', icon: Users, roles: ['shop'] },
  { id: 'shops', label: 'สาขา', icon: Store, roles: ['admin'] },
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
  onNameSaved: () => Promise<void>;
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
  onNameSaved,
}: HeaderProps) {
  const [pwOpen, setPwOpen] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPassword2, setNewPassword2] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);

  const visibleNav = NAV_ITEMS.filter((item) => !item.roles || item.roles.includes(role));

  function openPwModal() {
    setOldPassword('');
    setNewPassword('');
    setNewPassword2('');
    setPwErr('');
    const shown = nameOf(username);
    setDisplayName(shown === username ? '' : shown);
    setPwOpen(true);
  }

  async function handleNameSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch('/api/admin/me/name', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + getToken(), 'content-type': 'application/json' },
        body: JSON.stringify({ display_name: displayName }),
      }).catch(() => null);
      const data = (await res?.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!data?.ok) {
        toast.error(data?.error || 'บันทึกชื่อไม่สำเร็จ');
        return;
      }
      await onNameSaved().catch(() => {});
      toast.success('บันทึกชื่อที่แสดงแล้ว');
    } finally {
      setBusy(false);
    }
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
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-900 pt-[env(safe-area-inset-top)] text-white">
        <div className="mx-auto flex h-14 max-w-[1200px] items-center justify-between gap-2 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <Package className="h-4 w-4" />
            </div>
            <span className="text-base font-bold tracking-tight">PackPOS</span>
          </div>

          {/* Desktop Navigation (>= md) */}
          <nav className="hidden items-center gap-1 md:flex">
            {visibleNav.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                onClick={() => onNavigate(id)}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl px-2 py-2 text-sm font-medium transition-colors xl:px-3',
                  page === id
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                )}
              >
                <Icon className="hidden h-4 w-4 xl:block" />
                {label}
              </button>
            ))}
          </nav>

          {/* Right Controls */}
          <div className="flex items-center gap-1.5 text-sm text-slate-300">
            {activeShop &&
              (canSwitchStore ? (
                <button
                  type="button"
                  onClick={onSwitchStore}
                  title="สลับร้านค้า"
                  className="inline-flex max-w-[160px] cursor-pointer items-center gap-1.5 rounded-full bg-emerald-900/80 px-2.5 py-1 text-xs font-medium text-emerald-200 transition-colors hover:bg-emerald-800 sm:max-w-none"
                >
                  <span className="truncate">
                    {activeShop === 'ALL'
                      ? `รวมทุกร้าน (${shopCount})`
                      : `${activeShop.name} (${activeShop.code})`}
                  </span>
                  <ArrowLeftRight className="h-3 w-3 shrink-0" />
                </button>
              ) : activeShop !== 'ALL' ? (
                <span className="max-w-[150px] truncate rounded-full bg-emerald-900/70 px-2.5 py-1 text-xs font-medium text-emerald-300 sm:max-w-none">
                  {activeShop.name} ({activeShop.code})
                </span>
              ) : null)}

            <span className="hidden text-xs text-slate-400 xl:inline">{nameOf(username)}</span>

            <Button
              variant="outline"
              size="sm"
              onClick={openPwModal}
              title="บัญชีของฉัน"
              className="h-8 rounded-lg border-slate-700 bg-transparent px-2 text-slate-200 hover:bg-slate-800 hover:text-white sm:px-2.5"
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">บัญชี</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={onLogout}
              title="ออกจากระบบ"
              className="h-8 rounded-lg border-slate-700 bg-transparent px-2 text-slate-200 hover:bg-slate-800 hover:text-white sm:px-2.5"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">ออก</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Mobile Bottom Navigation Bar (< md) */}
      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
        <div
          className="grid px-1 py-1"
          style={{ gridTemplateColumns: `repeat(${visibleNav.length}, minmax(0, 1fr))` }}
        >
          {visibleNav.map(({ id, label, short, icon: Icon }) => {
            const active = page === id;
            return (
              <button
                key={id}
                onClick={() => onNavigate(id)}
                className={cn(
                  'flex min-h-[52px] cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-medium transition-colors active:scale-95',
                  active ? 'text-emerald-700' : 'text-slate-500'
                )}
              >
                <div
                  className={cn(
                    'flex h-7 w-11 items-center justify-center rounded-full transition-colors',
                    active && 'bg-emerald-100 text-emerald-700'
                  )}
                >
                  <Icon className="h-[18px] w-[18px]" />
                </div>
                <span className={cn('whitespace-nowrap', active && 'font-semibold')}>{short || label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <Dialog open={pwOpen} onOpenChange={setPwOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>บัญชีของฉัน</DialogTitle>
            <DialogDescription>เข้าสู่ระบบด้วย {username}</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleNameSubmit} className="mb-4 flex items-end gap-2 border-b border-border pb-4">
            <label className="grid flex-1 gap-1 text-sm">
              ชื่อที่แสดง
              <Input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder={username}
                maxLength={40}
                autoComplete="off"
              />
            </label>
            <Button type="submit" variant="outline" disabled={busy}>
              บันทึกชื่อ
            </Button>
          </form>
          <p className="mb-2 text-sm">
            เปลี่ยนรหัสผ่าน
            <span className="block text-xs text-muted-foreground">
              เปลี่ยนแล้ว เครื่องอื่นที่ login ค้างไว้จะถูกออกจากระบบ
            </span>
          </p>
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
              placeholder="รหัสผ่านใหม่ (อย่างน้อย 6 ตัว)"
              autoComplete="new-password"
              minLength={6}
              required
            />
            <Input
              type="password"
              value={newPassword2}
              onChange={(e) => setNewPassword2(e.target.value)}
              placeholder="พิมพ์รหัสผ่านใหม่อีกครั้ง"
              autoComplete="new-password"
              minLength={6}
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
