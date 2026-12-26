import { LayoutGrid, LogOut, Package, Store } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { nameOf } from '@/lib/names';
import type { ShopBrief } from '@/types';

interface StorePickerViewProps {
  username: string;
  shops: ShopBrief[];
  onSelect: (shop: ShopBrief | 'ALL') => void;
  onLogout: () => void;
}

export function StorePickerView({ username, shops, onSelect, onLogout }: StorePickerViewProps) {
  return (
    <div className="mx-auto mt-[10vh] max-w-[440px] px-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-2xl font-bold">
            <Package className="h-6 w-6 text-emerald-700" />
            เลือกร้านค้า
          </CardTitle>
          <CardDescription>
            เข้าสู่ระบบในชื่อ <b>{nameOf(username)}</b> — เลือกดูภาพรวมทุกร้าน หรือเลือกเฉพาะร้านที่ต้องการ
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2.5">
          {shops.length > 1 && (
            <button
              type="button"
              onClick={() => onSelect('ALL')}
              className="flex w-full cursor-pointer items-center gap-3 rounded-lg border-2 border-emerald-500/60 bg-emerald-50/60 p-3.5 text-left transition-colors hover:border-emerald-600 hover:bg-emerald-50"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-700 text-white">
                <LayoutGrid className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-emerald-950">
                  รวมทุกร้าน (ภาพรวมทั้งหมด)
                </div>
                <div className="text-xs text-emerald-800/80">
                  ดูยอดขาย สต๊อก และบิลรวมทั้ง {shops.length} ร้านของคุณ
                </div>
              </div>
            </button>
          )}

          {shops.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onSelect(s)}
              className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-card p-3.5 text-left transition-colors hover:border-emerald-500 hover:bg-emerald-50/50"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-sm font-bold text-emerald-800">
                {idx + 1}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold text-foreground">{s.name}</div>
                <div className="text-xs text-muted-foreground">รหัสร้าน: {s.code}</div>
              </div>
              <Store className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
          ))}

          <div className="mt-2 flex justify-end border-t border-border pt-3">
            <Button type="button" variant="outline" size="sm" onClick={onLogout}>
              <LogOut className="h-3.5 w-3.5" />
              ออกจากระบบ
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
