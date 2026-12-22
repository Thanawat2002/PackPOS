import { useRef, useState } from 'react';
import { Printer } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api } from '@/lib/api';

interface PrintPreviewModalProps {
  preview: { title: string; html: string } | null;
  onClose: () => void;
}

export function PrintPreviewModal({ preview, onClose }: PrintPreviewModalProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [printing, setPrinting] = useState(false);

  async function handlePrint() {
    if (!preview || printing) return;
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    if (isMobile && iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.focus();
      iframeRef.current.contentWindow.print();
      return;
    }
    setPrinting(true);
    try {
      await api.printHtml(preview.html, preview.title);
      onClose();
    } catch (err) {
      toast.error(String(err));
      if (iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.focus();
        iframeRef.current.contentWindow.print();
      }
    } finally {
      setPrinting(false);
    }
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
              <Button onClick={handlePrint} disabled={printing}>
                <Printer className="h-4 w-4" />
                {printing ? 'กำลังพิมพ์...' : 'พิมพ์'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
