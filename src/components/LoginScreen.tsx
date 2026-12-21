import { useState, type FormEvent } from 'react';
import { Package } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { api } from '@/lib/api';
import type { ShopInfo } from '@/types';

interface LoginScreenProps {
  version: string;
  onConnected: () => void;
}

export function LoginScreen({ version, onConnected }: LoginScreenProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [shops, setShops] = useState<ShopInfo[] | null>(null);
  const [shopCode, setShopCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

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
        if (list.length === 1) {
          await api.syncConnect({
            username: username.trim(),
            password,
            shop_code: list[0].code,
          });
          onConnected();
          return;
        }
        setShops(list);
        setShopCode(list[0].code);
      } else {
        await api.syncConnect({
          username: username.trim(),
          password,
          shop_code: shopCode,
        });
        onConnected();
      }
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
          <CardDescription>เข้าสู่ระบบเพื่อเชื่อมต่อสาขาและเริ่มใช้งาน</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="grid gap-3">
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              ชื่อผู้ใช้
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={Boolean(shops)}
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </label>
            <label className="grid gap-1 text-xs font-medium text-slate-600">
              รหัสผ่าน
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={Boolean(shops)}
                autoComplete="current-password"
                required
              />
            </label>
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
            <div className="pt-1 text-center text-xs text-muted-foreground">
              PackPOS v{version} · by Thanawat
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
