import QRCode from 'qrcode';

function tlv(tag: string, value: string): string {
  const len = String(value.length).padStart(2, '0');
  return `${tag}${len}${value}`;
}

function crc16CcittFalse(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * สร้าง EMVCo PromptPay QR payload ตามมาตรฐาน ธปท. (100% ออฟไลน์)
 * รองรับ: เบอร์มือถือ (10 หลัก), บัตรประชาชน/Tax ID (13 หลัก), e-Wallet (15 หลัก)
 */
export function generatePromptPayPayload(rawId: string, amount?: number): string | null {
  const digits = String(rawId || '').replace(/\D/g, '');
  let targetField = '';

  if (digits.length === 10 && digits.startsWith('0')) {
    targetField = tlv('01', '0066' + digits.slice(1));
  } else if (digits.length === 13) {
    targetField = tlv('02', digits);
  } else if (digits.length === 15) {
    targetField = tlv('03', digits);
  } else {
    return null;
  }

  const hasAmount = typeof amount === 'number' && Number.isFinite(amount) && amount > 0;
  const merchantInfo = tlv('00', 'A000000677010111') + targetField;

  let body = '';
  body += tlv('00', '01'); // Payload Format Indicator
  body += tlv('01', hasAmount ? '12' : '11'); // 12 = Dynamic (locked amount), 11 = Static
  body += tlv('29', merchantInfo); // PromptPay Merchant Account Info
  body += tlv('53', '764'); // Currency THB
  if (hasAmount) {
    body += tlv('54', amount.toFixed(2));
  }
  body += tlv('58', 'TH'); // Country Code
  body += '6304'; // CRC tag + length

  return body + crc16CcittFalse(body);
}

let cachedLogo: HTMLImageElement | null = null;

function loadThaiQrLogo(): Promise<HTMLImageElement | null> {
  if (cachedLogo) return Promise.resolve(cachedLogo);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      cachedLogo = img;
      resolve(img);
    };
    img.onerror = () => resolve(null);
    img.src = '/thai-qr-center.png';
  });
}

export async function generatePromptPayQrDataUrl(
  rawId: string,
  amount?: number,
  width = 280
): Promise<string | null> {
  const payload = generatePromptPayPayload(rawId, amount);
  if (!payload) return null;

  if (typeof document === 'undefined') {
    return QRCode.toDataURL(payload, {
      errorCorrectionLevel: 'H',
      margin: 2,
      width,
    });
  }

  const canvas = document.createElement('canvas');
  await QRCode.toCanvas(canvas, payload, {
    errorCorrectionLevel: 'H',
    margin: 2,
    width,
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });

  const ctx = canvas.getContext('2d');
  const logo = await loadThaiQrLogo();
  if (ctx && logo) {
    const size = canvas.width;
    const logoSize = Math.round(size * 0.22);
    const x = Math.round((size - logoSize) / 2);
    const y = Math.round((size - logoSize) / 2);

    ctx.drawImage(logo, x, y, logoSize, logoSize);
  }

  return canvas.toDataURL('image/png');
}

export function formatPromptPayId(rawId: string): string {
  const d = String(rawId || '').replace(/\D/g, '');
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 13) return `${d.slice(0, 1)}-${d.slice(1, 5)}-${d.slice(5, 10)}-${d.slice(10, 12)}-${d.slice(12)}`;
  return d;
}
