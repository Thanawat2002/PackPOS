import { useCallback, useEffect, useMemo, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { Header } from '@/components/Header';
import { HoursPage } from '@/components/HoursPage';
import { LoginView } from '@/components/LoginView';
import { OverviewPage } from '@/components/OverviewPage';
import { ProfitPage } from '@/components/ProfitPage';
import { SalesPage } from '@/components/SalesPage';
import { ShiftsPage } from '@/components/ShiftsPage';
import { ShopsPage } from '@/components/ShopsPage';
import { StaffPage } from '@/components/StaffPage';
import { StockPage } from '@/components/StockPage';
import { StorePickerView } from '@/components/StorePickerView';
import {
  clearSession,
  createApi,
  getActiveShop,
  getRole,
  getToken,
  getUserShops,
  getUsername,
  saveSession,
  setActiveShopStorage,
  type ActiveStoreSelection,
} from '@/lib/api';
import { setNames } from '@/lib/names';
import type { MeResponse, PageId, Shop, ShopBrief, UserRole } from '@/types';

const VALID_PAGES: PageId[] = ['overview', 'stock', 'sales', 'profit', 'shifts', 'hours', 'staff', 'shops'];

function pageFromHash(role: UserRole): PageId {
  const h = window.location.hash.slice(1) as PageId;
  if (role === 'shop' && h === 'shops') return 'overview';
  if (role === 'admin' && h === 'staff') return 'overview';
  return VALID_PAGES.includes(h) ? h : 'overview';
}

export default function App() {
  const [authed, setAuthed] = useState(() => Boolean(getToken()));
  const [username, setUsername] = useState(() => getUsername());
  const [role, setRole] = useState<UserRole>(() => getRole());
  const [userShops, setUserShops] = useState<ShopBrief[]>(() => getUserShops());
  const [activeShop, setActiveShop] = useState<ActiveStoreSelection>(() =>
    getToken() && getRole() === 'shop' ? getActiveShop() : null
  );
  const [meLoaded, setMeLoaded] = useState(false);
  const [page, setPage] = useState<PageId>(() => pageFromHash(getRole()));
  const [shops, setShops] = useState<Shop[]>([]);

  const [, bumpNames] = useState(0);

  const logout = useCallback(() => {
    const token = getToken();
    clearSession();
    setAuthed(false);
    setUsername('');
    setRole('admin');
    setUserShops([]);
    setActiveShop(null);
    setShops([]);
    if (token) {
      fetch('/api/admin/logout', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token },
      }).catch(() => {});
    }
  }, []);

  const api = useMemo(
    () =>
      createApi({
        onUnauthorized: () => {
          clearSession();
          setAuthed(false);
          setUsername('');
          setRole('admin');
          setUserShops([]);
          setActiveShop(null);
        },
        onError: (msg) => toast.error(msg),
      }),
    []
  );

  // จำร้านที่เลือกไว้ refresh แล้วจะได้ไม่ต้องเลือกใหม่ (ล้างเมื่อออกจากระบบหรือกดสลับร้าน)
  useEffect(() => setActiveShopStorage(activeShop), [activeShop]);

  const reloadShops = useCallback(async () => {
    const d = await api<{ ok: true; shops: Shop[] }>('/shops');
    setShops(d.shops);
    return d.shops;
  }, [api]);

  const reloadNames = useCallback(async () => {
    const d = await api<{ ok: true; names: Record<string, string> }>('/names');
    setNames(d.names);
    bumpNames((n) => n + 1);
  }, [api]);

  const ensureShops = useCallback(async () => {
    if (role === 'shop') {
      if (activeShop === 'ALL') return userShops;
      if (activeShop) return [activeShop];
    }
    if (shops.length) return shops;
    return reloadShops();
  }, [role, activeShop, userShops, shops, reloadShops]);

  useEffect(() => {
    if (!authed) {
      setMeLoaded(false);
      return;
    }
    api<MeResponse>('/me')
      .then((me) => {
        const nextRole: UserRole = me.role === 'shop' ? 'shop' : 'admin';
        const list = me.shops?.length ? me.shops : me.shop ? [me.shop] : [];
        setUsername(me.username || '');
        setRole(nextRole);
        setUserShops(list);
        saveSession(getToken(), me.username || '', nextRole, list);
        if (nextRole === 'shop') {
          setPage((p) => (p === 'shops' ? 'overview' : p));
          setActiveShop((cur) => {
            if (cur === 'ALL' && list.length > 1) return 'ALL';
            const same = cur && cur !== 'ALL' && list.find((s) => s.id === cur.id);
            return same || (list.length === 1 ? list[0] : null);
          });
        } else {
          setActiveShop(null);
        }
      })
      .catch(() => {})
      .finally(() => setMeLoaded(true));
    reloadShops().catch(() => {});
    reloadNames().catch(() => {});
  }, [authed, api, reloadShops, reloadNames]);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash(role));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [role]);

  function navigate(nextPage: PageId) {
    if (role === 'shop' && nextPage === 'shops') return;
    if (role === 'admin' && nextPage === 'staff') return;
    setPage(nextPage);
    window.location.hash = nextPage;
  }

  function handleLogin(
    token: string,
    user: string,
    nextRole: UserRole,
    nextShops: ShopBrief[]
  ) {
    saveSession(token, user, nextRole, nextShops);
    setUsername(user);
    setRole(nextRole);
    setUserShops(nextShops);
    if (nextRole === 'shop') {
      // ถ้ามีหลายร้าน ให้ขึ้นหน้าเลือกร้านก่อนทุกครั้งหลังล็อกอิน
      const auto = nextShops.length === 1 ? nextShops[0] : null;
      setActiveShop(auto);
      if (page === 'shops') {
        setPage('overview');
        window.location.hash = 'overview';
      }
    } else {
      setActiveShop(null);
    }
    setMeLoaded(true);
    setAuthed(true);
  }

  function handleSelectStore(shop: ShopBrief | 'ALL') {
    setActiveShop(shop);
  }

  function handleSwitchStore() {
    setActiveShop(null);
  }

  const scopedShops: Shop[] =
    role === 'shop'
      ? activeShop === 'ALL'
        ? userShops
        : activeShop
          ? [activeShop]
          : []
      : shops;
  const forcedShopId = role === 'shop' && activeShop && activeShop !== 'ALL' ? activeShop.id : null;

  return (
    <>
      {!authed ? (
        <LoginView onLogin={handleLogin} />
      ) : role === 'shop' && !activeShop ? (
        meLoaded || userShops.length > 1 ? (
          <StorePickerView
            username={username}
            shops={userShops}
            onSelect={handleSelectStore}
            onLogout={logout}
          />
        ) : (
          <div className="py-20 text-center text-sm text-muted-foreground">กำลังโหลดข้อมูลร้าน...</div>
        )
      ) : (
        <>
          <Header
            page={page}
            onNavigate={navigate}
            username={username}
            role={role}
            activeShop={activeShop}
            shopCount={userShops.length}
            canSwitchStore={role === 'shop' && userShops.length > 1}
            onSwitchStore={handleSwitchStore}
            onLogout={logout}
            onNameSaved={reloadNames}
          />
          <main className="mx-auto max-w-[1200px] p-3 pb-24 sm:p-5 md:pb-8">
            {page === 'overview' && (
              <OverviewPage
                api={api}
                shops={scopedShops}
                forcedShopId={forcedShopId}
                onShopsChange={role === 'admin' ? setShops : undefined}
              />
            )}
            {page === 'stock' && (
              <StockPage
                api={api}
                shops={scopedShops}
                forcedShopId={forcedShopId}
                ensureShops={ensureShops}
              />
            )}
            {page === 'sales' && (
              <SalesPage
                api={api}
                shops={scopedShops}
                forcedShopId={forcedShopId}
                ensureShops={ensureShops}
              />
            )}
            {page === 'profit' && <ProfitPage key={forcedShopId} api={api} shops={scopedShops} forcedShopId={forcedShopId} />}
            {page === 'shifts' && (
              <ShiftsPage
                api={api}
                shops={scopedShops}
                forcedShopId={forcedShopId}
                ensureShops={ensureShops}
              />
            )}
            {page === 'hours' && <HoursPage api={api} shops={scopedShops} forcedShopId={forcedShopId} />}
            {page === 'staff' && role === 'shop' && (
              <StaffPage
                api={api}
                ownerShops={userShops}
                activeShop={activeShop === 'ALL' ? null : activeShop}
                onNamesChanged={reloadNames}
              />
            )}
            {page === 'shops' && role === 'admin' && (
              <ShopsPage api={api} shops={shops} reloadShops={reloadShops} />
            )}
          </main>
        </>
      )}
      <Toaster position="bottom-center" richColors />
    </>
  );
}
