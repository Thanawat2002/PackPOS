import type { ApiFn, ShopBrief, UserRole } from '@/types';

export const TOKEN_KEY = 'packpos_admin_session';

// ล้าง key เก่าสมัยที่ยังเข้าด้วย admin token
localStorage.removeItem('packpos_admin_token');

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function getUsername(): string {
  return localStorage.getItem(TOKEN_KEY + '_user') || '';
}

export function getRole(): UserRole {
  return localStorage.getItem(TOKEN_KEY + '_role') === 'shop' ? 'shop' : 'admin';
}

export function getUserShops(): ShopBrief[] {
  try {
    const raw = localStorage.getItem(TOKEN_KEY + '_shops');
    return raw ? (JSON.parse(raw) as ShopBrief[]) : [];
  } catch {
    return [];
  }
}

export type ActiveStoreSelection = ShopBrief | 'ALL' | null;

export function getActiveShop(): ActiveStoreSelection {
  try {
    const raw = localStorage.getItem(TOKEN_KEY + '_active_shop');
    if (!raw) return null;
    if (raw === 'ALL') return 'ALL';
    return JSON.parse(raw) as ShopBrief;
  } catch {
    return null;
  }
}

export function setActiveShopStorage(shop: ActiveStoreSelection): void {
  if (shop === 'ALL') {
    localStorage.setItem(TOKEN_KEY + '_active_shop', 'ALL');
  } else if (shop) {
    localStorage.setItem(TOKEN_KEY + '_active_shop', JSON.stringify(shop));
  } else {
    localStorage.removeItem(TOKEN_KEY + '_active_shop');
  }
}

export function saveSession(
  token: string,
  username: string,
  role: UserRole = 'admin',
  shops: ShopBrief[] = []
): void {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(TOKEN_KEY + '_user', username);
  localStorage.setItem(TOKEN_KEY + '_role', role);
  if (shops.length) {
    localStorage.setItem(TOKEN_KEY + '_shops', JSON.stringify(shops));
  } else {
    localStorage.removeItem(TOKEN_KEY + '_shops');
  }
}

export function clearSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY + '_user');
  localStorage.removeItem(TOKEN_KEY + '_role');
  localStorage.removeItem(TOKEN_KEY + '_shop');
  localStorage.removeItem(TOKEN_KEY + '_shops');
  localStorage.removeItem(TOKEN_KEY + '_active_shop');
}

interface CreateApiOptions {
  onUnauthorized?: () => void;
  onError?: (msg: string) => void;
}

export function createApi({ onUnauthorized, onError }: CreateApiOptions): ApiFn {
  return async function api<T = Record<string, unknown>>(
    path: string,
    opts: RequestInit = {}
  ): Promise<T> {
    const res = await fetch('/api/admin' + path, {
      ...opts,
      headers: {
        authorization: 'Bearer ' + getToken(),
        'content-type': 'application/json',
        ...(opts.headers || {}),
      },
    });
    const data = (await res
      .json()
      .catch(() => ({ ok: false, error: 'server ตอบกลับไม่ถูกต้อง' }))) as {
      ok?: boolean;
      error?: string;
    };
    if (res.status === 401) {
      onUnauthorized?.();
      throw new Error(data.error || 'กรุณาเข้าสู่ระบบใหม่');
    }
    if (!data.ok) {
      onError?.(data.error || 'เกิดข้อผิดพลาด');
      throw new Error(data.error || 'เกิดข้อผิดพลาด');
    }
    return data as T;
  };
}
