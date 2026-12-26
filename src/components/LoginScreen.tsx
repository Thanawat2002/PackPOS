import { useEffect, useRef, useState, type FormEvent } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ChevronDown, Package, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import { forgetUser, loadRemembered, saveRemembered } from '@/lib/remember';
import { cn } from '@/lib/utils';
import type { ShopInfo } from '@/types';

interface LoginScreenProps {
  version: string;
  onConnected: () => void;
  /** มีค่าเมื่อเครื่องนี้ต้องเข้าสู่ระบบใหม่ในสาขาเดิม โดยข้อมูลในเครื่องยังอยู่ */
  relogin?: { shop: ShopInfo; username: string; pending: number; onLogout: () => void };
}

export function LoginScreen({ version, onConnected, relogin }: LoginScreenProps) {
  const [saved] = useState(loadRemembered);
  const [username, setUsername] = useState(relogin ? relogin.username : saved.users[0] || '');
  const [users, setUsers] = useState(saved.users);
  const [listOpen, setListOpen] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const userBoxRef = useRef<HTMLDivElement>(null);
  const [remember, setRemember] = useState(saved.remember);
  const [password, setPassword] = useState('');
  const [shops, setShops] = useState<ShopInfo[] | null>(null);
  const [shopCode, setShopCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canPick = !relogin && !shops && users.length > 0;

  useEffect(() => {
    if (!listOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!userBoxRef.current?.contains(e.target as Node)) setListOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setListOpen(false);
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [listOpen]);

  function pickUser(name: string) {
    setUsername(name);
    setPassword('');
    setError('');
    setListOpen(false);
    passwordRef.current?.focus();
  }

  function removeUser(name: string) {
    setUsers(forgetUser(name));
    if (username === name) setUsername('');
  }

  async function connect(code: string) {
    await api.syncConnect({ username: username.trim(), password, shop_code: code });
    if (!relogin) saveRemembered(username, remember);
    onConnected();
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (!shops) {
        const list = await api.syncShops({ username: username.trim(), password });
        if (!list.length) {
          setError('ไม่พบสาขาที่สามารถเชื่อมต่อได้');
          return;
        }
        if (relogin) {
          // ต้องเป็นสาขาเดิมเท่านั้น เพราะการเปลี่ยนสาขาจะล้างข้อมูลในเครื่อง
          if (!list.some((s) => s.code === relogin.shop.code)) {
            setError(`บัญชีนี้ไม่มีสิทธิ์ในสาขา ${relogin.shop.name} (${relogin.shop.code})`);
            return;
          }
          await connect(relogin.shop.code);
          return;
        }
        if (list.length === 1) {
          await connect(list[0].code);
          return;
        }
        setShops(list);
        setShopCode(list[0].code);
      } else {
        await connect(shopCode);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (!relogin) return;
    if (!(await api.confirm('ข้อมูลร้านในเครื่องนี้จะถูกล้าง ต้องการออกจากระบบใช่หรือไม่?', 'ออกจากระบบ'))) {
      return;
    }
    setBusy(true);
    try {
      await api.syncLogout();
      relogin.onLogout();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-[380px]">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-2xl font-bold">
            <Package className="h-6 w-6 text-emerald-700" />
            PackPOS
          </CardTitle>
          <CardDescription>
            {relogin
              ? `เซสชันของเครื่องนี้ใช้ไม่ได้แล้ว กรุณาเข้าสู่ระบบสาขา ${relogin.shop.name} (${relogin.shop.code}) อีกครั้ง ข้อมูลในเครื่องยังอยู่ครบ${
                  relogin.pending > 0 ? ` และมี ${relogin.pending} รายการรอส่ง` : ''
                }`
              : 'เข้าสู่ระบบเพื่อเชื่อมต่อสาขาและเริ่มใช้งาน'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="grid gap-3">
            <div ref={userBoxRef} className="relative grid gap-1 text-xs font-medium text-slate-600">
              <label htmlFor="login-username">ชื่อผู้ใช้</label>
              <div className="relative">
                <Input
                  id="login-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  disabled={Boolean(shops)}
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  className={cn(canPick && 'pr-10')}
                  required
                />
                {canPick && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setListOpen((o) => !o)}
                    aria-expanded={listOpen}
                    aria-label="เลือกชื่อที่จำไว้"
                    className="absolute inset-y-0 right-0 flex w-10 cursor-pointer items-center justify-center text-slate-500 hover:text-slate-900"
                  >
                    <ChevronDown className={cn('h-4 w-4 transition-transform', listOpen && 'rotate-180')} />
                  </button>
                )}
              </div>
              {canPick && listOpen && (
                <ul
                  aria-label="ชื่อที่จำไว้"
                  className="absolute inset-x-0 top-full z-10 mt-1 max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg"
                >
                  {users.map((u) => (
                    <li key={u} className={cn('flex items-center rounded-lg hover:bg-slate-100', u === username && 'bg-emerald-50')}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => pickUser(u)}
                        className={cn(
                          'min-w-0 flex-1 cursor-pointer truncate px-3 py-2.5 text-left text-sm',
                          u === username ? 'font-semibold text-emerald-800' : 'text-slate-900'
                        )}
                      >
                        {u}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => removeUser(u)}
                        aria-label={`เลิกจำ ${u}`}
                        title="เลิกจำชื่อนี้"
                        className="cursor-pointer p-3 text-slate-400 hover:text-red-600"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              รหัสผ่าน
              <Input
                ref={passwordRef}
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={Boolean(shops)}
                autoComplete="current-password"
                autoFocus={Boolean(username)}
                required
              />
            </label>
            {!relogin && !shops && (
              <label className="flex w-fit cursor-pointer items-center gap-2 text-sm text-slate-600">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                  className="h-4 w-4 accent-emerald-600"
                />
                จำชื่อผู้ใช้
              </label>
            )}
            {shops && (
              <label className="grid gap-1 text-xs font-medium text-slate-600">
                เลือกสาขา
                <Select
                  value={shopCode}
                  onChange={(e) => setShopCode(e.target.value)}
                  className="w-full"
                >
                  {shops.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name} ({s.code})
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {error && <div className="text-sm text-red-700">{error}</div>}
            <div className="flex gap-2">
              {shops && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShops(null);
                    setError('');
                  }}
                >
                  เปลี่ยนบัญชี
                </Button>
              )}
              <Button type="submit" disabled={busy} className="flex-1">
                {busy ? 'กำลังเชื่อมต่อ...' : shops ? 'เชื่อมต่อสาขานี้' : 'เข้าสู่ระบบ'}
              </Button>
            </div>
            {relogin && relogin.pending === 0 && (
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={handleLogout}>
                ออกจากระบบและล้างข้อมูลในเครื่อง
              </Button>
            )}
            <div className="pt-1 text-center text-xs text-muted-foreground">
              PackPOS v{version} · by Thanawat
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

interface ReloginScreenProps {
  open: boolean;
  version: string;
  shop: ShopInfo | null;
  username: string;
  pending: number;
  onConnected: () => void;
  onLogout: () => void;
}

/** คลุมทั้งจอโดยไม่ปิดหน้าข้างหลัง ตะกร้าที่ขายค้างอยู่จึงไม่หาย */
export function ReloginScreen({
  open,
  version,
  shop,
  username,
  pending,
  onConnected,
  onLogout,
}: ReloginScreenProps) {
  if (!shop) return null;
  return (
    <DialogPrimitive.Root open={open}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-[60] overflow-y-auto bg-background focus:outline-none"
        >
          <DialogPrimitive.Title className="sr-only">เข้าสู่ระบบอีกครั้ง</DialogPrimitive.Title>
          <LoginScreen
            version={version}
            onConnected={onConnected}
            relogin={{ shop, username, pending, onLogout }}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
