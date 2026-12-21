import { useState, type FormEvent } from 'react';
import { Package } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import type { ShopBrief, UserRole } from '@/types';

interface LoginViewProps {
  onLogin: (token: string, username: string, role: UserRole, shops: ShopBrief[]) => void;
}

export function LoginView({ onLogin }: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      }).catch(() => null);

      if (!res) {
        setError('เชื่อมต่อระบบไม่ได้');
        return;
      }
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        username?: string;
        role?: UserRole;
        shop?: ShopBrief | null;
        shops?: ShopBrief[];
        error?: string;
      };
      if (!data.ok || !data.token || !data.username) {
        setPassword('');
        setError(data.error || 'เข้าสู่ระบบไม่สำเร็จ');
        return;
      }
      setPassword('');
      const shopList = data.shops?.length ? data.shops : data.shop ? [data.shop] : [];
      onLogin(data.token, data.username, data.role === 'shop' ? 'shop' : 'admin', shopList);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto mt-[12vh] max-w-[380px] px-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-2xl font-bold">
            <Package className="h-6 w-6 text-emerald-700" />
            PackPOS
          </CardTitle>
          <CardDescription>เข้าสู่ระบบเพื่อดูยอดขาย สต๊อก และประวัติบิล</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="grid gap-2.5">
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="ชื่อผู้ใช้"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
            />
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="รหัสผ่าน"
              autoComplete="current-password"
              required
            />
            <Button type="submit" disabled={busy} className="w-full">
              เข้าสู่ระบบ
            </Button>
            <div className="min-h-[1.5em] text-sm text-red-700">{error}</div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
