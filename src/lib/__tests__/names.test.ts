import { describe, expect, test } from 'bun:test';
import { nameOf, setNames } from '../names';

describe('nameOf', () => {
  test('แปลง username เป็นชื่อที่แสดง ไม่มีชื่อก็แสดงของเดิม', () => {
    setNames({ staffa: 'ตาล' });
    expect([nameOf(' StaffA '), nameOf('staffb'), nameOf(null)]).toEqual(['ตาล', 'staffb', '']);
    setNames(undefined);
    expect(nameOf('staffa')).toBe('staffa');
  });
});
