#!/usr/bin/env node
// เพิ่ม/ตั้งรหัสผ่านบัญชีหน้าเว็บเจ้าของ
//   node scripts/add-admin.js <username>           → เขียนลง D1 จริง (remote)
//   node scripts/add-admin.js <username> --local   → เขียนลง D1 ของ wrangler dev
// ถ้ามี username นี้อยู่แล้ว = ตั้งรหัสผ่านใหม่ + ปลดล็อก + ออกจากระบบทุกเครื่อง
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const path = require('path');

const ITER = 100000; // ต้องไม่เกิน 100,000 (ข้อจำกัด Workers) และตรงกับ src/index.js

const args = process.argv.slice(2);
const local = args.includes('--local');
const username = (args.find((a) => !a.startsWith('--')) || '').trim().toLowerCase();
if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
  console.error('ใช้: node scripts/add-admin.js <username> [--local]\nusername: a-z 0-9 _ . - ยาว 3-32 ตัว');
  process.exit(1);
}

// อ่านรหัสผ่านแบบไม่แสดงบนจอ (ถ้าไม่ใช่ terminal เช่น pipe เข้ามา ก็อ่านบรรทัดแรก)
function ask(prompt) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    if (!stdin.isTTY) {
      stdin.once('data', (d) => resolve(String(d).split(/\r?\n/)[0]));
      return;
    }
    let s = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(s);
        }
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(1); }
        if (ch === '\u007f' || ch === '\b') s = s.slice(0, -1);
        else s += ch;
      }
    };
    stdin.on('data', onData);
  });
}

(async () => {
  const pw = await ask(`รหัสผ่านสำหรับ ${username}: `);
  if (pw.length < 8) { console.error('รหัสผ่านต้องยาวอย่างน้อย 8 ตัว'); process.exit(1); }
  if (process.stdin.isTTY) {
    const pw2 = await ask('พิมพ์ซ้ำอีกครั้ง: ');
    if (pw !== pw2) { console.error('รหัสผ่านไม่ตรงกัน'); process.exit(1); }
  }
  process.stdin.destroy();
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(pw, salt, ITER, 32, 'sha256').toString('hex');
  const passHash = `pbkdf2$${ITER}$${salt.toString('hex')}$${hash}`;
  const now = new Date().toISOString();
  // username ผ่าน regex แล้ว, pass_hash เป็น hex ล้วน → ไม่มีอักขระ ' หลุดเข้า SQL
  const sql = `INSERT INTO admin_users (username, pass_hash, failed_count, locked_until, created_at, updated_at)
VALUES ('${username}', '${passHash}', 0, NULL, '${now}', '${now}')
ON CONFLICT(username) DO UPDATE SET pass_hash = excluded.pass_hash, failed_count = 0, locked_until = NULL, updated_at = excluded.updated_at;
DELETE FROM admin_sessions WHERE username = '${username}';`;
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'box-stock', local ? '--local' : '--remote', '--command', sql], {
    cwd: path.join(__dirname, '..'),
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  console.log(`✓ ตั้งบัญชี ${username} แล้ว (${local ? 'local' : 'remote'})`);
})();
