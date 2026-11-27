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
const MAIL_RELAY_URL = /^https:\/\//.test(env.MAIL_RELAY_URL || '') ? env.MAIL_RELAY_URL : '';
const MAIL_RELAY_KEY = MAIL_RELAY_URL && (env.MAIL_RELAY_KEY || '').length >= 16 ? env.MAIL_RELAY_KEY : '';
const MAIL_SENDER_NAME = env.MAIL_SENDER_NAME || '위원회 서면결의';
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

function audit(actor, meetingId, action, detail, ip) {
  db.audit_log.push({ at: now(), actor, meetingId: meetingId || null, action, detail: detail || '', ip: ip || '' });
}

// ---------- 회의 가져오기 (로컬 seed/meeting.json 과 관리자 화면 업로드 공용) ----------
// bundle: { committee:{name,orgLabel}, meeting:{title,receiptPrefix,opensAt,closesAt,form}, agenda:[{title,formTitle,material,materialData(base64)}], members:[{org,position,name,email}] }
async function importMeeting(b, code) {
  if (!b || !b.committee || !b.meeting || !Array.isArray(b.agenda) || !b.agenda.length || !Array.isArray(b.members)) throw err('회의 파일 형식이 올바르지 않습니다.');
  let committee = db.committees.find((c) => c.name === str(b.committee.name, 60));
  if (!committee) { committee = { id: nextId('committees'), name: str(b.committee.name, 60), orgLabel: str(b.committee.orgLabel, 100) }; db.committees.push(committee); }
  code = normCode(code) || newCode();
  const meeting = {
    id: nextId('meetings'), committeeId: committee.id, title: str(b.meeting.title, 120), status: 'open',
    opensAt: b.meeting.opensAt || null, closesAt: b.meeting.closesAt || null, receiptPrefix: str(b.meeting.receiptPrefix, 10) || 'RES',
    entryCodeHash: sha256(code), form: b.meeting.form, createdAt: now(),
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
  audit('admin', meeting.id, '회의 가져오기', `안건 ${b.agenda.length}건, 위원 ${b.members.length}명`);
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

function submitVote(meeting, member, body, req) {
  if (!isOpen(meeting)) throw err('제출 기간이 아닙니다.');
  if (activeVote(meeting.id, member.id)) throw err('이미 제출했습니다. 수정이 필요하면 담당자에게 제출 무효화를 요청하세요.');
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
    id: nextId('votes'), meetingId: meeting.id, memberId: member.id,
    receiptNo: `${meeting.receiptPrefix}-${ymd}-${String(n).padStart(4, '0')}`, submittedAt: now(), items, signature: body.signature,
    ip: clientIp(req), userAgent: str(req.headers['user-agent'], 300), voidedAt: null, voidReason: '',
  };
  vote.contentHash = sha256(JSON.stringify([meeting.id, member.id, items, vote.signature, vote.submittedAt]));
  vote.confirmCode = `${vote.contentHash.slice(0, 4)}-${vote.contentHash.slice(4, 8)}`.toUpperCase();
  db.votes.push(vote);
  audit(member.name, meeting.id, '제출', `${vote.receiptNo} ${items.map((i) => i.choice).join(',')}`, vote.ip);
  return vote;
}

// ---------- 메일 (Apps Script MailRelay.gs 경유) ----------
async function sendResolutionMail(vote, by) {
  const meeting = byId('meetings', vote.meetingId), member = byId('members', vote.memberId);
  if (!MAIL_RELAY_URL || !MAIL_RELAY_KEY) throw err('메일 발송이 아직 설정되지 않았습니다. 인쇄/PDF 저장을 이용해 주세요.');
  if (!member.email) throw err('등록된 이메일이 없습니다. 담당자에게 문의하세요.');
  const title = `${meeting.form.title} - ${member.name}`;
  const html = Form.documentHtml([Form.page(formData(meeting, member, vote))], title);
  const bodyHtml = `<p>${Form.esc(member.name)} 위원님, 제출하신 서면결의서를 보내드립니다.</p>`
    + `<p>접수번호 <b>${vote.receiptNo}</b> · 접수 ${Form.kst(vote.submittedAt)} KST · 확인코드 ${vote.confirmCode}</p>`
    + '<p>첨부 PDF를 확인해 주세요. 이 메일은 발신 전용입니다.</p>';
  let result = 'ok';
  try {
    const r = await fetch(MAIL_RELAY_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'follow', signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ key: MAIL_RELAY_KEY, to: member.email, subject: `[서면결의] ${title}`, body: bodyHtml, html, filename: `${title}.pdf`, senderName: MAIL_SENDER_NAME }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.error || `HTTP ${r.status}`);
  } catch (e) { result = `실패: ${e.message}`; }
  db.mail_log.push({ voteId: vote.id, meetingId: meeting.id, memberId: member.id, to: maskEmail(member.email), by, sentAt: now(), result });
  await store.save();
  if (result !== 'ok') throw err('메일 발송에 실패했습니다. 잠시 후 다시 시도하거나 담당자에게 문의하세요.', 502);
  return maskEmail(member.email);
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

function adminState(meeting) {
  return {
    meeting: { ...meeting, entryCodeHash: undefined, open: isOpen(meeting) },
    committee: byId('committees', meeting.committeeId),
    agenda: agendaOf(meeting.id),
    roster: rosterOf(meeting.id).map(({ mm, member }) => {
      const v = activeVote(meeting.id, member.id);
      const status = v ? '제출완료' : mm.viewedAt ? '자료열람' : mm.firstSeenAt ? '입장' : '미입장';
      return { ...member, seq: mm.seq, status, firstSeenAt: mm.firstSeenAt, viewedAt: mm.viewedAt, vote: v ? publicVote(v) : null };
    }),
    voided: db.votes.filter((v) => v.meetingId === meeting.id && v.voidedAt).map((v) => ({ ...publicVote(v), name: byId('members', v.memberId).name })),
    mail: db.mail_log.filter((m) => m.meetingId === meeting.id),
    mailEnabled: !!(MAIL_RELAY_URL && MAIL_RELAY_KEY),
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
        emailMasked: maskEmail(member.email), mailEnabled: !!(MAIL_RELAY_URL && MAIL_RELAY_KEY && member.email),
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
    if (mat && req.method === 'GET') {
      const a = byId('agenda_items', mat[1]);
      const buf = a && a.meetingId === meeting.id && a.material && await store.getFile(a.material);
      if (!buf) return send(res, 404, { error: '자료가 없습니다.' });
      res.writeHead(200, {
        ...SEC_HEADERS, 'Content-Type': typeOf(a.material),
        'Content-Security-Policy': "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data: https:; style-src 'unsafe-inline' https:; font-src https: data:",
      });
      return res.end(buf);
    }
    if (p === '/api/vote' && req.method === 'POST') {
      const b = await readBody(req);
      if (!mm.consentAt) return send(res, 400, { error: '본인 확인과 개인정보 안내 동의를 먼저 해 주세요.' });
      const v = submitVote(meeting, member, b, req);
      try { await store.save(); } catch (e) {               // 저장이 확인되지 않으면 접수 취소 → 다시 제출 가능
        db.votes = db.votes.filter((x) => x !== v); console.error(e);
        return send(res, 503, { error: '저장 중 오류가 발생했습니다. 잠시 후 다시 제출해 주세요.' });
      }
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
  if (p === '/api/admin/login' && req.method === 'POST') {
    const t = throttle(req, 'admin');
    const b = await readBody(req);
    if (!safeEq(b.password || '', ADMIN_PASSWORD)) { t.fail(); audit('admin', null, '관리자 로그인 실패', '', ip); await store.save(); return send(res, 401, { error: '비밀번호를 확인하세요.' }); }
    t.ok(); audit('admin', null, '관리자 로그인', '', ip); await store.save();
    newSession(res, req, { kind: 'admin' });
    return send(res, 200, { ok: true });
  }
  const admin = getSession(req, 'admin');
  if (!admin) return send(res, 401, { error: '관리자 로그인이 필요합니다.' });
  if (p === '/api/admin/logout' && req.method === 'POST') { sessions.delete(admin.token); res.setHeader('Set-Cookie', 'asid=; Path=/; Max-Age=0'); return send(res, 200, { ok: true }); }

  if (p === '/api/admin/meetings' && req.method === 'GET') {
    return send(res, 200, { meetings: db.meetings.map((m) => ({ id: m.id, title: m.title, status: m.status, open: isOpen(m), closesAt: m.closesAt })) });
  }
  if (p === '/api/admin/import' && req.method === 'POST') {          // 회의 파일(scripts/make-bundle.js 결과) 업로드
    const b = await readBody(req, 30e6);
    const { meeting, code } = await importMeeting(b);
    return send(res, 200, { id: meeting.id, code });
  }
  if (p === '/api/admin/meetings' && req.method === 'POST') {        // 기존 회의를 복제해 새 서면결의 (양식·명단 복사, 안건은 새로)
    const b = await readBody(req);
    const src = byId('meetings', b.copyFrom);
    if (!src) return send(res, 400, { error: '복제할 회의를 고르세요.' });
    const code = newCode();
    const m = { ...src, id: nextId('meetings'), title: str(b.title, 120) || `${src.title} (복제)`, status: 'draft', opensAt: null, closesAt: null, entryCodeHash: sha256(code), form: { ...src.form }, createdAt: now() };
    db.meetings.push(m);
    db.agenda_items.push({ id: nextId('agenda_items'), meetingId: m.id, seq: 1, title: '새 안건', formTitle: '', material: null });
    setRoster(m, rosterOf(src.id).map((r) => r.member));
    audit('admin', m.id, '회의 복제', `원본 #${src.id}`, ip); await store.save();
    return send(res, 200, { id: m.id, code });
  }
  const mt = p.match(/^\/api\/admin\/meeting\/(\d+)(\/[a-z.]+)?$/);
  if (mt) {
    const meeting = byId('meetings', mt[1]);
    if (!meeting) return send(res, 404, { error: '회의가 없습니다.' });
    const sub = mt[2] || '';
    if (!sub && req.method === 'GET') return send(res, 200, adminState(meeting));
    if (!sub && req.method === 'PUT') {
      const b = await readBody(req);
      meeting.title = str(b.title, 120) || meeting.title;
      if (['draft', 'open', 'closed', 'archived'].includes(b.status)) meeting.status = b.status;
      for (const k of ['opensAt', 'closesAt']) if (k in b) { const d = b[k] ? new Date(b[k]) : null; if (d && isNaN(d)) return send(res, 400, { error: '날짜 형식이 올바르지 않습니다.' }); meeting[k] = d ? d.toISOString() : null; }
      if (b.receiptPrefix) meeting.receiptPrefix = str(b.receiptPrefix, 10).replace(/[^A-Za-z0-9]/g, '') || meeting.receiptPrefix;
      if (b.form) for (const k of ['title', 'committeeLabel', 'dateLabel', 'signDate', 'intro', 'agendaNote']) if (k in b.form) meeting.form[k] = str(b.form[k], 300);
      audit('admin', meeting.id, '회의 설정 변경', `상태 ${meeting.status}`, ip); await store.save();
      return send(res, 200, adminState(meeting));
    }
    if (sub === '/code' && req.method === 'POST') {
      const code = newCode(); meeting.entryCodeHash = sha256(code);
      audit('admin', meeting.id, '입장 코드 재발급', '', ip); await store.save();
      return send(res, 200, { code });
    }
    if (sub === '/members' && req.method === 'PUT') {
      const b = await readBody(req);
      setRoster(meeting, Array.isArray(b.rows) ? b.rows : []);
      audit('admin', meeting.id, '명단 변경', `${(b.rows || []).length}명`, ip); await store.save();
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
      audit('admin', meeting.id, '안건 변경', `${next.length}건`, ip); await store.save();
      return send(res, 200, adminState(meeting));
    }
    if (sub === '/export.csv' && req.method === 'GET') {
      res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="result.csv"; filename*=UTF-8''${encodeURIComponent(`${meeting.title}_결과.csv`)}` });
      return res.end(csv(meeting));
    }
    if (sub === '/audit' && req.method === 'GET') return send(res, 200, { log: db.audit_log.filter((l) => l.meetingId === meeting.id || !l.meetingId).slice(-1000).reverse() });
  }
  const am = p.match(/^\/api\/admin\/agenda\/(\d+)\/material$/);
  if (am) {
    const a = byId('agenda_items', am[1]);
    if (!a) return send(res, 404, { error: '안건이 없습니다.' });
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
      audit('admin', a.meetingId, '심의자료 등록', `${a.title} (${str(b.filename, 100)})`, ip); await store.save();
      return send(res, 200, { ok: true });
    }
  }
  const vm = p.match(/^\/api\/admin\/vote\/(\d+)\/(void|mail)$/);
  if (vm && req.method === 'POST') {
    const v = byId('votes', vm[1]);
    if (!v) return send(res, 404, { error: '제출 기록이 없습니다.' });
    if (vm[2] === 'void') {
      const b = await readBody(req);
      const reason = str(b.reason, 300);
      if (!reason) return send(res, 400, { error: '무효화 사유를 입력하세요.' });
      if (v.voidedAt) return send(res, 400, { error: '이미 무효화된 제출입니다.' });
      v.voidedAt = now(); v.voidReason = reason;
      audit('admin', v.meetingId, '제출 무효화', `${byId('members', v.memberId).name} ${v.receiptNo}: ${reason}`, ip); await store.save();
      return send(res, 200, { ok: true });
    }
    const to = await sendResolutionMail(v, 'admin');
    return send(res, 200, { ok: true, to });
  }
  if (p === '/api/admin/backup' && req.method === 'GET') {
    audit('admin', null, '전체 백업 내려받기', '', ip); await store.save();
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="resolution-backup-${now().slice(0, 10)}.json"` });
    return res.end(JSON.stringify(db));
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
      if (!res.headersSent) send(res, Number.isInteger(e.code) ? e.code : 500, { error: Number.isInteger(e.code) ? e.message : '서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.' });
    });
  }).listen(PORT, HOST, () => console.log(`서면결의 서버 실행: http://localhost:${PORT}  (관리자 /admin, 저장소 ${STORE})`));
}
main().catch((e) => { console.error(e); process.exit(1); });
