// 자체 점검: 예시 명단(가짜)으로 서버를 띄워 입장→동의→제출→중복 차단→무효화→재제출→관리자 집계를 확인
// 실행: node test.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'resolution-test-'));
fs.mkdirSync(path.join(tmp, 'seed'));
fs.copyFileSync(path.join(__dirname, 'seed', 'example.meeting.json'), path.join(tmp, 'seed', 'meeting.json'));
const PORT = 18000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${PORT}`;

function png(w, h) {   // 유효한 PNG (회색조, 무작위 픽셀)
  let t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (ty, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(ty), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8;
  const b = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(require('crypto').randomBytes((w + 1) * h))), chunk('IEND', Buffer.alloc(0))]);
  return 'data:image/png;base64,' + b.toString('base64');
}

function client() {
  let cookie = '';
  return async (p, body, method) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json };
  };
}

// 가짜 릴레이(Apps Script 대역): 받은 요청을 기록하고 action 별로 응답
const relayCalls = [];
const relaySrv = require('http').createServer((req, res) => {
  let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
    const j = JSON.parse(b); relayCalls.push(j);
    const out = j.key !== 'relay-test-key-1234567' ? { ok: false, error: 'unauthorized' }
      : j.action === 'save' ? { ok: true, fileId: `f${relayCalls.length}`, url: `https://drive.test/f${relayCalls.length}` }
        : j.action === 'check' ? { ok: true, folderName: j.subfolder, url: 'https://drive.test/folder' } : { ok: true };
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out));
  });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => relaySrv.listen(0, '127.0.0.1', r));
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    env: { ...process.env, PORT, HOST: '127.0.0.1', ADMIN_PASSWORD: 'test-admin-pw', DATA_DIR: path.join(tmp, 'data'), SEED_DIR: path.join(tmp, 'seed'), SEED_ENTRY_CODE: 'TEST23', STORE: 'json', MAIL_RELAY_URL: `http://127.0.0.1:${relaySrv.address().port}/exec`, MAIL_RELAY_KEY: 'relay-test-key-1234567' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('서버 실행')) res(); }));
  try {
    const m = client(), other = client(), a = client();
    // 입장
    assert.equal((await m('/api/enter', { code: 'test23', name: '홍길동' })).status, 200, '코드는 대소문자 무관');
    assert.equal((await other('/api/enter', { code: 'WRONG1', name: '홍길동' })).status, 401);
    assert.equal((await other('/api/enter', { code: 'TEST23', name: '없는사람' })).status, 401);
    assert.equal((await other('/api/enter', { code: 'TEST23', name: '이샘플' })).status, 200, '성명 공백 무시');
    let me = (await m('/api/me')).json;
    assert.equal(me.member.name, '홍길동'); assert.equal(me.vote, null); assert.equal(me.emailMasked, 'ho***@example.com');
    const aid = me.agenda[0].id;
    // 동의 전 제출 불가
    assert.equal((await m('/api/vote', { items: [{ agendaId: aid, choice: '원안찬성' }], signature: png(60, 20) })).status, 400);
    await m('/api/progress', { step: 'consent' });
    // 검증
    assert.equal((await m('/api/vote', { items: [{ agendaId: aid, choice: '수정의견', opinion: '' }], signature: png(60, 20) })).status, 400, '수정의견 내용 필수');
    assert.equal((await m('/api/vote', { items: [{ agendaId: aid, choice: '원안찬성' }], signature: 'data:image/png;base64,AAAA' })).status, 400, '가짜 PNG 거부');
    assert.equal((await m('/api/vote', { items: [{ agendaId: aid, choice: '원안찬성' }], signature: png(2000, 20) })).status, 400, '큰 서명 거부');
    // 제출
    const v1 = await m('/api/vote', { items: [{ agendaId: aid, choice: '수정의견', opinion: '<b>3명</b>으로 조정' }], signature: png(60, 20) });
    assert.equal(v1.status, 200, JSON.stringify(v1.json)); assert.match(v1.json.vote.receiptNo, /^EX-\d{8}-0001$/);
    assert.equal((await m('/api/vote', { items: [{ agendaId: aid, choice: '반대' }], signature: png(60, 20) })).status, 400, '중복 제출 차단');
    me = (await m('/api/me')).json;
    assert.equal(me.vote.receiptNo, v1.json.vote.receiptNo, '재입장 시 제출본 조회');
    assert.equal((await m('/api/mail', {})).status, 200, '메일 발송');
    let mail = relayCalls.filter((c) => c.action === 'mail').pop();
    assert.equal(mail.to, 'hong@example.com'); assert.equal(mail.noReply, true); assert.equal(mail.replyTo, '', '담당자 없으면 회신 주소 없음');
    assert.ok(mail.html.includes('rf-page') && mail.senderName.startsWith('OO위원회 서면결의'));
    // 결의서 렌더: 입력값 이스케이프
    const Form = require('./public/form.js');
    const html = Form.page(me);
    assert.ok(html.includes('○ &lt;b&gt;3명&lt;/b&gt;으로 조정') && !html.includes('<b>3명'));
    // 관리자
    assert.equal((await a('/api/admin/meetings')).status, 401);
    assert.equal((await a('/api/admin/login', { loginId: 'admin', password: 'nope' })).status, 401);
    assert.equal((await a('/api/admin/login', { loginId: 'admin', password: 'test-admin-pw' })).status, 200);
    const mid = (await a('/api/admin/meetings')).json.meetings[0].id;
    let st = (await a(`/api/admin/meeting/${mid}`)).json;
    assert.equal(st.results.total, 3); assert.equal(st.results.submitted, 1); assert.equal(st.results.agenda[0].counts['수정의견'], 1);
    assert.equal(st.roster.find((r) => r.name === '이 샘플').status, '입장');
    assert.equal(st.meeting.entryCodeHash, undefined, '코드 해시 비노출');
    // 위원 안내 메일
    assert.equal((await a(`/api/admin/meeting/${mid}/invite`, { code: 'WRONG1' })).status, 400, '틀린 코드 거부');
    assert.equal((await a(`/api/admin/meeting/${mid}/invite-draft`, { code: 'NOPE99' })).status, 400);
    const dr = (await a(`/api/admin/meeting/${mid}/invite-draft`, { code: 'test23', target: 'pending' })).json;
    assert.deepEqual(dr.to, ['sample@example.com'], '초안: 미제출자 중 이메일 있는 위원'); assert.equal(dr.noEmail.length, 1);
    assert.ok(dr.text.includes('/?code=TEST23') && dr.text.includes('o 입장코드: TEST23') && dr.text.includes('□ 심의 안건') && dr.text.includes('자동 발송'));
    await a(`/api/admin/meeting/${mid}`, { mail: { org: '경복대학교 KBU AID 사업단', sender: '박지선', meetingName: '2026년 OO위원회 3차 회의', purpose: '규정 변경(안) 심의', contact: 'KBU AID사업단 박지선' } }, 'PUT');
    const dr2 = (await a(`/api/admin/meeting/${mid}/invite-draft`, { code: 'test23' })).json.text;
    assert.ok(dr2.includes('경복대학교 KBU AID 사업단 박지선입니다.') && dr2.includes('2026년 OO위원회 3차 회의를 서면결의로') && dr2.includes('o 목적: 규정 변경(안) 심의') && dr2.includes('문의: KBU AID사업단 박지선'), dr2);
    assert.match(dr2, /o 심의 기간: \d{4}\. \d{1,2}\. \d{1,2}\.\([일월화수목금토]\)/);
    assert.equal((await a(`/api/admin/meeting/${mid}/invite-draft`, { code: 'test23' })).json.to.length, 2, '초안: 전체');
    const inv = await a(`/api/admin/meeting/${mid}/invite`, { code: 'test23', target: 'pending' });
    assert.equal(inv.status, 200, JSON.stringify(inv.json));
    assert.deepEqual(inv.json, { sent: 1, failed: 0, skipped: 1, noEmail: 1 }, '제출자 생략·메일 없는 위원 제외');
    const im = relayCalls.filter((c) => c.action === 'mail').pop();
    assert.equal(im.to, 'sample@example.com'); assert.ok(im.body.includes('/?code=TEST23') && im.body.includes('* OO 규정 개정안') && im.body.includes('OO위원회 위원님께') && im.body.includes('입장코드: TEST23'));
    assert.equal((await a(`/api/admin/meeting/${mid}/invite`, { code: 'TEST23' })).status, 429, '안내 메일 발송 간격');
    assert.ok((await a(`/api/admin/meeting/${mid}`)).json.roster.find((r) => r.name === '이 샘플').invitedAt);
    // 드라이브: 폴더 설정 → 연결 확인 → 기존 제출 저장
    assert.equal((await a(`/api/admin/meeting/${mid}`, { driveFolder: 'not a link' }, 'PUT')).status, 400, '잘못된 폴더 링크');
    assert.equal((await a(`/api/admin/meeting/${mid}`, { driveFolder: 'https://drive.google.com/drive/folders/1AbCdEfGhIjK_lmn?usp=sharing' }, 'PUT')).json.meeting.driveFolderId, '1AbCdEfGhIjK_lmn');
    assert.equal((await a(`/api/admin/meeting/${mid}/drive/check`, {})).json.ok, true);
    const rt = (await a(`/api/admin/meeting/${mid}/drive/retry`, {})).json;
    assert.equal(rt.saved, 1);
    const saved1 = relayCalls.filter((c) => c.action === 'save').pop();
    assert.equal(saved1.folderId, '1AbCdEfGhIjK_lmn'); assert.match(saved1.filename, /^01_총장실_홍길동_EX-\d{8}-0001\.pdf$/); assert.ok(saved1.subfolder.includes('(#'));
    assert.ok((await a(`/api/admin/meeting/${mid}`)).json.drive[v1.json.vote.id].url.startsWith('https://drive.test/'));
    // 위원회 이름 변경 (상단 표시·메일 발신 이름)
    assert.equal((await a(`/api/admin/meeting/${mid}`, { committeeName: '등록금심의위원회' }, 'PUT')).json.committee.name, '등록금심의위원회');
    assert.equal((await a(`/api/admin/meeting/${mid}`, { committeeName: 'OO위원회' }, 'PUT')).json.committee.name, 'OO위원회');
    const cpA = await a('/api/admin/meetings', { copyFrom: mid, title: '안건 포함 복제', copyAgenda: true });
    const cpAs = (await a(`/api/admin/meeting/${cpA.json.id}`)).json;
    assert.deepEqual(cpAs.agenda.map((x) => x.title), ['OO 규정 개정안'], '안건 복제'); assert.notEqual(cpAs.agenda[0].id, aid);
    await a(`/api/admin/meeting/${cpA.json.id}`, { status: 'archived' }, 'PUT');
    const cp = await a('/api/admin/meetings', { copyFrom: mid, title: '복제 시험', committeeName: 'AID추진위원회' });
    assert.deepEqual((await a(`/api/admin/meeting/${cp.json.id}`)).json.agenda.map((x) => x.title), ['새 안건'], '안건 없이 복제');
    assert.equal((await a(`/api/admin/meeting/${cp.json.id}`)).json.committee.name, 'AID추진위원회', '복제 시 위원회 이름 지정');
    let cf = (await a(`/api/admin/meeting/${cp.json.id}`)).json.meeting.form;
    assert.equal(cf.title, 'AID추진위원회 안건 서면결의서'); assert.equal(cf.committeeLabel, 'OO대학교 AID추진위원회', '복제 시 양식도 변경');
    // 설정 화면처럼 옛 양식 값을 함께 보내도 새 이름으로 바뀜
    cf = (await a(`/api/admin/meeting/${cp.json.id}`, { committeeName: '등록금위원회', form: cf }, 'PUT')).json.meeting.form;
    assert.equal(cf.title, '등록금위원회 안건 서면결의서'); assert.equal(cf.committeeLabel, 'OO대학교 등록금위원회', '이름 변경 시 양식도 변경');
    await a(`/api/admin/meeting/${cp.json.id}`, { status: 'archived' }, 'PUT');
    // 진행 상태 초기화: 입장만 한 위원 → 미입장, 제출한 위원은 그대로
    const lee = (await a(`/api/admin/meeting/${mid}`)).json.roster.find((r) => r.name === '이 샘플');
    assert.equal(lee.status, '입장');
    assert.equal((await a(`/api/admin/meeting/${mid}/reset-progress`, { memberId: lee.id })).json.count, 1);
    let rs = (await a(`/api/admin/meeting/${mid}`)).json.roster;
    assert.equal(rs.find((r) => r.name === '이 샘플').status, '미입장'); assert.equal(rs.find((r) => r.name === '홍길동').status, '제출완료');
    assert.equal((await a(`/api/admin/meeting/${mid}/reset-progress`, { memberId: lee.id })).status, 400, '이미 미입장');
    assert.equal((await a(`/api/admin/meeting/${mid}/reset-progress`, {})).json.count, 0, '제출자는 전체 초기화에서 제외');
    await other('/api/progress', { step: 'consent' }).then(() => 0);   // 세션은 유지되므로 다시 진행 가능
    // 무효화 → 재제출
    assert.equal((await a(`/api/admin/vote/${v1.json.vote.id}/void`, { reason: '' })).status, 400, '사유 필수');
    assert.equal((await a(`/api/admin/vote/${v1.json.vote.id}/void`, { reason: '위원 요청' })).status, 200);
    const v2 = await m('/api/vote', { items: [{ agendaId: aid, choice: '원안찬성' }], signature: png(60, 20) });
    assert.equal(v2.status, 200); assert.match(v2.json.vote.receiptNo, /-0002$/);
    await sleep(300);
    assert.ok(relayCalls.some((c) => c.action === 'rename' && c.name.startsWith('[무효] 01_총장실_홍길동')), '무효화 시 파일 이름에 [무효]');
    assert.ok((await a(`/api/admin/meeting/${mid}`)).json.drive[v2.json.vote.id].url, '재제출은 자동 저장');
    const bundleBefore = relayCalls.length;
    assert.equal((await a(`/api/admin/meeting/${mid}/drive/bundle`, {})).json.ok, true);
    const bcalls = relayCalls.slice(bundleBefore);
    assert.equal(bcalls.length, 2); assert.equal((bcalls[0].html.match(/class="rf-page"/g) || []).length, 3, '전체 PDF = 위원 수 장');
    assert.equal(bcalls[1].mimeType, 'text/csv'); assert.ok(bcalls[1].text.includes('홍길동'));
    st = (await a(`/api/admin/meeting/${mid}`)).json;
    assert.equal(st.voided.length, 1); assert.equal(st.results.agenda[0].counts['원안찬성'], 1);
    // 제출자는 명단에서 뺄 수 없음
    assert.equal((await a(`/api/admin/meeting/${mid}/members`, { rows: [{ org: 'x', position: 'y', name: '김예시' }] }, 'PUT')).status, 400);
    // CSV
    const csv = (await a(`/api/admin/meeting/${mid}/export.csv`)).json;
    assert.ok(String(csv).includes('홍길동') && String(csv).includes('원안찬성'));
    // 마감 후 제출 불가
    await a(`/api/admin/meeting/${mid}`, { status: 'closed' }, 'PUT');
    await other('/api/progress', { step: 'consent' });
    assert.equal((await other('/api/vote', { items: [{ agendaId: aid, choice: '반대' }], signature: png(60, 20) })).status, 400);
    // 회의 파일 가져오기 (새 코드 발급)
    const bundle = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed', 'example.meeting.json'), 'utf8'));
    const imp = await a('/api/admin/import', bundle);
    assert.equal(imp.status, 200); assert.match(imp.json.code, /^[A-Z2-9]{6}$/);
    // 담당자 권한 분리
    const k = client();
    assert.equal((await k('/api/admin/managers')).status, 401);
    const mk = await a('/api/admin/managers', { loginId: 'kim.cs', name: '김담당', email: 'kim@example.com' });
    assert.equal(mk.status, 200); assert.ok(mk.json.password.length >= 12);
    assert.equal((await a('/api/admin/managers', { loginId: 'kim.cs', name: '중복' })).status, 400, '아이디 중복');
    assert.equal((await a('/api/admin/managers', { loginId: 'admin', name: 'x' })).status, 400, 'admin 예약');
    assert.equal((await k('/api/admin/login', { loginId: 'kim.cs', password: 'wrong' })).status, 401);
    assert.equal((await k('/api/admin/login', { loginId: 'KIM.CS', password: mk.json.password })).status, 200, '아이디 대소문자 무관');
    assert.equal((await k('/api/admin/me')).json.role, 'manager');
    assert.equal((await k('/api/admin/meetings')).json.meetings.length, 0, '담당자는 남의 회의를 못 봄');
    assert.equal((await k(`/api/admin/meeting/${mid}`)).status, 404);
    assert.equal((await k(`/api/admin/vote/${v2.json.vote.id}/void`, { reason: 'x' })).status, 404);
    assert.equal((await k('/api/admin/backup')).status, 403);
    assert.equal((await k('/api/admin/managers')).status, 403);
    const own = await k('/api/admin/meetings', { committeeName: '등록금심의위원회', title: '담당자 회의' });
    assert.equal(own.status, 200);
    let mine = (await k('/api/admin/meetings')).json.meetings;
    assert.deepEqual(mine.map((x) => x.id), [own.json.id], '본인이 만든 회의만 보임');
    assert.equal((await k(`/api/admin/meeting/${own.json.id}`, { ownerId: null }, 'PUT')).json.meeting.ownerName, '김담당', '담당자는 배정 변경 불가');
    // 전체 관리자가 기존 회의를 담당자에게 배정 → 담당자에게 보임
    const mgrId = mk.json.manager.id;
    assert.equal((await a(`/api/admin/meeting/${mid}`, { ownerId: mgrId }, 'PUT')).json.meeting.ownerName, '김담당');
    mine = (await k('/api/admin/meetings')).json.meetings;
    assert.equal(mine.length, 2);
    await a(`/api/admin/vote/${v2.json.vote.id}/mail`, {});
    mail = relayCalls.filter((c) => c.action === 'mail').pop();
    assert.equal(mail.replyTo, 'kim@example.com', '회신은 회의 담당자에게'); assert.ok(mail.senderName.includes('담당 김담당'));
    assert.equal((await k(`/api/admin/meeting/${mid}/drive/check`, {})).status, 200, '담당자도 본인 회의 드라이브 사용');
    assert.equal((await k(`/api/admin/meeting/${mid}`)).json.results.total, 3);
    assert.equal((await a(`/api/admin/managers/${mgrId}`, undefined, 'DELETE')).status, 400, '담당 회의 있으면 삭제 불가');
    // 비밀번호 변경·재설정·사용중지
    assert.equal((await k('/api/admin/password', { current: mk.json.password, next: 'short' })).status, 400);
    assert.equal((await k('/api/admin/password', { current: mk.json.password, next: 'new-password-123' })).status, 200);
    const k2 = client();
    assert.equal((await k2('/api/admin/login', { loginId: 'kim.cs', password: 'new-password-123' })).status, 200);
    await a(`/api/admin/managers/${mgrId}`, { active: false }, 'PUT');
    assert.equal((await k2('/api/admin/meetings')).status, 401, '사용중지 즉시 세션 차단');
    assert.equal((await client()('/api/admin/login', { loginId: 'kim.cs', password: 'new-password-123' })).status, 401);
    const backup = (await a('/api/admin/backup')).json;
    assert.ok(backup.managers.length === 1 && !backup.managers[0].hash, '백업에 비밀번호 해시 제외');
    // 메일 발송 테스트
    const mtBefore = (await a(`/api/admin/meeting/${mid}`)).json.results.submitted;
    assert.equal((await a(`/api/admin/meeting/${mid}/mail-test`, { to: 'bad' })).status, 400);
    const mt = await a(`/api/admin/meeting/${mid}/mail-test`, { to: 'tester@example.com' });
    assert.equal(mt.status, 200, JSON.stringify(mt.json));
    const tm = relayCalls.filter((c) => c.action === 'mail').pop();
    const again = await a(`/api/admin/meeting/${mid}/mail-test`, { to: 'tester@example.com' });
    assert.equal(again.status, 429, '시험 메일 재발송 간격'); assert.ok(again.json.retryAfter > 0);
    assert.equal(tm.to, 'tester@example.com'); assert.ok(tm.subject.includes('시험') && tm.html.includes('data:image/png'));
    const stm = (await a(`/api/admin/meeting/${mid}`)).json;
    assert.equal(stm.results.submitted, mtBefore, '시험 메일은 제출 기록 없음'); assert.equal(stm.mail.pop().by, 'test');
    assert.equal((await k2(`/api/admin/meeting/${mid}/mail-test`, { to: 'x@example.com' })).status, 401);
    // 위원 화면 미리보기: 기록 남지 않음, 권한 있는 회의만
    const pv = client();
    assert.equal((await pv('/api/admin/login', { loginId: 'admin', password: 'test-admin-pw' })).status, 200);
    const votesBefore = (await a(`/api/admin/meeting/${mid}`)).json.results.submitted;
    assert.equal((await pv(`/api/admin/meeting/${mid}/preview`, {})).status, 200);
    let pme = (await pv('/api/me')).json;
    assert.equal(pme.preview, true); assert.equal(pme.meeting.open, true, '마감·준비 상태여도 미리보기 가능'); assert.equal(pme.vote, null);
    assert.equal((await pv('/api/vote', { items: [{ agendaId: aid, choice: '원안찬성' }], signature: png(60, 20) })).status, 400, '동의 전 제출 불가');
    await pv('/api/progress', { step: 'consent' });
    const pvv = await pv('/api/vote', { items: [{ agendaId: aid, choice: '수정의견', opinion: '시험' }], signature: png(60, 20) });
    assert.equal(pvv.status, 200); assert.match(pvv.json.vote.receiptNo, /^미리보기-/);
    assert.equal((await pv('/api/me')).json.vote.receiptNo, pvv.json.vote.receiptNo);
    assert.equal((await pv('/api/mail', {})).status, 400, '미리보기 메일 없음');
    assert.equal((await a(`/api/admin/meeting/${mid}`)).json.results.submitted, votesBefore, '미리보기 제출은 집계에 없음');
    await pv('/api/preview/reset', {}); assert.equal((await pv('/api/me')).json.vote, null);
    assert.equal((await k2(`/api/admin/meeting/${mid}/preview`, {})).status, 401, '사용중지 담당자는 미리보기 불가');
    // 저장 확인 (파일)
    const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'db.json'), 'utf8'));
    assert.ok(saved.mail_log.some((m) => m.by === 'auto' && m.result === 'ok'), '제출 시 서면결의서 자동 발송'); assert.equal(saved.votes.length, 2); assert.equal(saved.meetings.length, 5);
    console.log('OK — 모든 점검 통과');
  } finally { srv.kill(); relaySrv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error('FAIL', e); process.exitCode = 1; });
