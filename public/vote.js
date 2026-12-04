// 위원 화면: 입장 → 본인 확인·동의 → 심의자료 → 의견·서명 → 제출 → 서면결의서 팝업
'use strict';
const $ = (id) => document.getElementById(id);
const F = window.ResolutionForm;
let me = null;
const pad = SignaturePad($('pad'));
document.head.insertAdjacentHTML('beforeend', `<style>${F.CSS}</style>`);

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `오류 (${r.status})`), { status: r.status });
  return j;
}

const STEPS = ['s-confirm', 's-material', 's-ballot', 's-done'];
function show(id) {
  for (const s of ['s-enter', ...STEPS, 's-closed']) $(s).hidden = s !== id;
  const i = STEPS.indexOf(id);
  $('steps').hidden = i < 0;
  [...$('steps').children].forEach((el, k) => el.classList.toggle('on', k <= i));
  window.scrollTo(0, 0);
}

// 결의서 미리보기: 595pt 폭 양식을 화면 폭에 맞춰 축소
function preview(wrap) {
  const inner = wrap.firstElementChild;
  inner.innerHTML = F.page(me);
  const fit = () => { const s = Math.min(1, wrap.clientWidth / inner.offsetWidth); inner.style.transform = `scale(${s})`; wrap.style.height = `${inner.offsetHeight * s}px`; };
  requestAnimationFrame(fit);
  window.addEventListener('resize', fit);
}

function printDoc() {
  const w = window.open('', '_blank');
  if (!w) return alert('팝업이 차단되었습니다. 팝업을 허용한 뒤 다시 눌러 주세요.');
  w.document.write(F.documentHtml([F.page(me)], `${me.form.title} - ${me.member.name}`));
  w.document.close();
  w.onload = () => { w.focus(); w.print(); };
}

async function mail(msgEl, btns) {
  btns.forEach((b) => { b.disabled = true; });
  msgEl.textContent = '메일을 보내는 중입니다…';
  try {
    const r = await api('/api/mail', {});
    me.mailLeft--;
    msgEl.textContent = `${r.to} 로 보냈습니다. 받은편지함(스팸함 포함)을 확인해 주세요.`;
  } catch (e) { msgEl.textContent = e.message; }
  btns.forEach((b) => { b.disabled = !me.mailEnabled || me.mailLeft <= 0; });
}

function mailState() {
  const off = !me.mailEnabled || me.mailLeft <= 0;
  for (const b of [$('mail-btn'), $('popup-mail')]) b.disabled = off;
  const note = me.preview ? '미리보기에서는 메일이 발송되지 않습니다. 실제 위원은 등록된 주소로 받을 수 있습니다.' : !me.mailEnabled ? '메일 발송은 준비 중입니다. 인쇄/PDF 저장을 이용해 주세요.' : me.mailLeft <= 0 ? '메일 발송 횟수(3회)를 모두 사용했습니다.' : `등록된 주소 ${me.emailMasked} 로 서면결의서를 자동 발송했습니다. 메일이 오지 않으면 다시 받기를 눌러 주세요.`;
  $('mail-msg').textContent = note; $('popup-mail-msg').textContent = note;
}

function renderDone() {
  const v = me.vote;
  $('done-info').innerHTML = `<b>접수번호</b><span>${F.esc(v.receiptNo)}</span><b>접수시각</b><span>${F.esc(F.kst(v.submittedAt))}</span><b>확인코드</b><span>${F.esc(v.confirmCode)}</span>`;
  mailState();
  show('s-done');
  preview($('done-preview'));
}

async function load() {
  try { me = await api('/api/me'); } catch (e) { if (e.status === 401) return show('s-enter'); throw e; }
  $('hd-title').textContent = me.form.title;
  if (me.preview) {
    const st = { draft: '준비', open: '진행', closed: '마감', archived: '보관' }[me.realStatus] || me.realStatus;
    $('preview-bar').hidden = false;
    $('preview-status').textContent = `실제 회의 상태: ${st}${me.realOpen ? ' (위원 제출 가능)' : ' (위원은 지금 제출할 수 없음)'}`;
  }
  $('hd-sub').textContent = `${me.member.org} ${me.member.position} ${me.member.name} 위원님`;
  if (me.vote) return renderDone();
  if (!me.meeting.open) return show('s-closed');
  $('who-org').textContent = me.member.org; $('who-pos').textContent = me.member.position; $('who-name').textContent = me.member.name;
  // 심의자료
  $('materials').innerHTML = me.materials.length ? me.materials.map((m) => `
    <p class="agenda-title">${F.esc(m.title)}</p>
    <p><a class="btn sub" href="/api/material/${m.id}" target="_blank" rel="noopener">새 창으로 크게 보기</a></p>
    <iframe class="material" src="/api/material/${m.id}" title="${F.esc(m.title)} 심의자료"></iframe>`).join('') : '<p class="muted">등록된 심의자료가 없습니다.</p>';
  // 의견
  $('ballot-intro').textContent = me.form.intro.replace(/\(해당란에.*?\)/, '').trim();
  $('ballot-items').innerHTML = me.agenda.map((a) => `
    <fieldset style="border:0;padding:0;margin:0 0 16px" data-agenda="${a.id}">
      <legend class="agenda-title">■ ${F.esc(a.title)}</legend>
      <div class="choices">${F.CHOICES.map((c) => `<label><input type="radio" name="a${a.id}" value="${c}" required/>${c}</label>`).join('')}</div>
      <label class="field" hidden><span>수정의견 내용 (필수, 500자 이내)</span><textarea maxlength="500" name="o${a.id}"></textarea></label>
    </fieldset>`).join('');
  show(me.consented ? (me.viewed ? 's-ballot' : 's-material') : 's-confirm');
}

// ---------- 이벤트 ----------
const params = new URLSearchParams(location.search);
if (params.get('code')) $('code').value = params.get('code');

$('s-enter').onsubmit = async (e) => {
  e.preventDefault();
  $('enter-err').textContent = '';
  try { await api('/api/enter', { code: $('code').value, name: $('name').value }); history.replaceState(null, '', '/'); await load(); }
  catch (x) { $('enter-err').textContent = x.message; }
};
$('s-confirm').onsubmit = async (e) => { e.preventDefault(); await api('/api/progress', { step: 'consent' }); show('s-material'); };
$('s-material').onsubmit = async (e) => { e.preventDefault(); await api('/api/progress', { step: 'viewed' }); show('s-ballot'); };
$('back-material').onclick = () => show('s-material');
$('erase').onclick = () => pad.clear();
$('ballot-items').onchange = (e) => {
  const fs = e.target.closest('fieldset');
  if (!fs || e.target.type !== 'radio') return;
  const box = fs.querySelector('label.field');
  box.hidden = e.target.value !== '수정의견';
  box.querySelector('textarea').required = !box.hidden;
};
document.querySelectorAll('[data-logout]').forEach((b) => { b.onclick = async () => { await api('/api/logout', {}).catch(() => {}); location.href = '/'; }; });
document.querySelectorAll('[data-print]').forEach((b) => { b.onclick = printDoc; });
$('mail-btn').onclick = () => mail($('mail-msg'), [$('mail-btn'), $('popup-mail')]);
$('popup-mail').onclick = () => mail($('popup-mail-msg'), [$('mail-btn'), $('popup-mail')]);
$('popup-close').onclick = () => { $('popup').hidden = true; };

$('s-ballot').onsubmit = async (e) => {
  e.preventDefault();
  $('ballot-err').textContent = '';
  const items = me.agenda.map((a) => {
    const fs = document.querySelector(`[data-agenda="${a.id}"]`);
    return { agendaId: a.id, choice: fs.querySelector('input:checked')?.value, opinion: fs.querySelector('textarea').value.trim() };
  });
  let signature;
  try {
    if (items.some((i) => !i.choice)) throw new Error('안건별 의견을 선택하세요.');
    if (items.some((i) => i.choice === '수정의견' && !i.opinion)) throw new Error('수정의견 내용을 입력하세요.');
    if (!pad.hasInk()) throw new Error('자필서명을 해 주세요.');
    signature = pad.toPng();
  } catch (x) { $('ballot-err').textContent = x.message; return; }
  const summary = items.map((i) => `· ${me.agenda.find((a) => a.id === i.agendaId).title}: ${i.choice}${i.opinion ? ` (${i.opinion})` : ''}`).join('\n');
  if (!confirm(`아래 내용으로 제출합니다. 제출 후에는 수정할 수 없습니다.\n\n${summary}`)) return;
  $('submit-btn').disabled = true;
  try {
    const r = await api('/api/vote', { items, signature });
    me.vote = r.vote;
    me.mailLeft = 3;
    renderDone();
    $('popup').hidden = false;
    preview($('popup-preview'));
  } catch (x) {
    $('ballot-err').textContent = x.message;
    if (x.status === 401) setTimeout(() => location.reload(), 1500);
  } finally { $('submit-btn').disabled = false; }
};

$('preview-reset').onclick = async () => { await api('/api/preview/reset', {}); pad.clear(); $('popup').hidden = true; await load(); };

load().catch((e) => { show('s-enter'); $('enter-err').textContent = e.message; });
