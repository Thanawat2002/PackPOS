import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CENTER, MAX_ZOOM, cropRect, outputSize, panCrop, zoomCrop, type Crop } from '@/lib/crop';

interface ImageCropDialogProps {
  /** data URL หรือ blob URL ของรูปที่จะจัด */
  src: string;
  onCancel: () => void;
  onDone: (dataUrl: string) => void;
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-10, 0],
  ArrowRight: [10, 0],
  ArrowUp: [0, -10],
  ArrowDown: [0, 10],
};

export function ImageCropDialog({ src, onCancel, onDone }: ImageCropDialogProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [crop, setCrop] = useState<Crop>(CENTER);

  function pan(dx: number, dy: number, frameW: number) {
    if (size) setCrop((c) => panCrop(size.w, size.h, c, dx, dy, frameW));
  }

  function handlePointerDown(e: PointerEvent<HTMLDivElement>) {
    if (last.current) return; // นิ้วที่สองไม่ทำให้รูปกระโดด
    e.currentTarget.setPointerCapture(e.pointerId);
    last.current = { x: e.clientX, y: e.clientY };
  }

  function handlePointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!last.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    pan(e.clientX - last.current.x, e.clientY - last.current.y, e.currentTarget.clientWidth);
    last.current = { x: e.clientX, y: e.clientY };
  }

  function handlePointerEnd(e: PointerEvent<HTMLDivElement>) {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) last.current = null;
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const step = ARROWS[e.key];
    if (!step) return;
    e.preventDefault();
    pan(step[0], step[1], e.currentTarget.clientWidth);
  }

  function handleDone() {
    const img = imgRef.current;
    if (!img || !size) return;
    const r = cropRect(size.w, size.h, crop);
    const { width, height } = outputSize(r);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      toast.error('จัดรูปไม่สำเร็จ');
      return;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, width, height);
    onDone(canvas.toDataURL('image/jpeg', 0.8));
  }

  const rect = size && cropRect(size.w, size.h, crop);

  return (
    <Dialog open onOpenChange={(o) => !o && onCancel()}>
      <DialogContent className="w-[min(440px,94vw)]">
        <DialogHeader>
          <DialogTitle>จัดรูปสินค้า</DialogTitle>
          <DialogDescription>ลากรูปเพื่อเลื่อนตำแหน่ง ส่วนในกรอบคือส่วนที่แสดงหน้าขาย</DialogDescription>
        </DialogHeader>
        <div
          role="group"
          tabIndex={0}
          aria-label="เลื่อนตำแหน่งรูป ใช้ปุ่มลูกศรได้"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onKeyDown={handleKeyDown}
          className="relative aspect-[3/2] w-full cursor-grab touch-none select-none overflow-hidden rounded-xl bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        >
          <img
            ref={imgRef}
            src={src}
            alt=""
            draggable={false}
            onLoad={(e) =>
              setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })
            }
            onError={() => {
              toast.error('ไฟล์นี้ไม่ใช่รูปภาพที่รองรับ');
              onCancel();
            }}
            className="absolute max-w-none"
            style={
              rect && size
                ? {
                    width: `${(size.w / rect.w) * 100}%`,
                    height: `${(size.h / rect.h) * 100}%`,
                    left: `${(-rect.x / rect.w) * 100}%`,
                    top: `${(-rect.y / rect.h) * 100}%`,
                  }
                : { visibility: 'hidden' }
            }
          />
        </div>
        <label className="mt-3 flex items-center gap-2 text-slate-500">
          <ZoomOut className="h-4 w-4 shrink-0" />
          <input
            type="range"
            aria-label="ซูม"
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={crop.zoom}
            onChange={(e) => {
              const zoom = Number(e.target.value);
              if (size) setCrop((c) => zoomCrop(size.w, size.h, c, zoom));
            }}
            className="h-6 w-full cursor-pointer accent-emerald-600"
          />
          <ZoomIn className="h-4 w-4 shrink-0" />
        </label>
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onCancel}>
            ยกเลิก
          </Button>
          <Button type="button" onClick={handleDone} disabled={!size}>
            ใช้รูปนี้
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
