import {
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Cloud,
  CloudOff,
  Crown,
  Download,
  FolderOpen,
  History,
  LogOut,
  Package,
  RefreshCw,
  Settings,
  Shield,
  TriangleAlert,
  ShoppingCart,
  Tag,
  User,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { isLongShift, LONG_SHIFT_TEXT, nowStr } from '@/lib/format';
import { nameOf } from '@/lib/names';
import { cn } from '@/lib/utils';
import type { DesktopPage, Shift, SyncStatus } from '@/types';

const NAV_ITEMS: { id: DesktopPage; label: string; shortLabel: string; icon: typeof ShoppingCart }[] = [
  { id: 'pos', label: 'ขายสินค้า', shortLabel: 'ขาย', icon: ShoppingCart },
  { id: 'history', label: 'ประวัติบิล', shortLabel: 'บิล', icon: History },
  { id: 'stock', label: 'สต๊อกสินค้า', shortLabel: 'สต๊อก', icon: Boxes },
  { id: 'products', label: 'สินค้า', shortLabel: 'สินค้า', icon: Tag },
  { id: 'categories', label: 'หมวดหมู่', shortLabel: 'หมวดหมู่', icon: FolderOpen },
  { id: 'settings', label: 'ตั้งค่า', shortLabel: 'ตั้งค่า', icon: Settings },
];

interface SidebarProps {
  page: DesktopPage;
  onNavigate: (page: DesktopPage) => void;
  syncStatus: SyncStatus | null;
  activeShift: Shift | null;
  onOpenShiftModal: () => void;
  onRequestLogout: () => void;
  onSyncNow: () => void;
  version: string;
  updateAvailable: string | null;
  onInstallUpdate: () => void;
}

export function Sidebar({
  page,
  onNavigate,
  syncStatus,
  activeShift,
  onOpenShiftModal,
  onRequestLogout,
  onSyncNow,
  version,
  updateAvailable,
  onInstallUpdate,
}: SidebarProps) {
  const syncing = syncStatus?.state === 'syncing';
  const offline = syncStatus?.state === 'offline' || syncStatus?.state === 'error';
  const role = syncStatus?.account_role || '';
  const isStaff = role === 'staff';
  const navItems = isStaff ? NAV_ITEMS.filter((item) => item.id !== 'categories') : NAV_ITEMS;
  const mustSummarize = isStaff && Boolean(activeShift);
  const longShift = Boolean(activeShift && isLongShift(activeShift.opened_at, nowStr()));
  const roleMeta =
    role === 'admin'
      ? { label: 'แอดมิน', cls: 'bg-violet-500/20 text-violet-300 border-violet-400/30', Icon: Shield }
      : role === 'staff'
        ? { label: 'พนักงาน', cls: 'bg-sky-500/20 text-sky-300 border-sky-400/30', Icon: User }
        : { label: 'เจ้าของร้าน', cls: 'bg-amber-500/20 text-amber-300 border-amber-400/30', Icon: Crown };
  const RoleIcon = roleMeta.Icon;

  return (
    <>
      {/* Mobile Top Bar (< md) — with iOS safe-area top padding */}
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-slate-900 pt-[env(safe-area-inset-top)] text-white md:hidden">
        <div className="flex h-13 items-center justify-between gap-2 px-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <Package className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-bold leading-tight">
                {syncStatus?.shop?.name || 'PackPOS'}
              </div>
              <div className="flex items-center gap-1.5 truncate text-[11px] text-slate-400">
                <span className="truncate">
                  {syncStatus?.shop
                    ? `${syncStatus.shop.code}${syncStatus.username ? ` · ${nameOf(syncStatus.username)}` : ''}`
                    : `v${version}`}
                </span>
                {syncStatus?.username && (
                  <span
                    className={cn(
                      'inline-flex shrink-0 items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none',
                      roleMeta.cls
                    )}
                  >
                    <RoleIcon className="h-2.5 w-2.5" />
                    {roleMeta.label}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              onClick={onOpenShiftModal}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors active:scale-95',
                activeShift
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-slate-800 text-emerald-400'
              )}
              title="สรุปยอดการทำงาน"
            >
              {activeShift ? (
                <ClipboardCheck className="h-3.5 w-3.5" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              <span>{activeShift ? 'สรุปยอด' : 'สรุปแล้ว'}</span>
              {longShift && <TriangleAlert className="h-3.5 w-3.5 text-amber-400" />}
            </button>

            <button
              onClick={onRequestLogout}
              className={cn(
                'inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-medium transition-colors active:scale-95',
                mustSummarize
                  ? 'bg-slate-800/70 text-slate-500'
                  : 'bg-rose-500/20 text-rose-300'
              )}
              title={mustSummarize ? 'กรุณากดสรุปยอดก่อนออกจากระบบ' : 'ออกจากระบบ'}
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>

            <button
              onClick={onSyncNow}
              disabled={syncing}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors active:scale-95 disabled:opacity-50"
            >
            {offline ? (
              <CloudOff className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <Cloud className="h-3.5 w-3.5 text-emerald-400" />
            )}
            <span>
              {syncing
                ? 'ซิงค์...'
                : offline
                  ? 'ออฟไลน์'
                  : syncStatus?.pending
                    ? `รอ ${syncStatus.pending}`
                    : 'ซิงค์แล้ว'}
            </span>
              <RefreshCw className={cn('h-3 w-3 text-slate-400', syncing && 'animate-spin')} />
            </button>
          </div>
        </div>
      </header>

      {/* Tablet Icon Rail (md) / Desktop Sidebar (lg+) */}
      <aside className="hidden shrink-0 flex-col border-r border-slate-800 bg-slate-900 text-slate-200 md:flex md:w-[72px] lg:w-52">
        <div className="flex items-center justify-center gap-2.5 border-b border-slate-800 px-3 py-4 lg:justify-start lg:px-4">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400">
            <Package className="h-5 w-5" />
          </div>
          <div className="hidden min-w-0 lg:block">
            <div className="text-base font-bold leading-tight text-white">PackPOS</div>
            {syncStatus?.shop && (
              <div className="truncate text-xs text-slate-400">
                {syncStatus.shop.name} ({syncStatus.shop.code})
              </div>
            )}
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-2 lg:p-2.5">
          {navItems.map(({ id, label, shortLabel, icon: Icon }) => {
            const active = page === id;
            return (
              <button
                key={id}
                onClick={() => onNavigate(id)}
                title={label}
                className={cn(
                  'flex w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-xl px-2 py-2.5 text-[11px] font-medium transition-all lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:py-2.5 lg:text-sm',
                  active
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                )}
              >
                <Icon className="h-5 w-5 shrink-0 lg:h-4 lg:w-4" />
                <span className="lg:hidden">{shortLabel}</span>
                <span className="hidden lg:inline">{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="space-y-2 border-t border-slate-800 p-2 text-xs lg:p-3">
          {syncStatus?.username && (
            <div
              title={`เข้าสู่ระบบ: ${nameOf(syncStatus.username)} (${roleMeta.label})${activeShift ? ` · เข้างาน ${activeShift.opened_at}` : ''}`}
              className="flex items-center justify-center gap-2 rounded-xl bg-slate-800/60 px-2 py-2 text-slate-300 lg:justify-start lg:px-2.5"
            >
              <RoleIcon
                className={cn(
                  'h-4 w-4 shrink-0',
                  role === 'admin'
                    ? 'text-violet-400'
                    : role === 'staff'
                      ? 'text-sky-400'
                      : 'text-amber-400'
                )}
              />
              <div className="hidden min-w-0 flex-1 lg:block">
                <div className="flex items-center gap-1.5">
                  <span className="truncate font-medium text-white">{nameOf(syncStatus.username)}</span>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <span
                    className={cn(
                      'inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold leading-none',
                      roleMeta.cls
                    )}
                  >
                    {roleMeta.label}
                  </span>
                  {activeShift && (
                    <span className="truncate text-[10px] text-slate-400">
                      {activeShift.opened_at.slice(11, 16)}
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}

          <button
            onClick={onOpenShiftModal}
            title={
              longShift
                ? `กะนี้${LONG_SHIFT_TEXT}`
                : activeShift
                  ? 'คลิกเพื่อสรุปยอดการทำงาน'
                  : 'สรุปยอดเรียบร้อยแล้ว'
            }
            className={cn(
              'flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-2 py-2 font-medium transition-colors lg:justify-between lg:px-2.5',
              activeShift
                ? 'bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600/30'
                : 'bg-slate-800/80 text-emerald-400 hover:bg-slate-800'
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {activeShift ? (
                <ClipboardCheck className="h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              )}
              <span className="hidden truncate lg:inline">
                {activeShift ? 'สรุปยอด' : 'สรุปยอดแล้ว'}
              </span>
              {longShift && <TriangleAlert className="h-4 w-4 shrink-0 text-amber-400" />}
            </div>
          </button>

          <button
            onClick={onRequestLogout}
            title={mustSummarize ? 'กรุณากดปุ่ม สรุปยอด ก่อนออกจากระบบ' : 'ออกจากระบบ'}
            className={cn(
              'flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-2 py-2 font-medium transition-colors lg:justify-between lg:px-2.5',
              mustSummarize
                ? 'bg-slate-800/50 text-slate-500 hover:bg-slate-800/80'
                : 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <LogOut className="h-4 w-4 shrink-0" />
              <span className="hidden truncate lg:inline">ออกจากระบบ</span>
            </div>
          </button>

          {updateAvailable && (
            <Button
              size="sm"
              onClick={onInstallUpdate}
              title={`อัปเดตเป็น v${updateAvailable}`}
              className="w-full bg-emerald-600 px-2 text-white hover:bg-emerald-500"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden lg:inline">อัปเดต v{updateAvailable}</span>
            </Button>
          )}

          <button
            onClick={onSyncNow}
            disabled={syncing}
            title="คลิกเพื่อซิงค์ทันที"
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-slate-800/80 px-2 py-2 text-slate-300 transition-colors hover:bg-slate-800 disabled:opacity-50 lg:justify-between lg:px-2.5"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {offline ? (
                <CloudOff className="h-4 w-4 shrink-0 text-amber-400" />
              ) : (
                <Cloud className="h-4 w-4 shrink-0 text-emerald-400" />
              )}
              <span className="hidden truncate lg:inline">
                {syncing
                  ? 'กำลังซิงค์...'
                  : offline
                    ? 'ออฟไลน์'
                    : syncStatus?.pending
                      ? `รอส่ง ${syncStatus.pending}`
                      : 'ซิงค์แล้ว'}
              </span>
            </div>
            <RefreshCw className={cn('hidden h-3.5 w-3.5 text-slate-400 lg:block', syncing && 'animate-spin')} />
          </button>

          {syncStatus?.license && syncStatus.license.state !== 'active' && (
            <Badge
              variant={syncStatus.license.read_only ? 'void' : 'warn'}
              className="hidden w-full justify-center lg:inline-flex"
            >
              {syncStatus.license.state === 'expiring'
                ? `ใกล้หมดอายุ (${syncStatus.license.days_left} วัน)`
                : syncStatus.license.state === 'grace'
                  ? `ผ่อนผันอีก ${syncStatus.license.grace_left} วัน`
                  : 'สิทธิ์หมดอายุ (ดูได้อย่างเดียว)'}
            </Badge>
          )}

          <div className="hidden text-center text-[11px] text-slate-500 lg:block">
            v{version} · by Thanawat
          </div>
        </div>
      </aside>

      {/* Mobile Bottom Navigation Bar (< md) */}
      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
        <div className="grid grid-cols-5 px-1 py-1">
          {navItems.map(({ id, shortLabel, icon: Icon }) => {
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
                <span className={cn(active && 'font-semibold')}>{shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
