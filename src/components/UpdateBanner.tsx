import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface UpdateBannerProps {
  version: string
  /** ข้อความระหว่างติดตั้ง หรือ null ถ้ายังไม่เริ่ม */
  progress: string | null
  onInstall: () => void
  onLater: () => void
}

/** ใช้แถบแทน dialog เพราะเครื่องสแกนบาร์โค้ดส่ง Enter ซึ่งจะไปกดปุ่มใน dialog ระหว่างขาย */
export function UpdateBanner({ version, progress, onInstall, onLater }: UpdateBannerProps) {
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 bg-amber-400 px-4 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] text-sm text-slate-900"
    >
      <span className="flex items-center gap-2 font-semibold">
        <Download className="h-4 w-4 shrink-0" />
        {progress ?? `มีโปรแกรมเวอร์ชันใหม่ v${version} พร้อมให้อัปเดต`}
      </span>
      {!progress && (
        <span className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={onLater}>
            ไว้ทีหลัง
          </Button>
          <Button size="sm" className="bg-slate-900 text-white hover:bg-slate-800" onClick={onInstall}>
            อัปเดตเลย
          </Button>
        </span>
      )}
    </div>
  )
}
