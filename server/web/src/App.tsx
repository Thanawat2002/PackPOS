import { useCallback, useEffect, useMemo, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { Header } from '@/components/Header';
import { LoginView } from '@/components/LoginView';
import { OverviewPage } from '@/components/OverviewPage';
import { SalesPage } from '@/components/SalesPage';
import { ShopsPage } from '@/components/ShopsPage';
import { StockPage } from '@/components/StockPage';
import { clearSession, createApi, getToken, getUsername, saveSession } from '@/lib/api';
import type { PageId, Shop } from '@/types';

const VALID_PAGES: PageId[] = ['overview', 'stock', 'sales', 'shops'];

function pageFromHash(): PageId {
  const h = window.location.hash.slice(1) as PageId;
  return VALID_PAGES.includes(h) ? h : 'overview';
}

export default function App() {
  const [authed, setAuthed] = useState(() => Boolean(getToken()));
  const [username, setUsername] = useState(() => getUsername());
  const [page, setPage] = useState<PageId>(pageFromHash);
  const [shops, setShops] = useState<Shop[]>([]);

  const logout = useCallback(() => {
    const token = getToken();
    clearSession();
    setAuthed(false);
    setUsername('');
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
        },
        onError: (msg) => toast.error(msg),
      }),
    []
  );

  const reloadShops = useCallback(async () => {
    const d = await api<{ ok: true; shops: Shop[] }>('/shops');
    setShops(d.shops);
    return d.shops;
  }, [api]);

  const ensureShops = useCallback(async () => {
    if (shops.length) return shops;
    return reloadShops();
  }, [shops, reloadShops]);

  useEffect(() => {
    if (authed) {
      reloadShops().catch(() => {});
    }
  }, [authed, reloadShops]);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function navigate(nextPage: PageId) {
    setPage(nextPage);
    window.location.hash = nextPage;
  }

  function handleLogin(token: string, user: string) {
    saveSession(token, user);
    setUsername(user);
    setAuthed(true);
  }

  return (
    <>
      {!authed ? (
        <LoginView onLogin={handleLogin} />
      ) : (
        <>
          <Header
            page={page}
            onNavigate={navigate}
            username={username}
            onLogout={logout}
          />
          <main className="mx-auto max-w-[1200px] p-3 sm:p-5">
            {page === 'overview' && (
              <OverviewPage api={api} shops={shops} onShopsChange={setShops} />
            )}
            {page === 'stock' && (
              <StockPage api={api} shops={shops} ensureShops={ensureShops} />
            )}
            {page === 'sales' && (
              <SalesPage api={api} shops={shops} ensureShops={ensureShops} />
            )}
            {page === 'shops' && (
              <ShopsPage api={api} shops={shops} reloadShops={reloadShops} />
            )}
          </main>
        </>
      )}
      <Toaster position="bottom-center" richColors />
    </>
  );
}
