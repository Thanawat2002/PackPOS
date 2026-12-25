import { describe, expect, test } from 'bun:test';
import worker from '../index.js';

const mockEnv = {
  MIN_APP_VERSION: '2.0.5',
  DB: {
    prepare: () => ({
      bind: () => ({
        first: async () => null,
        all: async () => ({ results: [] }),
        run: async () => ({ meta: { changes: 0 } }),
      }),
      first: async () => null,
      all: async () => ({ results: [] }),
      run: async () => ({ meta: { changes: 0 } }),
    }),
    batch: async () => [],
  },
};

describe('server worker API guards', () => {
  test('GET /api/health returns ok and min_app_version', async () => {
    const res = await worker.fetch(new Request('https://example.com/api/health'), mockEnv);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.min_app_version).toBe('2.0.5');
  });

  test('POST /api/push rejects app versions below MIN_APP_VERSION with HTTP 426', async () => {
    const res = await worker.fetch(
      new Request('https://example.com/api/push', {
        method: 'POST',
        headers: { 'x-app-version': '2.0.4', 'content-type': 'application/json' },
        body: JSON.stringify({ changes: {} }),
      }),
      mockEnv
    );
    expect(res.status).toBe(426);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toContain('2.0.5');
  });

  test('POST /api/push allows >= MIN_APP_VERSION past version gate (returns 401 without token)', async () => {
    const res = await worker.fetch(
      new Request('https://example.com/api/push', {
        method: 'POST',
        headers: { 'x-app-version': '2.0.7', 'content-type': 'application/json' },
        body: JSON.stringify({ changes: {} }),
      }),
      mockEnv
    );
    expect(res.status).toBe(401);
  });
});
