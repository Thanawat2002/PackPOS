import { useCallback, useEffect, useState } from 'react'
import { check } from '@tauri-apps/plugin-updater'
import { Toaster, toast } from 'sonner'
import { CategoriesPage } from '@/components/CategoriesPage'
import { HistoryPage } from '@/components/HistoryPage'
import { LoginScreen, ReloginScreen } from '@/components/LoginScreen'
import { PosPage } from '@/components/PosPage'
import { PrintPreviewModal } from '@/components/PrintPreviewModal'
import { ProductsPage } from '@/components/ProductsPage'
import { SettingsPage } from '@/components/SettingsPage'
import { ShiftModal } from '@/components/ShiftModal'
import { Sidebar } from '@/components/Sidebar'
import { StockPage } from '@/components/StockPage'
import { UpdateBanner } from '@/components/UpdateBanner'
import { api } from '@/lib/api'
import { setNames } from '@/lib/names'
import type { DesktopPage, Product, SettingsMap, Shift, SyncStatus } from '@/types'

const DEFAULT_SETTINGS: SettingsMap = {
  shop_name: 'PackPOS',
  address: '',
  phone: '',
  tax_id: '',
  vat_mode: 'NONE',
  footer: 'ขอบคุณค่ะ',
  logo: '',
  qr_image: '',
  qr_label: '',
  promptpay_id: '',
  show_qr: '1',
  printer: '',
  paper_width: '58',
  auto_print: '1',
}

const HOUR = 3600_000

export default function App() {
  const [ready, setReady] = useState(false)
  const [connected, setConnected] = useState(false)
  const [page, setPage] = useState<DesktopPage>('pos')
  const [version, setVersion] = useState('2.0.0')
  const [products, setProducts] = useState<Product[]>([])
  const [categories, setCategories] = useState<string[]>([])
  const [staffList, setStaffList] = useState<string[]>([])
  const [settings, setSettings] = useState<SettingsMap>(DEFAULT_SETTINGS)
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null)
  const [activeShift, setActiveShift] = useState<Shift | null>(null)
  const [shiftModalOpen, setShiftModalOpen] = useState(false)
  const [preview, setPreview] = useState<{ title: string; html: string } | null>(null)
  const [updateAvailable, setUpdateAvailable] = useState<string | null>(null)
  const [updateSnoozed, setUpdateSnoozed] = useState(false)
  const [updateProgress, setUpdateProgress] = useState<string | null>(null)

  const loadData = useCallback(async () => {
    try {
      const [prods, cats, staff, sets, st, sh] = await Promise.all([
        api.listProducts(true),
        api.listCategories().catch(() => [] as string[]),
        api.listStaff(),
        api.getSettings(),
        api.syncStatus(),
        api.getActiveShift().catch(() => null),
      ])
      setProducts(prods)
      setCategories(cats)
      setStaffList(staff)
      setSettings({ ...DEFAULT_SETTINGS, ...sets })
      setSyncStatus(st)
      setActiveShift(sh)
    } catch (err) {
      toast.error(String(err))
    }
  }, [])

  const checkForUpdate = useCallback(async (silent = true) => {
    if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
      if (!silent) toast.info('บนมือถือให้อัปเดตผ่านตัวติดตั้งเวอร์ชันใหม่ครับ')
      return
    }
    try {
      const update = await check()
      if (update) {
        setUpdateAvailable(update.version)
        if (!silent) setUpdateSnoozed(false)
        if (!silent) toast.success(`พบเวอร์ชันใหม่ v${update.version}`)
      } else if (!silent) {
        toast.info('ใช้งานเวอร์ชันล่าสุดอยู่แล้ว')
      }
    } catch {
      if (!silent) toast.error('เช็กอัปเดตไม่สำเร็จ')
    }
  }, [])

  async function installUpdate() {
    if (updateProgress) return
    const ok = await api.confirm(
      'โปรแกรมจะปิดเพื่อติดตั้งเวอร์ชันใหม่ สินค้าในตะกร้าที่ยังไม่ได้คิดเงินจะหาย ต้องการอัปเดตตอนนี้หรือไม่?',
      'อัปเดตโปรแกรม'
    )
    if (!ok) return
    setUpdateSnoozed(false)
    setUpdateProgress('กำลังเตรียมอัปเดต...')
    try {
      const update = await check()
      if (!update) {
        setUpdateAvailable(null)
        setUpdateProgress(null)
        return
      }
      let size = 0
      let loaded = 0
      await update.downloadAndInstall((e) => {
        if (e.event === 'Started') size = e.data.contentLength || 0
        if (e.event === 'Progress') {
          loaded += e.data.chunkLength
          setUpdateProgress(size ? `กำลังดาวน์โหลด ${Math.round((loaded / size) * 100)}%` : 'กำลังดาวน์โหลด...')
        }
        if (e.event === 'Finished') setUpdateProgress('กำลังติดตั้ง...')
      })
      // Windows ปิดโปรแกรมให้เองก่อนถึงบรรทัดนี้ ระบบอื่นต้องเปิดใหม่เอง
      setUpdateProgress('ติดตั้งแล้ว กรุณาปิดแล้วเปิดโปรแกรมใหม่')
    } catch (err) {
      setUpdateProgress(null)
      toast.error(`อัปเดตไม่สำเร็จ: ${String(err)}`)
    }
  }

  // เครื่องหน้าร้านเปิดค้างไว้หลายวัน จึงต้องเช็กซ้ำ ไม่ใช่แค่ตอนเปิดโปรแกรม
  useEffect(() => {
    const recheck = () => checkForUpdate(true)
    recheck()
    const timer = setInterval(recheck, HOUR)
    window.addEventListener('online', recheck)
    return () => {
      clearInterval(timer)
      window.removeEventListener('online', recheck)
    }
  }, [checkForUpdate])

  useEffect(() => {
    if (!updateSnoozed) return
    const timer = setTimeout(() => setUpdateSnoozed(false), 4 * HOUR)
    return () => clearTimeout(timer)
  }, [updateSnoozed])

  useEffect(() => {
    Promise.all([api.appVersion(), api.syncConfig()])
      .then(([ver, cfg]) => {
        setVersion(ver)
        setConnected(cfg.connected)
        setReady(true)
        if (cfg.connected) loadData()
      })
      .catch(() => setReady(true))

    const unlistenPromise = api.onSyncStatus((st) => {
      setSyncStatus(st)
      if (st.changed) loadData()
    })

    return () => {
      unlistenPromise.then((fn) => fn()).catch(() => { })
    }
  }, [loadData])

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-muted-foreground">
        กำลังโหลด PackPOS...
      </div>
    )
  }

  const updateBanner = updateAvailable && !updateSnoozed && (
    <UpdateBanner
      version={updateAvailable}
      progress={updateProgress}
      onInstall={installUpdate}
      onLater={() => setUpdateSnoozed(true)}
    />
  )

  if (!connected) {
    return (
      <>
        {updateBanner}
        <LoginScreen
          version={version}
          onConnected={() => {
            setConnected(true)
            loadData()
          }}
        />
        <Toaster position="bottom-center" richColors />
      </>
    )
  }

  setNames(syncStatus?.names)
  const authRequired = Boolean(syncStatus?.auth_required)
  const readOnly = authRequired || Boolean(syncStatus?.license?.read_only)
  const isStaff = syncStatus?.account_role === 'staff'
  const visiblePage = isStaff && page === 'categories' ? 'pos' : page
  const mustSummarizeBeforeLogout = isStaff && Boolean(activeShift)

  async function handleRequestLogout() {
    if (mustSummarizeBeforeLogout) {
      toast.warning('กรุณากดปุ่ม "สรุปยอด" ก่อนออกจากระบบ')
      setShiftModalOpen(true)
      return
    }
      if (!(await api.confirm('ต้องการออกจากระบบใช่หรือไม่?', 'ออกจากระบบ'))) {
        return
      }
      try {
        await api.syncLogout()
        toast.success('ออกจากระบบเรียบร้อยแล้ว')
        setConnected(false)
      } catch (err) {
        toast.error(String(err))
      }
    }

    return (
      <div className="flex h-dvh flex-col overflow-hidden bg-background">
        {updateBanner}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <Sidebar
          page={visiblePage}
          onNavigate={setPage}
          syncStatus={syncStatus}
          activeShift={activeShift}
          onOpenShiftModal={() => setShiftModalOpen(true)}
          onRequestLogout={handleRequestLogout}
          onSyncNow={() => api.syncNow().catch(() => { })}
          version={version}
          updateAvailable={updateAvailable}
          onInstallUpdate={installUpdate}
        />

        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto p-3 pb-24 sm:p-4 md:pb-4">
          {visiblePage === 'pos' && (
            <PosPage
              products={products}
              categories={categories}
              staffList={staffList}
              activeShift={activeShift}
              settings={settings}
              readOnly={readOnly}
              onRefresh={loadData}
              onPreview={setPreview}
            />
          )}
          {visiblePage === 'stock' && (
            <StockPage
              products={products}
              settings={settings}
              loggedInUser={syncStatus?.username || ''}
              canDelete={syncStatus?.account_role !== 'staff'}
              readOnly={readOnly}
              onRefresh={loadData}
              onPreview={setPreview}
            />
          )}
          {visiblePage === 'products' && (
            <ProductsPage
              products={products}
              categories={categories}
              canEdit={!isStaff}
              readOnly={readOnly}
              onRefresh={loadData}
            />
          )}
          {visiblePage === 'categories' && (
            <CategoriesPage
              categories={categories}
              products={products}
              canDelete={syncStatus?.account_role !== 'staff'}
              readOnly={readOnly}
              onRefresh={loadData}
            />
          )}
          {visiblePage === 'history' && (
            <HistoryPage
              settings={settings}
              isStaff={isStaff}
              canVoid={!isStaff}
              readOnly={readOnly}
              onRefresh={loadData}
              onPreview={setPreview}
            />
          )}
          {visiblePage === 'settings' && (
            <SettingsPage
              settings={settings}
              staffList={staffList}
              username={syncStatus?.username || ''}
              accountRole={syncStatus?.account_role || ''}
              activeShift={activeShift}
              license={syncStatus?.license || null}
              onRefresh={loadData}
              onOpenShiftModal={() => setShiftModalOpen(true)}
              onRequestLogout={handleRequestLogout}
              onPreview={setPreview}
              onCheckUpdate={() => checkForUpdate(false)}
            />
          )}
        </main>
        </div>

        <ShiftModal
          open={shiftModalOpen}
          onOpenChange={setShiftModalOpen}
          activeShift={activeShift}
          staffList={staffList}
          loggedInUser={syncStatus?.username || ''}
          accountRole={syncStatus?.account_role || ''}
          settings={settings}
          readOnly={readOnly}
          onChanged={loadData}
          onLogout={() => setConnected(false)}
          onPreview={setPreview}
        />
        <ReloginScreen
          open={authRequired}
          version={version}
          shop={syncStatus?.shop || null}
          username={syncStatus?.username || ''}
          pending={syncStatus?.pending || 0}
          onConnected={loadData}
          onLogout={() => setConnected(false)}
        />
        <PrintPreviewModal preview={preview} onClose={() => setPreview(null)} />
        <Toaster position="bottom-center" richColors />
      </div>
    )
  }
