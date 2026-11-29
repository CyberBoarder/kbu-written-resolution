// 저장소 (STORE=json): JSON 파일 1개 (원자적 저장 + 직전본 .bak), 첨부 파일은 data/materials/
// 테이블 구조는 Phase 2 DB 테이블과 1:1 (설계서 5절). store/pg.js 와 같은 인터페이스:
//   { db, save(): Promise, putFile(name, buf): Promise, getFile(name): Promise<Buffer|null> }
'use strict';
const fs = require('fs');
const path = require('path');

const TABLES = ['managers', 'committees', 'meetings', 'agenda_items', 'members', 'meeting_members', 'votes', 'mail_log', 'audit_log'];
const blank = () => Object.assign(Object.fromEntries(TABLES.map((t) => [t, []])), { seq: {} });
const safeName = (n) => path.basename(String(n)).replace(/[^\w.-]/g, '_');

async function open({ dataDir }) {
  const matDir = path.join(dataDir, 'materials');
  fs.mkdirSync(matDir, { recursive: true });
  const file = path.join(dataDir, 'db.json');
  const db = blank();
  if (fs.existsSync(file)) Object.assign(db, JSON.parse(fs.readFileSync(file, 'utf8')));
  return {
    db,
    async save() {
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db));
      if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
      fs.renameSync(tmp, file);
    },
    async putFile(name, buf) { fs.writeFileSync(path.join(matDir, safeName(name)), buf); },
    async getFile(name) { const f = path.join(matDir, safeName(name)); return fs.existsSync(f) ? fs.readFileSync(f) : null; },
  };
}

module.exports = { open, blank };
