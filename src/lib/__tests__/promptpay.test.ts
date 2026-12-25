import { describe, expect, test } from 'bun:test';
import { formatPromptPayId, generatePromptPayPayload } from '@/lib/promptpay';

describe('promptpay payload generator', () => {
  test('generates valid dynamic PromptPay payload for 10-digit mobile number with locked amount', () => {
    const payload = generatePromptPayPayload('0812345678', 20);
    expect(payload).not.toBeNull();
    expect(payload!.startsWith('000201010212')).toBe(true); // Dynamic QR (12)
    expect(payload).toContain('0066812345678'); // TH mobile format
    expect(payload).toContain('540520.00'); // Locked amount 20.00 THB
    expect(payload).toContain('5303764'); // THB currency
    expect(payload).toContain('5802TH');
    expect(payload!.slice(-8, -4)).toBe('6304'); // CRC tag
  });

  test('generates valid static PromptPay payload for 13-digit Tax ID without amount', () => {
    const payload = generatePromptPayPayload('1-2345-67890-12-3');
    expect(payload).not.toBeNull();
    expect(payload!.startsWith('000201010211')).toBe(true); // Static QR (11)
    expect(payload).toContain('02131234567890123');
    expect(payload).not.toContain('540');
  });

  test('returns null for invalid PromptPay IDs', () => {
    expect(generatePromptPayPayload('')).toBeNull();
    expect(generatePromptPayPayload('12345')).toBeNull();
    expect(generatePromptPayPayload('1812345678')).toBeNull(); // 10-digit not starting with 0
  });

  test('formatPromptPayId formats 10-digit and 13-digit IDs cleanly', () => {
    expect(formatPromptPayId('0812345678')).toBe('081-234-5678');
    expect(formatPromptPayId('1234567890123')).toBe('1-2345-67890-12-3');
  });
});
