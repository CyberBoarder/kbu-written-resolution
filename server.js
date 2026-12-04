// 위원회 온라인 서면결의 시스템 서버 (Node.js 18 이상)
// 실행: ADMIN_PASSWORD=관리자비번 node server.js   (설정은 .env.example 참고)
// 저장소: STORE=json (파일, 기본) | STORE=pg (DATABASE_URL, 디스크 없는 무료 호스팅용)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Form = require('./public/form.js');

const env = process.env;
const PORT = Number(env.PORT || 8080);
const HOST = env.HOST || '0.0.0.0';
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || '';
const STORE = env.STORE || 'json';
const DATA_DIR = path.resolve(env.DATA_DIR || path.join(__dirname, 'data'));
const SEED_DIR = path.resolve(env.SEED_DIR || path.join(__dirname, 'seed'));
const TRUST_PROXY = env.TRUST_PROXY === '1';           // Render / Cloudflare / Nginx 뒤에서 실제 IP·https 헤더 신뢰
// https:// 로 시작하지 않는 값(빈칸, "none" 등)은 메일 미설정으로 본다
// 릴레이(Apps Script 웹 앱): https URL(로컬 시험은 http://localhost)과 16자 이상 키가 있을 때만 사용. 빈칸·"none" 은 미설정
const MAIL_RELAY_URL = /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(env.MAIL_RELAY_URL || '') ? env.MAIL_RELAY_URL : '';
const MAIL_RELAY_KEY = MAIL_RELAY_URL && (env.MAIL_RELAY_KEY || '').length >= 16 ? env.MAIL_RELAY_KEY : '';
const MAIL_NO_REPLY = env.MAIL_NO_REPLY !== '0';   // 기본: Workspace no-reply 주소로 발송 (릴레이 계정 숨김)
const MEMBER_MAIL_LIMIT = 3;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MATERIAL_TYPES = ['.pdf', '.html', '.png', '.jpg', '.jpeg'];

if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 8) { console.error('ADMIN_PASSWORD(8자 이상)를 지정하세요.'); process.exit(1); }
if (!['json', 'pg'].includes(STORE)) { console.error('STORE 는 json 또는 pg 입니다.'); process.exit(1); }

let store, db;   // main() 에서 연결

// ---------- 공통 ----------
const now = () => new Date().toISOString();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const normName = (s) => String(s || '').replace(/\s/g, '');
const normCode = (s) => String(s || '').replace(/[\s-]/g, '').toUpperCase();
const str = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const maskEmail = (e) => { if (!e) return ''; const [u, d] = e.split('@'); return `${u.slice(0, 2)}${'*'.repeat(Math.max(3, u.length - 2))}@${d}`; };
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(crypto.randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
const nextId = (t) => (db.seq[t] = (db.seq[t] || 0) + 1);
const byId = (table, id) => db[table].find((r) => r.id === Number(id));
const err = (msg, code = 400) => Object.assign(new Error(msg), { code });
// 담당자 비밀번호: scrypt + 개별 salt
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => ({ salt, hash: crypto.scryptSync(String(pw), salt, 32).toString('hex') });
const checkPw = (pw, m) => !!m.hash && safeEq(crypto.scryptSync(String(pw), m.salt, 32).toString('hex'), m.hash);
const newPassword = () => crypto.randomBytes(9).toString('base64url');   // 12자

function audit(actor, meetingId, action, detail, ip) {
  db.audit_log.push({ at: now(), actor, meetingId: meetingId || null, action, detail: detail || '', ip: ip || '' });
}

// ---------- 회의 가져오기 (로컬 seed/meeting.json 과 관리자 화면 업로드 공용) ----------
// bundle: { committee:{name,orgLabel}, meeting:{title,receiptPrefix,opensAt,closesAt,form}, agenda:[{title,formTitle,material,materialData(base64)}], members:[{org,position,name,email}] }
async function importMeeting(b, code, owner = { id: null, actor: 'system' }) {
  if (!b || !b.committee || !b.meeting || !Array.isArray(b.agenda) || !b.agenda.length || !Array.isArray(b.members)) throw err('회의 파일 형식이 올바르지 않습니다.');
  let committee = db.committees.find((c) => c.name === str(b.committee.name, 60));
  if (!committee) { committee = { id: nextId('committees'), name: str(b.committee.name, 60), orgLabel: str(b.committee.orgLabel, 100) }; db.committees.push(committee); }
  code = normCode(code) || newCode();
  const meeting = {
    id: nextId('meetings'), committeeId: committee.id, title: str(b.meeting.title, 120), status: 'open',
    opensAt: b.meeting.opensAt || null, closesAt: b.meeting.closesAt || null, receiptPrefix: str(b.meeting.receiptPrefix, 10) || 'RES',
    entryCodeHash: sha256(code), form: b.meeting.form, ownerId: owner.id, createdAt: now(),
  };
  db.meetings.push(meeting);
  for (const [i, a] of b.agenda.entries()) {
    const item = { id: nextId('agenda_items'), meetingId: meeting.id, seq: i + 1, title: str(a.title, 200), formTitle: str(a.formTitle, 200), material: null };
    const ext = path.extname(String(a.material || '')).toLowerCase();
    if (a.materialData && MATERIAL_TYPES.includes(ext)) {
      item.material = `${item.id}-${crypto.randomBytes(4).toString('hex')}${ext}`;
      await store.putFile(item.material, Buffer.from(a.materialData, 'base64'));
    }
    db.agenda_items.push(item);
  }
  setRoster(meeting, b.members);
  audit(owner.actor, meeting.id, '회의 가져오기', `안건 ${b.agenda.length}건, 위원 ${b.members.length}명`);
  await store.save();
  return { meeting, code };
}

async function seedIfEmpty() {
  const file = path.join(SEED_DIR, 'meeting.json');
  if (db.meetings.length || !fs.existsSync(file)) return;
  const b = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const a of b.agenda) {
    const f = a.material && path.join(SEED_DIR, 'materials', path.basename(a.material));
    if (f && fs.existsSync(f)) a.materialData = fs.readFileSync(f).toString('base64');
  }
  const { meeting, code } = await importMeeting(b, env.SEED_ENTRY_CODE);
  console.log(`[seed] "${meeting.title}" 등록. 위원 입장 코드: ${code}  (지금 한 번만 표시됩니다. 분실 시 관리자 화면에서 재발급)`);
}

function setRoster(meeting, rows) {
  const clean = rows.map((r) => ({ org: str(r.org, 60), position: str(r.position, 60), name: str(r.name, 40), email: str(r.email, 120).toLowerCase() }))
    .filter((r) => r.name);
  const names = clean.map((r) => normName(r.name));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw err(`명단에 같은 성명(${dup})이 두 번 있습니다. 성명으로 본인을 구분하므로 표기를 다르게 해 주세요.`);
  for (const r of clean) if (r.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) throw err(`${r.name}: 이메일 형식이 올바르지 않습니다.`);
  const current = db.meeting_members.filter((mm) => mm.meetingId === meeting.id);
  for (const mm of current) {
    const m = byId('members', mm.memberId);
    if (activeVote(meeting.id, m.id) && !names.includes(normName(m.name))) throw err(`${m.name} 위원은 이미 제출해서 명단에서 뺄 수 없습니다. 먼저 제출을 무효화하세요.`);
  }
  const keep = clean.map((r, i) => {
    let m = current.map((mm) => byId('members', mm.memberId)).find((x) => normName(x.name) === normName(r.name));
    if (m) Object.assign(m, r); else { m = { id: nextId('members'), ...r }; db.members.push(m); }
    const old = current.find((mm) => mm.memberId === m.id);
    return { ...(old || { firstSeenAt: null, consentAt: null, viewedAt: null }), meetingId: meeting.id, memberId: m.id, seq: i + 1 };
  });
  db.meeting_members = db.meeting_members.filter((mm) => mm.meetingId !== meeting.id).concat(keep);
}

// ---------- 회의·위원 ----------
const activeVote = (meetingId, memberId) => db.votes.find((v) => v.meetingId === meetingId && v.memberId === memberId && !v.voidedAt);
const agendaOf = (meetingId) => db.agenda_items.filter((a) => a.meetingId === meetingId).sort((a, b) => a.seq - b.seq);
const rosterOf = (meetingId) => db.meeting_members.filter((mm) => mm.meetingId === meetingId).sort((a, b) => a.seq - b.seq)
  .map((mm) => ({ mm, member: byId('members', mm.memberId) }));
function isOpen(m) {
  const t = Date.now();
  return m.status === 'open' && (!m.opensAt || t >= Date.parse(m.opensAt)) && (!m.closesAt || t < Date.parse(m.closesAt));
}
const publicVote = (v) => ({
  id: v.id, items: Object.fromEntries(v.items.map((i) => [i.agendaId, { choice: i.choice, opinion: i.opinion }])),
  signature: v.signature, receiptNo: v.receiptNo, submittedAt: v.submittedAt, confirmCode: v.confirmCode, voidedAt: v.voidedAt || null, voidReason: v.voidReason || '',
});
function formData(meeting, member, vote) {
  return {
    form: meeting.form,
    agenda: agendaOf(meeting.id).map((a) => ({ id: a.id, title: a.title, formTitle: a.formTitle })),
    member: { org: member.org, position: member.position, name: member.name },
    vote: vote ? publicVote(vote) : null,
  };
}

// ---------- 서명 PNG 검증 (기존 Apps Script png_ 이식) ----------
function checkSignature(s) {
  if (typeof s !== 'string' || s.length > 280000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(s)) throw err('서명을 다시 그려 주세요.');
  const b = Buffer.from(s.slice(s.indexOf(',') + 1), 'base64');
  const ok = b.length >= 80 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && b.readUInt32BE(12) === 0x49484452;
  if (!ok) throw err('서명 이미지 형식을 확인하세요.');
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  if (w < 2 || h < 2 || w > 1100 || h > 400) throw err('서명 크기를 확인하세요.');
}

// preview=true: 미리보기(테스트). 검증·결의서 생성만 하고 DB·감사 로그에는 남기지 않는다.
function submitVote(meeting, member, body, req, preview = false) {
  if (!preview && !isOpen(meeting)) throw err('제출 기간이 아닙니다.');
  if (!preview && activeVote(meeting.id, member.id)) throw err('이미 제출했습니다. 수정이 필요하면 담당자에게 제출 무효화를 요청하세요.');
  const given = Array.isArray(body.items) ? body.items : [];
  const items = agendaOf(meeting.id).map((a) => {
    const it = given.find((g) => Number(g.agendaId) === a.id);
    if (!it || !Form.CHOICES.includes(it.choice)) throw err(`"${a.title}" 안건의 의견을 선택하세요.`);
    const opinion = str(it.opinion, 500);
    if (it.choice === '수정의견' && !opinion) throw err('수정의견 내용을 입력하세요(500자 이내).');
    return { agendaId: a.id, choice: it.choice, opinion: it.choice === '수정의견' ? opinion : '' };
  });
  checkSignature(body.signature);
  const n = db.votes.filter((v) => v.meetingId === meeting.id).length + 1;
  const ymd = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
  const vote = {
    id: preview ? 0 : nextId('votes'), meetingId: meeting.id, memberId: member.id,
    receiptNo: preview ? `미리보기-${ymd}` : `${meeting.receiptPrefix}-${ymd}-${String(n).padStart(4, '0')}`, submittedAt: now(), items, signature: body.signature,
    ip: clientIp(req), userAgent: str(req.headers['user-agent'], 300), voidedAt: null, voidReason: '',
  };
  vote.contentHash = sha256(JSON.stringify([meeting.id, member.id, items, vote.signature, vote.submittedAt]));
  vote.confirmCode = `${vote.contentHash.slice(0, 4)}-${vote.contentHash.slice(4, 8)}`.toUpperCase();
  if (preview) return vote;
  db.votes.push(vote);
  audit(member.name, meeting.id, '제출', `${vote.receiptNo} ${items.map((i) => i.choice).join(',')}`, vote.ip);
  return vote;
}

// ---------- 릴레이 (Apps Script MailRelay.gs): 메일 · 드라이브 저장 ----------
const relayOn = () => !!(MAIL_RELAY_URL && MAIL_RELAY_KEY);
async function relay(body) {
  if (!relayOn()) throw new Error('릴레이(메일·드라이브)가 설정되지 않았습니다.');
  const r = await fetch(MAIL_RELAY_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(90000),
    body: JSON.stringify({ key: MAIL_RELAY_KEY, ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const ownerOf = (m) => (m.ownerId ? db.managers.find((x) => x.id === m.ownerId) : null);
const safeFile = (s) => String(s).replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 150);

// 메일 발송 테스트: 이 회의의 실제 발신 설정(no-reply·표시 이름·회신 주소)으로 견본 결의서 PDF를 보낸다. 제출 기록은 만들지 않음.
const SAMPLE_SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADwAAAAUCAAAAAD0aAH1AAAAEklEQVR4nGNgGAWjYBSMgqELAATEAAE0eCSYAAAAAElFTkSuQmCC';
const TEST_MAIL_GAP = 60e3;          // 시험 메일 재발송 간격
const testMailCount = new Map();   // actor → [시각...]  (ponytail: 메모리 기준, 재시작 시 초기화)
async function sendTestMail(meeting, to, actor) {
  if (!relayOn()) throw err('메일 릴레이(Apps Script)가 설정되지 않았습니다.');
  to = str(to, 120).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw err('받을 메일 주소를 확인하세요.');
  const recent = (testMailCount.get(actor) || []).filter((t) => t > Date.now() - 3600e3);
  const wait = recent.length ? Math.ceil((recent[recent.length - 1] + TEST_MAIL_GAP - Date.now()) / 1000) : 0;
  if (wait > 0) throw Object.assign(err(`시험 메일은 ${TEST_MAIL_GAP / 1000}초 간격으로 보낼 수 있습니다. ${wait}초 후 다시 시도하세요.`, 429), { retryAfter: wait });
  if (recent.length >= 10) throw Object.assign(err('메일 발송 테스트는 1시간에 10번까지입니다.', 429), { retryAfter: Math.ceil((recent[0] + 3600e3 - Date.now()) / 1000) });
  testMailCount.set(actor, [...recent, Date.now()]);
  const committee = byId('committees', meeting.committeeId), owner = ownerOf(meeting);
  const ymd = Form.kst(now()).slice(0, 10).replace(/-/g, '');
  const vote = { receiptNo: `시험-${ymd}`, submittedAt: now(), confirmCode: 'TEST-0000', signature: SAMPLE_SIG,
    items: agendaOf(meeting.id).map((a) => ({ agendaId: a.id, choice: '원안찬성', opinion: '' })) };
  const sample = { org: '(시험)', position: '위원', name: '홍길동' };
  const title = `[시험] ${meeting.form.title}`;
  const html = Form.documentHtml([Form.page(formData(meeting, sample, vote))], title);
  const bodyHtml = '<p><b>메일 발송 테스트입니다.</b> 위원에게 가는 메일과 같은 발신 설정으로 보냈습니다.</p>'
    + '<p>확인할 것: ① 보낸사람 이름·주소 ② 답장을 눌렀을 때 받는 사람(담당자 메일) ③ 첨부 PDF의 양식과 서명 자리의 검은 사각형(서명 이미지 표시 확인)</p>'
    + `<p>회의: ${Form.esc(meeting.title)} · 회신 주소: ${owner && owner.email ? Form.esc(owner.email) : '없음(담당자 이메일 미등록)'}</p>`;
  let result = 'ok';
  try {
    await relay({ action: 'mail', to, subject: `[서면결의 시험] ${meeting.form.title}`, body: bodyHtml, html, filename: `${safeFile(title)}.pdf`,
      senderName: `${committee.name} 서면결의${owner ? ` (담당 ${owner.name})` : ''}`, replyTo: owner && owner.email ? owner.email : '', noReply: MAIL_NO_REPLY });
  } catch (e) { result = `실패: ${e.message}`; }
  db.mail_log.push({ voteId: null, meetingId: meeting.id, memberId: null, to: maskEmail(to), by: 'test', sentAt: now(), result });
  audit(actor, meeting.id, '메일 발송 테스트', `${maskEmail(to)} ${result}`);
  await store.save();
  if (result !== 'ok') throw err(`발송 실패: ${result.slice(4)}`, 502);
  return maskEmail(to);
}

// ---------- 위원 안내 메일 (입장 코드·링크) ----------
// 입장 코드는 해시로만 저장하므로, 보내는 사람이 현재 코드를 입력해야 한다(틀리면 거부).
const INVITE_GAP = 5 * 60e3;              // 같은 회의 안내 발송 간격
const INVITE_MEMBER_GAP = 30 * 60e3;      // 같은 위원에게 다시 보내는 최소 간격
function baseUrl(req) {
  if (env.PUBLIC_BASE_URL) return env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const proto = TRUST_PROXY ? String(req.headers['x-forwarded-proto'] || 'https').split(',')[0] : req.socket.encrypted ? 'https' : 'http';
  return `${proto}://${req.headers.host}`;
}
// 안내 메일 초안: 담당자가 본인 메일로 직접 보내도록 받는 사람·제목·본문(일반 텍스트)만 만들어 준다. 발송·기록 변경 없음.
// 안내 메일 문구 (회의 설정의 '안내 메일 문구'로 채움). 같은 본문을 초안·시스템 발송에 함께 쓴다.
const josa = (w, a, b) => { const c = String(w).trim().slice(-1).charCodeAt(0) - 0xac00; return c >= 0 && c <= 11171 && c % 28 ? a : b; };
function krDate(iso, withTime) {
  const k = Form.kst(iso), [Y, M, D] = k.slice(0, 10).split('-').map(Number), t = k.slice(11, 16);
  const wd = '일월화수목금토'[new Date(Date.UTC(Y, M - 1, D)).getUTCDay()];
  return `${Y}. ${M}. ${D}.(${wd})${withTime && t !== '00:00' ? ` ${t}` : ''}`;
}
function inviteContent(meeting, code, req) {
  const committee = byId('committees', meeting.committeeId), owner = ownerOf(meeting), m = meeting.mail || {};
  const agenda = agendaOf(meeting.id), link = `${baseUrl(req)}/?code=${code}`;
  const sender = m.sender || (owner ? owner.name : ''), org = m.org || '', name = m.meetingName || meeting.title;
  const start = krDate(meeting.opensAt || now(), true), end = meeting.closesAt ? krDate(meeting.closesAt, true) : '';
  const contact = m.contact || [org, sender].filter(Boolean).join(' ') + (owner && owner.email ? `\n(${owner.email})` : '');
  const text = [
    `${committee.name} 위원님께`,
    `안녕하십니까.${org || sender ? ` ${[org, sender].filter(Boolean).join(' ')}입니다.` : ''}`,
    `${name}${josa(name, '을', '를')} 서면결의로 개최합니다. 아래 심사 페이지에 접속하셔서 안건별 심의를 진행해 주시기 바랍니다.`,
    '□ 회의 개요',
    ...(m.purpose ? [`o 목적: ${m.purpose}`] : []),
    `o 심의 기간: ${start}${end ? ` ~ ${end}` : ' 부터'}`,
    'o 방식: 서면결의(웹페이지 심사)',
    '□ 심의 안건',
    ...agenda.map((a) => `* ${a.title}`),
    '□ 심사 방법',
    `o 심사 페이지: ${link}`,
    `o 입장코드: ${code}`,
    'o 페이지에서 안건별 상세 자료와 회의자료를 확인하신 후 의결 의견을 입력해 주십시오.',
    '□ 심의 완료 확인',
    relayOn() ? '심의를 마치시면 등록된 보직자 메일로 서면결의서가 자동 발송됩니다. 서면결의서 메일을 받으셨다면 심의가 정상 처리된 것입니다.'
      : '심의를 마치시면 화면에 서면결의서가 표시됩니다. 같은 링크로 다시 들어오시면 언제든 확인하실 수 있습니다.',
    ...(contact.trim() ? [`문의: ${contact.trim()}`] : []),
    '감사합니다.',
  ].join('\n');
  const html = Form.esc(text).replace(Form.esc(link), `<a href="${Form.esc(link)}">${Form.esc(link)}</a>`).replace(/\n/g, '<br/>');
  return { subject: `[서면결의] ${committee.name} - ${name}`, text, html, committee, owner };
}

// 안내 메일 초안: 담당자가 본인 메일로 직접 보내도록 받는 사람·제목·본문(일반 텍스트)만 만들어 준다. 발송·기록 변경 없음.
function inviteDraft(meeting, code, target, req) {
  code = normCode(code);
  if (!code || !safeEq(meeting.entryCodeHash, sha256(code))) throw err('입장 코드가 현재 코드와 다릅니다. 모르면 "입장 코드 재발급" 후 새 코드를 넣으세요.');
  const c = inviteContent(meeting, code, req);
  const rows = rosterOf(meeting.id).filter(({ member }) => target !== 'pending' || !activeVote(meeting.id, member.id));
  const to = rows.filter((r) => r.member.email).map((r) => r.member.email);
  const noEmail = rows.filter((r) => !r.member.email).map((r) => `${r.member.org} ${r.member.position} ${r.member.name}`);
  const recentCut = Date.now() - INVITE_MEMBER_GAP;
  const recipients = rows.filter((r) => r.member.email).map((r) => ({ name: r.member.name, org: r.member.org, position: r.member.position, email: maskEmail(r.member.email), recent: !!(r.mm.invitedAt && Date.parse(r.mm.invitedAt) > recentCut) }));
  return { to, noEmail, recipients, subject: c.subject, text: c.text, count: rows.length, open: isOpen(meeting) };
}

async function sendInvites(meeting, code, target, req, actor) {
  if (!relayOn()) throw err('메일 릴레이(Apps Script)가 설정되지 않았습니다.');
  if (!isOpen(meeting)) throw err('회의 상태를 "진행"으로 바꾸고(시작·마감 시각 안) 저장한 뒤 보내세요.');
  code = normCode(code);
  if (!code || !safeEq(meeting.entryCodeHash, sha256(code))) throw err('입장 코드가 현재 코드와 다릅니다. 모르면 "입장 코드 재발급" 후 새 코드를 넣으세요.');
  const wait = meeting.lastInviteAt ? Math.ceil((Date.parse(meeting.lastInviteAt) + INVITE_GAP - Date.now()) / 1000) : 0;
  if (wait > 0) throw Object.assign(err(`안내 메일은 ${INVITE_GAP / 60e3}분 간격으로 보낼 수 있습니다. ${wait}초 후 다시 시도하세요.`, 429), { retryAfter: wait });
  meeting.lastInviteAt = now();
  const { subject, html: body, committee, owner } = inviteContent(meeting, code, req);
  const out = { sent: 0, failed: 0, skipped: 0, noEmail: 0 };
  for (const { mm, member } of rosterOf(meeting.id)) {
    if (target === 'pending' && activeVote(meeting.id, member.id)) { out.skipped++; continue; }
    if (!member.email) { out.noEmail++; continue; }
    if (mm.invitedAt && Date.parse(mm.invitedAt) > Date.now() - INVITE_MEMBER_GAP) { out.skipped++; continue; }
    const notice = Form.documentHtml([`<section class="rf-page"><p class="rf-t">${body}</p></section>`], '서면결의 안내');
    let result = 'ok';
    try {
      await relay({ action: 'mail', to: member.email, subject, body, html: notice, filename: `${safeFile(`${committee.name} 서면결의 안내`)}.pdf`,
        senderName: `${committee.name} 서면결의${owner ? ` (담당 ${owner.name})` : ''}`, replyTo: owner && owner.email ? owner.email : '', noReply: MAIL_NO_REPLY });
      mm.invitedAt = now(); out.sent++;
    } catch (x) { result = `실패: ${x.message}`; out.failed++; }
    db.mail_log.push({ voteId: null, meetingId: meeting.id, memberId: member.id, to: maskEmail(member.email), by: 'invite', sentAt: now(), result });
  }
  audit(actor, meeting.id, '위원 안내 메일', `${target === 'pending' ? '미제출자' : '전체'}: 발송 ${out.sent}, 실패 ${out.failed}, 생략 ${out.skipped}, 메일 없음 ${out.noEmail}`, clientIp(req));
  await store.save();
  return out;
}

async function sendResolutionMail(vote, by) {
  const meeting = byId('meetings', vote.meetingId), member = byId('members', vote.memberId);
  if (!relayOn()) throw err('메일 발송이 아직 설정되지 않았습니다. 인쇄/PDF 저장을 이용해 주세요.');
  if (!member.email) throw err('등록된 이메일이 없습니다. 담당자에게 문의하세요.');
  const committee = byId('committees', meeting.committeeId), owner = ownerOf(meeting);
  const title = `${meeting.form.title} - ${member.name}`;
  const html = Form.documentHtml([Form.page(formData(meeting, member, vote))], title);
  const bodyHtml = `<p>${Form.esc(member.name)} 위원님, 제출하신 서면결의서를 보내드립니다.</p>`
    + `<p>접수번호 <b>${vote.receiptNo}</b> · 접수 ${Form.kst(vote.submittedAt)} KST · 확인코드 ${vote.confirmCode}</p>`
    + `<p>첨부 PDF를 확인해 주세요.${owner && owner.email ? ' 문의는 이 메일에 회신하시면 담당자에게 전달됩니다.' : ' 이 메일은 발신 전용입니다.'}</p>`;
  let result = 'ok';
  try {
    await relay({
      action: 'mail', to: member.email, subject: `[서면결의] ${title}`, body: bodyHtml, html, filename: `${safeFile(title)}.pdf`,
      senderName: `${committee.name} 서면결의${owner ? ` (담당 ${owner.name})` : ''}`,
      replyTo: owner && owner.email ? owner.email : '', noReply: MAIL_NO_REPLY,
    });
  } catch (e) { result = `실패: ${e.message}`; }
  db.mail_log.push({ voteId: vote.id, meetingId: meeting.id, memberId: member.id, to: maskEmail(member.email), by, sentAt: now(), result });
  await store.save();
  if (result !== 'ok') throw err('메일 발송에 실패했습니다. 잠시 후 다시 시도하거나 담당자에게 문의하세요.', 502);
  return maskEmail(member.email);
}

// ---------- 드라이브 자동 저장 (회의 설정의 저장 폴더 → 회의별 하위 폴더) ----------
const driveSub = (m) => safeFile(`${m.title} (#${m.id})`);
function parseFolderId(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  const m = s.match(/\/folders\/([\w-]{10,})/) || s.match(/[?&]id=([\w-]{10,})/) || s.match(/^([\w-]{10,})$/);
  if (!m) throw err('드라이브 폴더 링크 형식이 올바르지 않습니다. 폴더를 열고 주소창의 링크를 붙여넣으세요.');
  return m[1];
}
// 위원 제출 1건 → PDF 저장. 실패해도 제출은 그대로이고, 관리자 화면에서 다시 저장할 수 있다.
async function driveSaveVote(v) {
  const m = byId('meetings', v.meetingId);
  if (!m.driveFolderId || !relayOn() || v.voidedAt || (v.drive && v.drive.fileId)) return;
  const member = byId('members', v.memberId);
  const mm = db.meeting_members.find((x) => x.meetingId === m.id && x.memberId === member.id);
  const name = `${safeFile(`${String(mm ? mm.seq : 0).padStart(2, '0')}_${member.org}_${member.name}_${v.receiptNo}`)}.pdf`;
  try {
    const r = await relay({ action: 'save', folderId: m.driveFolderId, subfolder: driveSub(m), filename: name, html: Form.documentHtml([Form.page(formData(m, member, v))], name) });
    v.drive = { fileId: r.fileId, url: r.url, name, at: now() }; v.driveError = '';
  } catch (e) { v.driveError = `${driveHint(e.message)} (원문: ${e.message})`; }
  await store.save();
}
async function driveMarkVoid(v) {
  if (!v.drive || !v.drive.fileId || !relayOn()) return;
  try { await relay({ action: 'rename', fileId: v.drive.fileId, name: `[무효] ${v.drive.name}` }); v.drive.name = `[무효] ${v.drive.name}`; }
  catch (e) { v.driveError = `무효 표시 실패: ${e.message}`; }
  await store.save();
}
const later = (p) => p.catch((e) => console.error('[drive]', e.message));
// 릴레이 오류 → 담당자가 할 일 (권한 미승인 / 폴더 미공유 / 키 불일치 / 구버전)
function driveHint(msg) {
  if (/permission to call|Required permissions|authorization/i.test(msg)) return '릴레이 계정이 드라이브 권한을 아직 승인하지 않았습니다. Apps Script 편집기에서 authorize 함수를 실행해 "허용"한 뒤 다시 시도하세요.';
  if (/not found|찾을 수 없|No item with the given ID|Access denied|액세스|권한이 없/i.test(msg)) return '폴더를 찾을 수 없거나 쓸 권한이 없습니다. 이 폴더를 릴레이 계정에 편집자로 공유했는지, 링크가 맞는지 확인하세요.';
  if (/unauthorized/.test(msg)) return '서버와 Apps Script의 키(MAIL_RELAY_KEY / RELAY_KEY)가 다릅니다.';
  if (/bad recipient|unknown action/.test(msg)) return 'Apps Script가 예전 버전입니다. 배포 관리에서 새 버전으로 다시 배포하세요.';
  return '잠시 후 다시 시도하세요.';
}

// ---------- 집계 ----------
function results(meeting) {
  const roster = rosterOf(meeting.id);
  const votes = roster.map((r) => activeVote(meeting.id, r.member.id)).filter(Boolean);
  const total = roster.length, submitted = votes.length;
  return {
    total, submitted, quorum: submitted * 2 > total,
    agenda: agendaOf(meeting.id).map((a) => {
      const counts = Object.fromEntries(Form.CHOICES.map((c) => [c, 0]));
      const opinions = [];
      for (const v of votes) {
        const it = v.items.find((i) => i.agendaId === a.id);
        if (!it) continue;
        counts[it.choice]++;
        if (it.opinion) opinions.push({ name: byId('members', v.memberId).name, opinion: it.opinion });
      }
      return { id: a.id, title: a.title, counts, approveMajority: counts['원안찬성'] * 2 > submitted, opinions };
    }),
  };
}

function csv(meeting) {
  const agenda = agendaOf(meeting.id);
  const head = ['순번', '소속', '직위', '성명', '상태', ...agenda.flatMap((a) => [`${a.title} 의견`, '수정의견 내용']), '접수번호', '접수시각(KST)', '확인코드'];
  const lines = [head];
  for (const { mm, member } of rosterOf(meeting.id)) {
    const v = activeVote(meeting.id, member.id);
    lines.push([mm.seq, member.org, member.position, member.name, v ? '제출' : '미제출',
      ...agenda.flatMap((a) => { const it = v && v.items.find((i) => i.agendaId === a.id); return [it ? it.choice : '', it ? it.opinion : '']; }),
      v ? v.receiptNo : '', v ? Form.kst(v.submittedAt) : '', v ? v.confirmCode : '']);
  }
  const esc = (x) => { const s = String(x ?? ''); return /[",\n\r]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };
  return '﻿' + lines.map((l) => l.map(esc).join(',')).join('\r\n');
}

// 위원회 이름이 바뀌면 결의서 양식의 제목·위원회명 속 옛 이름도 새 이름으로 (예: "경복대학교 입학정원조정위원회" → "경복대학교 AID추진위원회")
function renameInForm(form, oldName, newName) {
  if (!oldName || oldName === newName) return;
  for (const k of ['title', 'committeeLabel']) {
    if (form[k] && form[k].includes(oldName)) form[k] = form[k].split(oldName).join(newName);
    else if (!form[k]) form[k] = k === 'title' ? `${newName} 안건 서면결의서` : newName;
  }
}
const ownerName = (m) => (m.ownerId ? (db.managers.find((x) => x.id === m.ownerId) || {}).name || '' : '');
function adminState(meeting) {
  return {
    meeting: { ...meeting, entryCodeHash: undefined, open: isOpen(meeting), ownerName: ownerName(meeting) },
    committee: byId('committees', meeting.committeeId),
    agenda: agendaOf(meeting.id),
    roster: rosterOf(meeting.id).map(({ mm, member }) => {
      const v = activeVote(meeting.id, member.id);
      const status = v ? '제출완료' : mm.viewedAt ? '자료열람' : mm.firstSeenAt ? '입장' : '미입장';
      return { ...member, seq: mm.seq, status, firstSeenAt: mm.firstSeenAt, viewedAt: mm.viewedAt, invitedAt: mm.invitedAt || null, vote: v ? publicVote(v) : null };
    }),
    voided: db.votes.filter((v) => v.meetingId === meeting.id && v.voidedAt).map((v) => ({ ...publicVote(v), name: byId('members', v.memberId).name })),
    mail: db.mail_log.filter((m) => m.meetingId === meeting.id),
    mailEnabled: relayOn(),
    driveEnabled: relayOn(),
    drive: Object.fromEntries(db.votes.filter((v) => v.meetingId === meeting.id).map((v) => [v.id, { url: v.drive ? v.drive.url : '', name: v.drive ? v.drive.name : '', error: v.driveError || '' }])),
    results: results(meeting),
  };
}

// ---------- HTTP ----------
const sessions = new Map();   // token → { kind:'member'|'admin', meetingId, memberId, exp }  (재시작 시 다시 입장)
const SESSION_MS = 12 * 3600e3;
function newSession(res, req, data) {
  const token = crypto.randomBytes(24).toString('base64url');
  sessions.set(token, { ...data, exp: Date.now() + SESSION_MS });
  const name = data.kind === 'admin' ? 'asid' : 'sid';
  const secure = (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https') || req.socket.encrypted ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${name}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${secure}`);
}
const actorOf = (sess) => (sess.role === 'manager' ? `담당자:${(db.managers.find((x) => x.id === sess.managerId) || {}).loginId || sess.managerId}` : 'admin');
function dropSessions(managerId, keepToken) { for (const [k, s] of sessions) if (s.managerId === managerId && k !== keepToken) sessions.delete(k); }
function getSession(req, kind) {
  const name = kind === 'admin' ? 'asid' : 'sid';
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  const s = m && sessions.get(m[1]);
  if (!s || s.kind !== kind || s.exp < Date.now()) return null;
  return { ...s, token: m[1] };
}
function clientIp(req) {
  if (TRUST_PROXY) return String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress).trim();
  return req.socket.remoteAddress || '';
}
const fails = new Map();      // ip|kind → { n, until }
function throttle(req, kind) {
  const k = `${clientIp(req)}|${kind}`, f = fails.get(k);
  if (f && f.until > Date.now()) throw err('시도가 너무 많습니다. 10분 후 다시 시도하세요.', 429);
  return {
    fail() { const x = fails.get(k) || { n: 0, until: 0 }; x.n++; if (x.n >= 10) { x.n = 0; x.until = Date.now() + 600e3; } fails.set(k, x); },
    ok() { fails.delete(k); },
  };
}

const SEC_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN', 'Cache-Control': 'no-store' };
const send = (res, code, obj) => { res.writeHead(code, { ...SEC_HEADERS, 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const readBody = (req, limit = 1e6) => new Promise((resolve, reject) => {
  let size = 0; const chunks = [];
  req.on('data', (c) => { size += c.length; if (size > limit) { reject(err('요청이 너무 큽니다.', 413)); req.destroy(); } else chunks.push(c); });
  req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(err('요청 형식이 올바르지 않습니다.')); } });
  req.on('error', reject);
});
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml' };
const typeOf = (f) => TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream';
function sendStatic(res, file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, SEC_HEADERS); return res.end('Not found'); }
  res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': typeOf(file), 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

async function sendMaterial(res, meeting, agendaId) {
  const a = byId('agenda_items', agendaId);
  const buf = a && a.meetingId === meeting.id && a.material && await store.getFile(a.material);
  if (!buf) return send(res, 404, { error: '자료가 없습니다.' });
  res.writeHead(200, {
    ...SEC_HEADERS, 'Content-Type': typeOf(a.material),
    'Content-Security-Policy': "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; font-src https: data:",
  });
  return res.end(buf);
}

// ---------- 위원 화면 미리보기 (관리자·담당자 테스트용) ----------
// 관리자가 /api/admin/meeting/:id/preview 로 만든 세션. 진행 상태·제출본은 세션(메모리)에만 두고 DB에는 아무것도 남기지 않는다.
const PREVIEW_MEMBER = { id: 0, org: '미리보기', position: '위원', name: '홍길동', email: '' };
async function previewApi(req, res, p, s) {
  const meeting = byId('meetings', s.meetingId);
  if (!meeting) return send(res, 401, { error: '회의가 없습니다.' });
  const st = s.state;
  if (p === '/api/me' && req.method === 'GET') {
    return send(res, 200, {
      preview: true, realStatus: meeting.status, realOpen: isOpen(meeting),
      meeting: { title: meeting.title, open: true, status: meeting.status, closesAt: meeting.closesAt },
      committee: byId('committees', meeting.committeeId).name,
      ...formData(meeting, PREVIEW_MEMBER, null), vote: st.vote ? publicVote(st.vote) : null,
      materials: agendaOf(meeting.id).filter((a) => a.material).map((a) => ({ id: a.id, title: a.title, type: path.extname(a.material).slice(1) })),
      emailMasked: '', mailEnabled: false, mailLeft: 0, consented: st.consent, viewed: st.viewed,
    });
  }
  if (p === '/api/progress' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.step === 'consent') st.consent = true; else if (b.step === 'viewed') st.viewed = true; else return send(res, 400, { error: '알 수 없는 단계' });
    return send(res, 200, { ok: true });
  }
  const mat = p.match(/^\/api\/material\/(\d+)$/);
  if (mat && req.method === 'GET') return sendMaterial(res, meeting, mat[1]);
  if (p === '/api/vote' && req.method === 'POST') {
    if (!st.consent) return send(res, 400, { error: '본인 확인과 개인정보 안내 동의를 먼저 해 주세요.' });
    st.vote = submitVote(meeting, PREVIEW_MEMBER, await readBody(req), req, true);
    return send(res, 200, { ok: true, vote: publicVote(st.vote) });
  }
  if (p === '/api/mail' && req.method === 'POST') return send(res, 400, { error: '미리보기에서는 메일이 발송되지 않습니다.' });
  if (p === '/api/preview/reset' && req.method === 'POST') { Object.assign(st, { consent: false, viewed: false, vote: null }); return send(res, 200, { ok: true }); }
  return send(res, 404, { error: 'not found' });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const ip = clientIp(req);

  if (!p.startsWith('/api/')) {
    if (p === '/' || p === '/index.html') return sendStatic(res, path.join(PUBLIC_DIR, 'index.html'));
    if (p === '/admin' || p === '/admin.html') return sendStatic(res, path.join(PUBLIC_DIR, 'admin.html'));
    const f = path.normalize(path.join(PUBLIC_DIR, p));
    if (!f.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(404); return res.end(); }
    return sendStatic(res, f);
  }
  if (p === '/api/health') return send(res, 200, { ok: true });

  // ----- 위원 -----
  if (p === '/api/enter' && req.method === 'POST') {
    const t = throttle(req, 'enter');
    const b = await readBody(req);
    const meeting = db.meetings.find((m) => m.status !== 'archived' && safeEq(m.entryCodeHash, sha256(normCode(b.code))));
    const row = meeting && rosterOf(meeting.id).find((r) => normName(r.member.name) === normName(b.name));
    if (!row) {
      t.fail(); audit('?', meeting?.id, '입장 실패', meeting ? '명단 불일치' : '코드 불일치', ip); await store.save();
      return send(res, 401, { error: '입장 코드 또는 성명을 확인하세요.' });
    }
    t.ok();
    row.mm.firstSeenAt = row.mm.firstSeenAt || now();
    audit(row.member.name, meeting.id, '입장', '', ip); await store.save();
    newSession(res, req, { kind: 'member', meetingId: meeting.id, memberId: row.member.id });
    return send(res, 200, { ok: true });
  }
  if (p === '/api/logout' && req.method === 'POST') {
    const s = getSession(req, 'member'); if (s) sessions.delete(s.token);
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0'); return send(res, 200, { ok: true });
  }
  if (!p.startsWith('/api/admin/')) {
    const s = getSession(req, 'member');
    if (!s) return send(res, 401, { error: '다시 입장해 주세요.' });
    if (s.preview) return previewApi(req, res, p, sessions.get(s.token));
    const meeting = byId('meetings', s.meetingId), member = byId('members', s.memberId);
    const mm = db.meeting_members.find((x) => x.meetingId === meeting.id && x.memberId === member.id);
    if (!mm) return send(res, 401, { error: '명단에서 제외되었습니다. 담당자에게 문의하세요.' });

    if (p === '/api/me' && req.method === 'GET') {
      const v = activeVote(meeting.id, member.id);
      return send(res, 200, {
        meeting: { title: meeting.title, open: isOpen(meeting), status: meeting.status, closesAt: meeting.closesAt },
        committee: byId('committees', meeting.committeeId).name,
        ...formData(meeting, member, v),
        materials: agendaOf(meeting.id).filter((a) => a.material).map((a) => ({ id: a.id, title: a.title, type: path.extname(a.material).slice(1) })),
        emailMasked: maskEmail(member.email), mailEnabled: relayOn() && !!member.email,
        mailLeft: v ? MEMBER_MAIL_LIMIT - db.mail_log.filter((m) => m.voteId === v.id && m.by === 'member').length : 0,
        consented: !!mm.consentAt, viewed: !!mm.viewedAt,
      });
    }
    if (p === '/api/progress' && req.method === 'POST') {
      const b = await readBody(req);
      if (b.step === 'consent') { mm.consentAt = mm.consentAt || now(); audit(member.name, meeting.id, '본인확인·개인정보 동의', '', ip); }
      else if (b.step === 'viewed') { mm.viewedAt = mm.viewedAt || now(); audit(member.name, meeting.id, '자료 확인', '', ip); }
      else return send(res, 400, { error: '알 수 없는 단계' });
      await store.save(); return send(res, 200, { ok: true });
    }
    const mat = p.match(/^\/api\/material\/(\d+)$/);
    if (mat && req.method === 'GET') return sendMaterial(res, meeting, mat[1]);
    if (p === '/api/vote' && req.method === 'POST') {
      const b = await readBody(req);
      if (!mm.consentAt) return send(res, 400, { error: '본인 확인과 개인정보 안내 동의를 먼저 해 주세요.' });
      const v = submitVote(meeting, member, b, req);
      try { await store.save(); } catch (e) {               // 저장이 확인되지 않으면 접수 취소 → 다시 제출 가능
        db.votes = db.votes.filter((x) => x !== v); console.error(e);
        return send(res, 503, { error: '저장 중 오류가 발생했습니다. 잠시 후 다시 제출해 주세요.' });
      }
      later(driveSaveVote(v));                               // 응답 후 드라이브 저장 (실패해도 제출 유지)
      if (relayOn() && member.email) later(sendResolutionMail(v, 'auto'));   // 등록 메일로 서면결의서 자동 발송
      return send(res, 200, { ok: true, vote: publicVote(v) });
    }
    if (p === '/api/mail' && req.method === 'POST') {
      const v = activeVote(meeting.id, member.id);
      if (!v) return send(res, 400, { error: '제출한 결의서가 없습니다.' });
      if (db.mail_log.filter((m) => m.voteId === v.id && m.by === 'member').length >= MEMBER_MAIL_LIMIT) return send(res, 429, { error: `메일은 ${MEMBER_MAIL_LIMIT}번까지 받을 수 있습니다.` });
      const to = await sendResolutionMail(v, 'member');
      return send(res, 200, { ok: true, to });
    }
    return send(res, 404, { error: 'not found' });
  }

  // ----- 관리자 -----
  // 권한: 전체 관리자(아이디 admin, 비밀번호 = ADMIN_PASSWORD) → 모든 회의·담당자 관리·전체 백업
  //       담당자(전체 관리자가 만든 계정) → 본인이 만들었거나 배정받은 회의만
  if (p === '/api/admin/login' && req.method === 'POST') {
    const t = throttle(req, 'admin');
    const b = await readBody(req);
    const loginId = str(b.loginId, 40).toLowerCase();
    let sess = null;
    if (loginId === 'admin') { if (safeEq(b.password || '', ADMIN_PASSWORD)) sess = { kind: 'admin', role: 'super', managerId: null }; }
    else {
      const m = db.managers.find((x) => x.loginId === loginId && x.active);
      if (m && checkPw(b.password || '', m)) sess = { kind: 'admin', role: 'manager', managerId: m.id };
    }
    if (!sess) { t.fail(); audit(loginId || '?', null, '관리자 로그인 실패', '', ip); await store.save(); return send(res, 401, { error: '아이디 또는 비밀번호를 확인하세요.' }); }
    t.ok(); audit(actorOf(sess), null, '관리자 로그인', '', ip); await store.save();
    newSession(res, req, sess);
    return send(res, 200, { ok: true });
  }
  const admin = getSession(req, 'admin');
  const me = admin && admin.role === 'manager' ? db.managers.find((x) => x.id === admin.managerId && x.active) : null;
  if (!admin || (admin.role === 'manager' && !me)) return send(res, 401, { error: '관리자 로그인이 필요합니다.' });
  const isSuper = admin.role === 'super';
  const actor = actorOf(admin);
  const canSee = (m) => !!m && (isSuper || m.ownerId === admin.managerId);
  if (p === '/api/admin/logout' && req.method === 'POST') { sessions.delete(admin.token); res.setHeader('Set-Cookie', 'asid=; Path=/; Max-Age=0'); return send(res, 200, { ok: true }); }
  if (p === '/api/admin/me' && req.method === 'GET') return send(res, 200, { role: admin.role, name: isSuper ? '전체 관리자' : me.name, loginId: isSuper ? 'admin' : me.loginId, email: isSuper ? '' : me.email });
  if (p === '/api/admin/password' && req.method === 'POST') {          // 담당자 본인 비밀번호 변경
    if (isSuper) return send(res, 400, { error: '전체 관리자 비밀번호는 서버 환경변수(ADMIN_PASSWORD)에서 바꿉니다.' });
    const b = await readBody(req);
    if (!checkPw(b.current || '', me)) return send(res, 400, { error: '현재 비밀번호가 맞지 않습니다.' });
    if (String(b.next || '').length < 10) return send(res, 400, { error: '새 비밀번호는 10자 이상이어야 합니다.' });
    Object.assign(me, hashPw(b.next));
    dropSessions(me.id, admin.token);
    audit(actor, null, '비밀번호 변경', '', ip); await store.save();
    return send(res, 200, { ok: true });
  }

  // ----- 담당자 계정 관리 (전체 관리자만) -----
  if (p.startsWith('/api/admin/managers')) {
    if (!isSuper) return send(res, 403, { error: '전체 관리자만 할 수 있습니다.' });
    const view = (m) => ({ id: m.id, loginId: m.loginId, name: m.name, email: m.email, active: m.active, createdAt: m.createdAt, meetings: db.meetings.filter((x) => x.ownerId === m.id).length });
    if (p === '/api/admin/managers' && req.method === 'GET') return send(res, 200, { managers: db.managers.map(view) });
    if (p === '/api/admin/managers' && req.method === 'POST') {
      const b = await readBody(req);
      const loginId = str(b.loginId, 30).toLowerCase(), name = str(b.name, 40), email = str(b.email, 120).toLowerCase();
      if (!/^[a-z0-9._-]{3,30}$/.test(loginId) || loginId === 'admin') return send(res, 400, { error: '아이디는 영문 소문자·숫자·._- 3~30자이며 admin 은 쓸 수 없습니다.' });
      if (db.managers.some((x) => x.loginId === loginId)) return send(res, 400, { error: '이미 있는 아이디입니다.' });
      if (!name) return send(res, 400, { error: '이름을 입력하세요.' });
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send(res, 400, { error: '이메일 형식이 올바르지 않습니다.' });
      const password = newPassword();
      const m = { id: nextId('managers'), loginId, name, email, active: true, createdAt: now(), ...hashPw(password) };
      db.managers.push(m);
      audit(actor, null, '담당자 추가', `${name}(${loginId})`, ip); await store.save();
      return send(res, 200, { manager: view(m), password });
    }
    const mm = p.match(/^\/api\/admin\/managers\/(\d+)(\/reset)?$/);
    const m = mm && db.managers.find((x) => x.id === Number(mm[1]));
    if (!m) return send(res, 404, { error: '담당자가 없습니다.' });
    if (mm[2] && req.method === 'POST') {
      const password = newPassword();
      Object.assign(m, hashPw(password)); dropSessions(m.id);
      audit(actor, null, '담당자 비밀번호 재설정', `${m.name}(${m.loginId})`, ip); await store.save();
      return send(res, 200, { password });
    }
    if (!mm[2] && req.method === 'PUT') {
      const b = await readBody(req);
      if ('name' in b) m.name = str(b.name, 40) || m.name;
      if ('email' in b) m.email = str(b.email, 120).toLowerCase();
      if ('active' in b) { m.active = !!b.active; if (!m.active) dropSessions(m.id); }
      audit(actor, null, '담당자 변경', `${m.name}(${m.loginId}) ${m.active ? '사용' : '사용중지'}`, ip); await store.save();
      return send(res, 200, { manager: view(m) });
    }
    if (!mm[2] && req.method === 'DELETE') {
      if (db.meetings.some((x) => x.ownerId === m.id)) return send(res, 400, { error: '담당 회의가 있습니다. 회의 설정에서 다른 담당자에게 넘긴 뒤 삭제하세요.' });
      db.managers = db.managers.filter((x) => x !== m); dropSessions(m.id);
      audit(actor, null, '담당자 삭제', `${m.name}(${m.loginId})`, ip); await store.save();
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'not found' });
  }

  if (p === '/api/admin/meetings' && req.method === 'GET') {
    return send(res, 200, { meetings: db.meetings.filter(canSee).map((m) => ({ id: m.id, title: m.title, status: m.status, open: isOpen(m), closesAt: m.closesAt, ownerName: ownerName(m) })) });
  }
  if (p === '/api/admin/import' && req.method === 'POST') {          // 회의 파일(scripts/make-bundle.js 결과) 업로드 → 올린 사람이 담당
    const b = await readBody(req, 30e6);
    const { meeting, code } = await importMeeting(b, '', { id: admin.managerId, actor });
    return send(res, 200, { id: meeting.id, code });
  }
  if (p === '/api/admin/meetings' && req.method === 'POST') {        // 새 서면결의: 빈 회의 또는 내 회의 복제(양식·명단 복사, 안건은 새로)
    const b = await readBody(req);
    const src = b.copyFrom ? byId('meetings', b.copyFrom) : null;
    if (b.copyFrom && !canSee(src)) return send(res, 400, { error: '복제할 회의를 고르세요.' });
    // 복제 시 위원회 이름을 새로 주면 그 위원회로(없으면 생성), 안 주면 원본 위원회 그대로
    let committee = src && !str(b.committeeName, 60) ? byId('committees', src.committeeId) : null;
    if (!committee) {
      const cname = str(b.committeeName, 60);
      if (!cname) return send(res, 400, { error: '위원회 이름을 입력하세요.' });
      committee = db.committees.find((c) => c.name === cname);
      if (!committee) { committee = { id: nextId('committees'), name: cname, orgLabel: cname }; db.committees.push(committee); }
    }
    const code = newCode();
    const m = {
      id: nextId('meetings'), committeeId: committee.id, title: str(b.title, 120) || (src ? `${src.title} (복제)` : `${committee.name} 서면결의`),
      status: 'draft', opensAt: null, closesAt: null, receiptPrefix: src ? src.receiptPrefix : 'RES', entryCodeHash: sha256(code),
      form: src ? { ...src.form } : { title: `${committee.name} 안건 서면결의서`, committeeLabel: committee.orgLabel, dateLabel: '', signDate: '', intro: '위 안건에 대하여 본인은 다음과 같이 의견을 제출합니다.(해당란에 ○표 해주세요.)', agendaNote: '(※ 세부사항 심의자료 참조)' },
      ownerId: admin.managerId, createdAt: now(),
    };
    if (src) renameInForm(m.form, byId('committees', src.committeeId).name, committee.name);
    db.meetings.push(m);
    if (src && b.copyAgenda) {                        // 안건·심의자료까지 복제 (자료 파일은 새 이름으로 복사)
      for (const a of agendaOf(src.id)) {
        const item = { id: nextId('agenda_items'), meetingId: m.id, seq: a.seq, title: a.title, formTitle: a.formTitle, material: null };
        const buf = a.material && await store.getFile(a.material);
        if (buf) { item.material = `${item.id}-${crypto.randomBytes(4).toString('hex')}${path.extname(a.material)}`; await store.putFile(item.material, buf); }
        db.agenda_items.push(item);
      }
    }
    if (!agendaOf(m.id).length) db.agenda_items.push({ id: nextId('agenda_items'), meetingId: m.id, seq: 1, title: '새 안건', formTitle: '', material: null });
    if (src) setRoster(m, rosterOf(src.id).map((r) => r.member));
    audit(actor, m.id, src ? '회의 복제' : '회의 생성', src ? `원본 #${src.id}${b.copyAgenda ? ' (안건·자료 포함)' : ''}` : '', ip); await store.save();
    return send(res, 200, { id: m.id, code });
  }
  const mt = p.match(/^\/api\/admin\/meeting\/(\d+)(\/[a-z./-]+)?$/);
  if (mt) {
    const meeting = byId('meetings', mt[1]);
    if (!canSee(meeting)) return send(res, 404, { error: '회의가 없습니다.' });
    const sub = mt[2] || '';
    if (!sub && req.method === 'GET') return send(res, 200, adminState(meeting));
    if (!sub && req.method === 'PUT') {
      const b = await readBody(req);
      meeting.title = str(b.title, 120) || meeting.title;
      // 위원회 이름: 같은 위원회를 쓰는 다른 회의에 영향이 없도록, 이름을 바꾸면 그 이름의 위원회로 옮긴다(없으면 새로 만듦)
      const cname = str(b.committeeName, 60), oldCommittee = byId('committees', meeting.committeeId).name;
      if (cname && cname !== oldCommittee) {
        let c = db.committees.find((x) => x.name === cname);
        if (!c) { c = { id: nextId('committees'), name: cname, orgLabel: cname }; db.committees.push(c); }
        meeting.committeeId = c.id;
      }
      if (['draft', 'open', 'closed', 'archived'].includes(b.status)) meeting.status = b.status;
      for (const k of ['opensAt', 'closesAt']) if (k in b) { const d = b[k] ? new Date(b[k]) : null; if (d && isNaN(d)) return send(res, 400, { error: '날짜 형식이 올바르지 않습니다.' }); meeting[k] = d ? d.toISOString() : null; }
      if (b.receiptPrefix) meeting.receiptPrefix = str(b.receiptPrefix, 10).replace(/[^A-Za-z0-9]/g, '') || meeting.receiptPrefix;
      if (b.form) for (const k of ['title', 'committeeLabel', 'dateLabel', 'signDate', 'intro', 'agendaNote']) if (k in b.form) meeting.form[k] = str(b.form[k], 300);
      if (cname) renameInForm(meeting.form, oldCommittee, cname);
      if (b.mail) { meeting.mail = meeting.mail || {}; for (const k of ['org', 'sender', 'meetingName', 'purpose', 'contact']) if (k in b.mail) meeting.mail[k] = str(b.mail[k], k === 'contact' ? 300 : 120); }
      if ('driveFolder' in b) meeting.driveFolderId = parseFolderId(b.driveFolder);
      if (isSuper && 'ownerId' in b) {                   // 담당자 배정은 전체 관리자만
        const oid = b.ownerId ? Number(b.ownerId) : null;
        if (oid && !db.managers.some((x) => x.id === oid)) return send(res, 400, { error: '담당자가 없습니다.' });
        meeting.ownerId = oid;
      }
      audit(actor, meeting.id, '회의 설정 변경', `상태 ${meeting.status}, 담당 ${ownerName(meeting) || '없음'}`, ip); await store.save();
      return send(res, 200, adminState(meeting));
    }
    if (sub === '/reset-progress' && req.method === 'POST') {   // 입장·동의·자료열람 상태를 '미입장'으로 (제출한 위원은 제외 → 무효화 후 가능)
      const b = await readBody(req);
      const only = b.memberId ? Number(b.memberId) : null;
      const names = [];
      for (const { mm, member } of rosterOf(meeting.id)) {
        if ((only && member.id !== only) || activeVote(meeting.id, member.id)) continue;
        if (!mm.firstSeenAt && !mm.consentAt && !mm.viewedAt) continue;
        mm.firstSeenAt = null; mm.consentAt = null; mm.viewedAt = null; names.push(member.name);
      }
      if (only && !names.length) return send(res, 400, { error: '초기화할 진행 상태가 없습니다(미입장이거나 이미 제출한 위원).' });
      audit(actor, meeting.id, '진행 상태 초기화', `${names.length}명: ${names.join(', ')}`, ip); await store.save();
      return send(res, 200, { count: names.length });
    }
    if (sub === '/invite-draft' && req.method === 'POST') {
      const b = await readBody(req);
      const d = inviteDraft(meeting, b.code, b.target === 'pending' ? 'pending' : 'all', req);
      audit(actor, meeting.id, '안내 메일 초안 생성', `${b.target === 'pending' ? '미제출자' : '전체'} ${d.to.length}명`, ip); await store.save();
      return send(res, 200, d);
    }
    if (sub === '/invite' && req.method === 'POST') {
      const b = await readBody(req);
      return send(res, 200, await sendInvites(meeting, b.code, b.target === 'pending' ? 'pending' : 'all', req, actor));
    }
    if (sub === '/mail-test' && req.method === 'POST') {
      const b = await readBody(req);
      return send(res, 200, { ok: true, to: await sendTestMail(meeting, b.to, actor) });
    }
    if (sub === '/preview' && req.method === 'POST') {    // 위원 화면 미리보기 세션 (기록 남지 않음)
      newSession(res, req, { kind: 'member', preview: true, meetingId: meeting.id, state: { consent: false, viewed: false, vote: null } });
      return send(res, 200, { ok: true });
    }
    if (sub === '/code' && req.method === 'POST') {
      const code = newCode(); meeting.entryCodeHash = sha256(code);
      audit(actor, meeting.id, '입장 코드 재발급', '', ip); await store.save();
      return send(res, 200, { code });
    }
    if (sub === '/members' && req.method === 'PUT') {
      const b = await readBody(req);
      setRoster(meeting, Array.isArray(b.rows) ? b.rows : []);
      audit(actor, meeting.id, '명단 변경', `${(b.rows || []).length}명`, ip); await store.save();
      return send(res, 200, adminState(meeting));
    }
    if (sub === '/agenda' && req.method === 'PUT') {
      const b = await readBody(req);
      const rows = (Array.isArray(b.items) ? b.items : []).filter((a) => str(a.title));
      if (!rows.length) return send(res, 400, { error: '안건을 1개 이상 두어야 합니다.' });
      const keepIds = rows.map((a) => Number(a.id)).filter(Boolean);
      const removed = agendaOf(meeting.id).filter((a) => !keepIds.includes(a.id));
      if ((removed.length || rows.length !== keepIds.length) && db.votes.some((v) => v.meetingId === meeting.id && !v.voidedAt)) return send(res, 400, { error: '제출된 결의서가 있어 안건을 추가·삭제할 수 없습니다.' });
      const next = rows.map((a, i) => {
        const old = a.id && byId('agenda_items', a.id);
        const item = old && old.meetingId === meeting.id ? old : { id: nextId('agenda_items'), meetingId: meeting.id, material: null };
        return Object.assign(item, { seq: i + 1, title: str(a.title, 200), formTitle: str(a.formTitle, 200) });
      });
      db.agenda_items = db.agenda_items.filter((a) => a.meetingId !== meeting.id).concat(next);
      audit(actor, meeting.id, '안건 변경', `${next.length}건`, ip); await store.save();
      return send(res, 200, adminState(meeting));
    }
    if (sub === '/export.csv' && req.method === 'GET') {
      res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="result.csv"; filename*=UTF-8''${encodeURIComponent(`${meeting.title}_결과.csv`)}` });
      return res.end(csv(meeting));
    }
    if (sub.startsWith('/drive/') && req.method === 'POST') {
      if (!relayOn()) return send(res, 400, { error: '릴레이(Apps Script)가 설정되지 않았습니다.' });
      if (!meeting.driveFolderId) return send(res, 400, { error: '회의 설정에서 드라이브 저장 폴더를 먼저 저장하세요.' });
      const base = { folderId: meeting.driveFolderId, subfolder: driveSub(meeting) };
      if (sub === '/drive/check') {
        try { const r = await relay({ action: 'check', ...base }); return send(res, 200, { ok: true, folderName: r.folderName, url: r.url }); }
        catch (e) { return send(res, 400, { error: `폴더에 저장할 수 없습니다. ${driveHint(e.message)}\n(원문: ${e.message})` }); }
      }
      if (sub === '/drive/retry') {                     // 아직 저장 안 된(또는 실패한) 제출을 다시 저장
        const todo = db.votes.filter((v) => v.meetingId === meeting.id && !v.voidedAt && !(v.drive && v.drive.fileId));
        for (const v of todo) await driveSaveVote(v);
        const failed = todo.filter((v) => !(v.drive && v.drive.fileId));
        audit(actor, meeting.id, '드라이브 재저장', `${todo.length - failed.length}/${todo.length}건`, ip); await store.save();
        return send(res, 200, { saved: todo.length - failed.length, failed: failed.length, error: failed[0] ? failed[0].driveError : '' });
      }
      if (sub === '/drive/bundle') {                    // 마감 묶음: 전체 결의서 PDF(미제출은 빈 양식) + 결과 CSV
        const stamp = Form.kst(now()).slice(0, 16).replace(/[-: ]/g, '').replace(/^(\d{8})/, '$1_');
        const pages = rosterOf(meeting.id).map(({ member }) => Form.page(formData(meeting, member, activeVote(meeting.id, member.id))));
        const pdfName = `${safeFile(meeting.form.title)}_전체_${stamp}.pdf`, csvName = `${safeFile(meeting.title)}_결과_${stamp}.csv`;
        try {
          const a = await relay({ action: 'save', ...base, filename: pdfName, html: Form.documentHtml(pages, pdfName) });
          const c = await relay({ action: 'save', ...base, filename: csvName, text: csv(meeting), mimeType: 'text/csv' });
          meeting.driveBundle = { at: now(), pdf: a.url, csv: c.url };
          audit(actor, meeting.id, '드라이브 묶음 저장', `${pdfName}, ${csvName}`, ip); await store.save();
          return send(res, 200, { ok: true, ...meeting.driveBundle });
        } catch (e) { return send(res, 400, { error: `묶음 저장 실패: ${e.message}` }); }
      }
    }
    if (sub === '/audit' && req.method === 'GET') {
      return send(res, 200, { log: db.audit_log.filter((l) => l.meetingId === meeting.id || (isSuper && !l.meetingId)).slice(-1000).reverse() });
    }
  }
  const am = p.match(/^\/api\/admin\/agenda\/(\d+)\/material$/);
  if (am) {
    const a = byId('agenda_items', am[1]);
    if (!a || !canSee(byId('meetings', a.meetingId))) return send(res, 404, { error: '안건이 없습니다.' });
    if (req.method === 'GET') {                       // 관리자 미리보기
      const buf = a.material && await store.getFile(a.material);
      if (!buf) return send(res, 404, { error: '자료가 없습니다.' });
      res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': typeOf(a.material), 'Content-Security-Policy': "sandbox; default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:" });
      return res.end(buf);
    }
    if (req.method === 'POST') {
      const b = await readBody(req, 30e6);
      const ext = path.extname(str(b.filename, 200)).toLowerCase();
      if (!MATERIAL_TYPES.includes(ext)) return send(res, 400, { error: 'PDF, HTML, PNG, JPG만 올릴 수 있습니다.' });
      a.material = `${a.id}-${crypto.randomBytes(4).toString('hex')}${ext}`;
      await store.putFile(a.material, Buffer.from(String(b.data || ''), 'base64'));
      audit(actor, a.meetingId, '심의자료 등록', `${a.title} (${str(b.filename, 100)})`, ip); await store.save();
      return send(res, 200, { ok: true });
    }
  }
  const vm = p.match(/^\/api\/admin\/vote\/(\d+)\/(void|mail)$/);
  if (vm && req.method === 'POST') {
    const v = byId('votes', vm[1]);
    if (!v || !canSee(byId('meetings', v.meetingId))) return send(res, 404, { error: '제출 기록이 없습니다.' });
    if (vm[2] === 'void') {
      const b = await readBody(req);
      const reason = str(b.reason, 300);
      if (!reason) return send(res, 400, { error: '무효화 사유를 입력하세요.' });
      if (v.voidedAt) return send(res, 400, { error: '이미 무효화된 제출입니다.' });
      v.voidedAt = now(); v.voidReason = reason;
      audit(actor, v.meetingId, '제출 무효화', `${byId('members', v.memberId).name} ${v.receiptNo}: ${reason}`, ip); await store.save();
      later(driveMarkVoid(v));
      return send(res, 200, { ok: true });
    }
    const to = await sendResolutionMail(v, 'admin');
    return send(res, 200, { ok: true, to });
  }
  if (p === '/api/admin/backup' && req.method === 'GET') {
    if (!isSuper) return send(res, 403, { error: '전체 백업은 전체 관리자만 내려받을 수 있습니다.' });
    audit(actor, null, '전체 백업 내려받기', '', ip); await store.save();
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="resolution-backup-${now().slice(0, 10)}.json"` });
    // 담당자 비밀번호 해시는 백업에서 제외
    return res.end(JSON.stringify({ ...db, managers: db.managers.map(({ hash, salt, ...m }) => m) }));
  }
  return send(res, 404, { error: 'not found' });
}

async function main() {
  store = STORE === 'pg'
    ? await require('./store/pg.js').open({ databaseUrl: env.DATABASE_URL })
    : await require('./store/json.js').open({ dataDir: DATA_DIR });
  db = store.db;
  await seedIfEmpty();
  http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!Number.isInteger(e.code)) console.error(e);
      if (!res.headersSent) send(res, Number.isInteger(e.code) ? e.code : 500, { retryAfter: e.retryAfter, error: Number.isInteger(e.code) ? e.message : '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' });
    });
  }).listen(PORT, HOST, () => console.log(`서면결의 서버 실행: http://localhost:${PORT}  (관리자 /admin, 저장소 ${STORE})`));
}
main().catch((e) => { console.error(e); process.exit(1); });
