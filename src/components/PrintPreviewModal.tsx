import { useRef } from 'react';
import { Printer } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api } from '@/lib/api';

interface PrintPreviewModalProps {
  preview: { title: string; html: string } | null;
  onClose: () => void;
}

export function PrintPreviewModal({ preview, onClose }: PrintPreviewModalProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);

  function handlePrint() {
    if (!preview) return;
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobile && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.focus();
      iframeRef.current.contentWindow.print();
      return;
    }
    api.printHtml(preview.html, preview.title).catch(() => {
      iframeRef.current?.contentWindow?.print();
    });
    onClose();
  }

  return (
    <Dialog open={Boolean(preview)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[min(420px,95vw)]">
        <DialogHeader>
          <DialogTitle>{preview?.title || 'ตัวอย่างใบเสร็จ'}</DialogTitle>
        </DialogHeader>
        {preview && (
          <div className="space-y-3">
            <div className="overflow-hidden rounded-lg border border-border bg-white">
              <iframe
                ref={iframeRef}
                title={preview.title}
                srcDoc={preview.html}
                className="h-[440px] w-full border-0 bg-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>
                ปิด
              </Button>
              <Button onClick={handlePrint}>
                <Printer className="h-4 w-4" />
                พิมพ์
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
