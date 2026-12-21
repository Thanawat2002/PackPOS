import { Badge } from '@/components/ui/badge';
import { fmtExp, licTagInfo, relTimeInfo } from '@/lib/format';
import type { Shop } from '@/types';

export function RelTimeBadge({ iso }: { iso?: string | null }) {
  const { text, variant, title } = relTimeInfo(iso);
  return (
    <Badge variant={variant} title={title || undefined}>
      {text}
    </Badge>
  );
}

export function LicBadge({ shop }: { shop: Shop }) {
  const { text, variant } = licTagInfo(shop);
  return <Badge variant={variant}>{text}</Badge>;
}

export function ExpText({ shop }: { shop: Shop }) {
  const { text, muted } = fmtExp(shop);
  return muted ? <span className="text-muted-foreground">{text}</span> : <>{text}</>;
}
