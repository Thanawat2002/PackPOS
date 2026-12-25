interface ImageRow {
  id: string;
  updated_at: string;
  has_image: boolean;
}

/**
 * เติมรูปให้รายการสินค้า โดยขอรูปจากฐานข้อมูลเฉพาะสินค้าที่ยังไม่เคยโหลดหรือถูกแก้
 * ถ้าขอรูปไม่สำเร็จจะ throw เพราะถ้าคืนรูปว่าง การบันทึกสินค้าครั้งถัดไปจะลบรูปทิ้ง
 */
export function createImageLoader(fetchImages: (ids: string[]) => Promise<Record<string, string>>) {
  const cache = new Map<string, { version: string; image: string }>();

  return async function withImages<T extends ImageRow>(rows: T[]): Promise<(T & { image: string })[]> {
    const missing = rows.filter((r) => r.has_image && cache.get(r.id)?.version !== r.updated_at);
    if (missing.length) {
      const images = await fetchImages(missing.map((r) => r.id));
      for (const r of missing) cache.set(r.id, { version: r.updated_at, image: images[r.id] || '' });
    }
    return rows.map((r) => ({ ...r, image: r.has_image ? cache.get(r.id)?.image || '' : '' }));
  };
}
