import type { ApiFn } from '@/types';

export const TOKEN_KEY = 'packpos_admin_session';

// ล้าง key เก่าสมัยที่ยังเข้าด้วย admin token
localStorage.removeItem('packpos_admin_token');

export function getToken(): string {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function getUsername(): string {
  return localStorage.getItem(TOKEN_KEY + '_user') || '';
}

export function saveSession(token: string, username: string): void {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(TOKEN_KEY + '_user', username);
}

export function clearSession(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY + '_user');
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
