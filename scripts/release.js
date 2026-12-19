#!/usr/bin/env node
// ปล่อยเวอร์ชันใหม่ขึ้น GitHub Releases (เรียกจาก `npm run release` หลัง build เสร็จ)
//   ไฟล์ที่อัปโหลด: ตัวติดตั้ง .exe, .blockmap และ latest.yml (โปรแกรมที่หน้าร้านอ่านไฟล์นี้เพื่อเช็คเวอร์ชัน)
//   ใช้ gh ที่ login ไว้แล้ว ไม่ต้องเก็บ token ในไฟล์
//   ใส่ release notes: npm run release -- "แก้ปัญหา xxx"
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const { version } = require(path.join(root, 'package.json'));
const tag = `v${version}`;
const dist = path.join(root, 'dist');
const exe = path.join(dist, `PackPOS-Setup-${version}.exe`);
const files = [exe, `${exe}.blockmap`, path.join(dist, 'latest.yml')];

for (const f of files) {
  if (!fs.existsSync(f)) {
    console.error(`ไม่พบไฟล์ ${path.relative(root, f)} — build ก่อน (npm run dist:win)`);
    process.exit(1);
  }
}
const yml = fs.readFileSync(path.join(dist, 'latest.yml'), 'utf8');
if (!yml.includes(`version: ${version}`)) {
  console.error(`latest.yml ไม่ใช่เวอร์ชัน ${version}`);
  process.exit(1);
}

const notes = process.argv[2] || `PackPOS ${tag}\n\nดาวน์โหลด PackPOS-Setup-${version}.exe ไปติดตั้งบน Windows (เครื่องที่ลงเวอร์ชัน 1.3.0 ขึ้นไปจะอัปเดตเอง)`;
execFileSync('gh', ['release', 'create', tag, ...files, '--title', `PackPOS ${tag}`, '--notes', notes], {
  cwd: root,
  stdio: 'inherit',
});
console.log(`✓ ปล่อย ${tag} แล้ว — เครื่องหน้าร้านจะเห็นภายใน 4 ชั่วโมง หรือตอนเปิดโปรแกรมครั้งถัดไป`);
