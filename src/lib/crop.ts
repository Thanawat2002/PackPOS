/** สัดส่วนรูปสินค้า ต้องตรงกับ `aspect-[3/2]` ของการ์ดหน้าขาย */
export const CROP_RATIO = 3 / 2;
export const MAX_ZOOM = 4;
const MAX_WIDTH = 480;

/** จุดกลางกรอบเป็นสัดส่วนของรูป (0–1) และ zoom 1 = เห็นรูปมากที่สุดโดยไม่มีขอบว่าง */
export interface Crop {
  cx: number;
  cy: number;
  zoom: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CENTER: Crop = { cx: 0.5, cy: 0.5, zoom: 1 };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** ส่วนของรูปที่อยู่ในกรอบ หน่วยเป็น pixel ของรูป และไม่หลุดขอบรูป */
export function cropRect(imgW: number, imgH: number, crop: Crop): Rect {
  const w = Math.min(imgW, imgH * CROP_RATIO) / crop.zoom;
  const h = w / CROP_RATIO;
  return {
    x: clamp(crop.cx * imgW - w / 2, 0, imgW - w),
    y: clamp(crop.cy * imgH - h / 2, 0, imgH - h),
    w,
    h,
  };
}

// เก็บจุดกลางหลังชนขอบแล้ว ไม่งั้นลากเลยขอบแล้วต้องลากกลับเท่าที่เลยไปก่อนรูปจะขยับ
function settle(imgW: number, imgH: number, crop: Crop): Crop {
  const r = cropRect(imgW, imgH, crop);
  return { cx: (r.x + r.w / 2) / imgW, cy: (r.y + r.h / 2) / imgH, zoom: crop.zoom };
}

/** ลากรูปไป dx, dy pixel บนจอ ในกรอบที่กว้าง frameW pixel */
export function panCrop(
  imgW: number,
  imgH: number,
  crop: Crop,
  dx: number,
  dy: number,
  frameW: number
): Crop {
  const perPx = cropRect(imgW, imgH, crop).w / frameW;
  return settle(imgW, imgH, {
    ...crop,
    cx: crop.cx - (dx * perPx) / imgW,
    cy: crop.cy - (dy * perPx) / imgH,
  });
}

export function zoomCrop(imgW: number, imgH: number, crop: Crop, zoom: number): Crop {
  return settle(imgW, imgH, { ...crop, zoom: clamp(zoom, 1, MAX_ZOOM) });
}

export function outputSize(rect: Rect): { width: number; height: number } {
  const width = Math.max(1, Math.round(Math.min(MAX_WIDTH, rect.w)));
  return { width, height: Math.max(1, Math.round(width / CROP_RATIO)) };
}
