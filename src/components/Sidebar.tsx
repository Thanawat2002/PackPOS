import {
  Boxes,
  Cloud,
  CloudOff,
  Download,
  History,
  Package,
  RefreshCw,
  Settings,
  ShoppingCart,
  Tag,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { DesktopPage, SyncStatus } from '@/types';

const NAV_ITEMS: { id: DesktopPage; label: string; shortLabel: string; icon: typeof ShoppingCart }[] = [
  { id: 'pos', label: 'ขายสินค้า', shortLabel: 'ขาย', icon: ShoppingCart },
  { id: 'stock', label: 'สต๊อกสินค้า', shortLabel: 'สต๊อก', icon: Boxes },
  { id: 'products', label: 'สินค้า', shortLabel: 'สินค้า', icon: Tag },
  { id: 'history', label: 'ประวัติการขาย', shortLabel: 'บิล', icon: History },
  { id: 'settings', label: 'ตั้งค่า', shortLabel: 'ตั้งค่า', icon: Settings },
];

interface SidebarProps {
  page: DesktopPage;
  onNavigate: (page: DesktopPage) => void;
  syncStatus: SyncStatus | null;
  onSyncNow: () => void;
  version: string;
  updateAvailable: string | null;
  onInstallUpdate: () => void;
}

export function Sidebar({
  page,
  onNavigate,
  syncStatus,
  onSyncNow,
  version,
  updateAvailable,
  onInstallUpdate,
}: SidebarProps) {
  const syncing = syncStatus?.state === 'syncing';
  const offline = syncStatus?.state === 'offline' || syncStatus?.state === 'error';

  return (
    <>
      {/* Mobile Top Bar (< md) */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-2 bg-slate-900 px-3 py-2.5 text-white md:hidden">
        <div className="flex min-w-0 items-center gap-2">
          <Package className="h-5 w-5 shrink-0 text-emerald-400" />
          <div className="min-w-0">
            <div className="truncate text-sm font-bold leading-tight">PackPOS</div>
            {syncStatus?.shop && (
              <div className="truncate text-[11px] text-slate-400">
                {syncStatus.shop.name} ({syncStatus.shop.code})
              </div>
            )}
          </div>
        </div>
        <button
          onClick={onSyncNow}
          disabled={syncing}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 disabled:opacity-50"
        >
          {offline ? (
            <CloudOff className="h-3.5 w-3.5 text-amber-400" />
          ) : (
            <Cloud className="h-3.5 w-3.5 text-emerald-400" />
          )}
          <span>
            {syncing ? 'ซิงค์...' : offline ? 'ออฟไลน์' : syncStatus?.pending ? `รอ ${syncStatus.pending}` : 'ซิงค์แล้ว'}
          </span>
          <RefreshCw className={cn('h-3 w-3', syncing && 'animate-spin')} />
        </button>
      </header>

      {/* Desktop / Tablet Sidebar (>= md) */}
      <aside className="hidden w-56 shrink-0 flex-col bg-slate-900 text-slate-200 md:flex">
        <div className="flex items-center gap-2.5 border-b border-slate-800 px-4 py-4">
          <Package className="h-6 w-6 text-emerald-400" />
          <div className="min-w-0">
            <div className="text-base font-bold leading-tight text-white">PackPOS</div>
            {syncStatus?.shop && (
              <div className="truncate text-xs text-slate-400">
                {syncStatus.shop.name} ({syncStatus.shop.code})
              </div>
            )}
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-2.5">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => onNavigate(id)}
              className={cn(
                'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                page === id
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {label}
            </button>
          ))}
        </nav>

        <div className="space-y-2 border-t border-slate-800 p-3 text-xs">
          {updateAvailable && (
            <Button
              size="sm"
              onClick={onInstallUpdate}
              className="w-full bg-emerald-600 text-white hover:bg-emerald-500"
            >
              <Download className="h-3.5 w-3.5" />
              อัปเดตเป็น v{updateAvailable}
            </Button>
          )}

          <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-800/80 px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {offline ? (
                <CloudOff className="h-3.5 w-3.5 shrink-0 text-amber-400" />
              ) : (
                <Cloud className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              )}
              <span className="truncate text-slate-300">
                {syncing
                  ? 'กำลังซิงค์...'
                  : offline
                  ? 'ออฟไลน์'
                  : syncStatus?.pending
                  ? `รอส่ง ${syncStatus.pending}`
                  : 'ซิงค์แล้ว'}
              </span>
            </div>
            <button
              onClick={onSyncNow}
              disabled={syncing}
              title="ซิงค์ทันที"
              className="cursor-pointer rounded p-1 text-slate-400 hover:bg-slate-700 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', syncing && 'animate-spin')} />
            </button>
          </div>

          {syncStatus?.license && syncStatus.license.state !== 'active' && (
            <Badge
              variant={syncStatus.license.read_only ? 'void' : 'warn'}
              className="w-full justify-center"
            >
              {syncStatus.license.state === 'expiring'
                ? `ใกล้หมดอายุ (${syncStatus.license.days_left} วัน)`
                : syncStatus.license.state === 'grace'
                ? `ผ่อนผันอีก ${syncStatus.license.grace_left} วัน`
                : 'สิทธิ์หมดอายุ (ดูได้อย่างเดียว)'}
            </Badge>
          )}

          <div className="text-center text-[11px] text-slate-500">v{version} · by Thanawat</div>
        </div>
      </aside>

      {/* Mobile Bottom Navigation Bar (< md) */}
      <nav className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-slate-800 bg-slate-900 pb-[env(safe-area-inset-bottom)] text-slate-300 md:hidden">
        {NAV_ITEMS.map(({ id, shortLabel, icon: Icon }) => (
          <button
            key={id}
            onClick={() => onNavigate(id)}
            className={cn(
              'flex min-h-[56px] cursor-pointer flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors',
              page === id ? 'text-emerald-400' : 'text-slate-400'
            )}
          >
            <Icon className="h-5 w-5" />
            <span>{shortLabel}</span>
          </button>
        ))}
      </nav>
    </>
  );
}
