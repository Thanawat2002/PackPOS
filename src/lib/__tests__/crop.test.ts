import { describe, expect, test } from 'bun:test';
import { CENTER, cropRect, outputSize, panCrop, zoomCrop } from '@/lib/crop';

describe('crop', () => {
  test('เริ่มที่กลางรูปและใช้พื้นที่กว้างที่สุดที่เป็น 3:2', () => {
    expect(cropRect(600, 1000, CENTER)).toEqual({ x: 0, y: 300, w: 600, h: 400 });
    expect(cropRect(1000, 400, CENTER)).toEqual({ x: 200, y: 0, w: 600, h: 400 });
    expect(cropRect(300, 200, CENTER)).toEqual({ x: 0, y: 0, w: 300, h: 200 });
  });

  test('ลากรูปลงแล้วเห็นส่วนบนของรูป', () => {
    // กรอบบนจอกว้าง 300px แสดงรูปกว้าง 600px → ลาก 50px = 100px ของรูป
    const moved = panCrop(600, 1000, CENTER, 0, 50, 300);
    expect(cropRect(600, 1000, moved)).toEqual({ x: 0, y: 200, w: 600, h: 400 });
  });

  test('ลากเลยขอบแล้วหยุดที่ขอบ และลากกลับได้ทันที', () => {
    const edge = panCrop(600, 1000, CENTER, 0, 9999, 300);
    expect(cropRect(600, 1000, edge).y).toBe(0);
    expect(Math.round(cropRect(600, 1000, panCrop(600, 1000, edge, 0, -50, 300)).y)).toBe(100);
  });

  test('ซูมเข้าหากลางกรอบ และซูมออกแล้วไม่หลุดขอบรูป', () => {
    const zoomed = zoomCrop(600, 1000, CENTER, 2);
    expect(cropRect(600, 1000, zoomed)).toEqual({ x: 150, y: 400, w: 300, h: 200 });
    const corner = panCrop(600, 1000, zoomed, 9999, 9999, 300);
    expect(cropRect(600, 1000, corner)).toEqual({ x: 0, y: 0, w: 300, h: 200 });
    expect(cropRect(600, 1000, zoomCrop(600, 1000, corner, 1))).toEqual({ x: 0, y: 0, w: 600, h: 400 });
  });

  test('รูปที่บันทึกไม่เกิน 480×320 และไม่ขยายรูปเล็ก', () => {
    expect(outputSize({ x: 0, y: 0, w: 3000, h: 2000 })).toEqual({ width: 480, height: 320 });
    expect(outputSize({ x: 0, y: 0, w: 150, h: 100 })).toEqual({ width: 150, height: 100 });
    expect(outputSize({ x: 0, y: 0, w: 1, h: 0.67 })).toEqual({ width: 1, height: 1 });
  });
});
