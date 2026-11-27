// seed/meeting.json + seed/materials/* → 회의 파일 1개 (관리자 화면 "회의 파일 가져오기"로 업로드)
// 실행: node scripts/make-bundle.js [seed폴더] [출력파일]   → 기본 seed/ → seed/meeting.bundle.json
// 결과 파일에는 위원 명단·심의자료가 들어 있으므로 저장소에 올리지 말 것 (seed/ 는 .gitignore)
'use strict';
const fs = require('fs');
const path = require('path');
const dir = path.resolve(process.argv[2] || path.join(__dirname, '..', 'seed'));
const out = path.resolve(process.argv[3] || path.join(dir, 'meeting.bundle.json'));
const b = JSON.parse(fs.readFileSync(path.join(dir, 'meeting.json'), 'utf8'));
for (const a of b.agenda) {
  if (!a.material) continue;
  a.materialData = fs.readFileSync(path.join(dir, 'materials', path.basename(a.material))).toString('base64');
}
fs.writeFileSync(out, JSON.stringify(b));
console.log(`${out} 생성 (안건 ${b.agenda.length}건, 위원 ${b.members.length}명, ${(fs.statSync(out).size / 1024).toFixed(0)}KB)`);
