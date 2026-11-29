/**
 * 서면결의 릴레이 (Google Apps Script 웹 앱) — 메일 발송 + 공유 드라이브 저장
 * 서버가 보낸 결의서 HTML을 PDF로 바꿔 ① 메일로 보내고 ② 지정한 드라이브 폴더에 저장한다.
 * 이 스크립트를 배포한 계정(릴레이 계정)의 권한으로 동작한다.
 *
 * 설정 (릴레이 계정으로 1회)
 * 1. script.google.com → 새 프로젝트 → 이 파일 내용 붙여넣기 → 저장
 * 2. 프로젝트 설정(톱니) → 스크립트 속성 → RELAY_KEY 추가 (긴 임의 문자열 32자 이상)
 * 3. 편집기에서 authorize 실행 → 메일·드라이브 권한 승인
 * 4. 배포 → 새 배포 → 유형 "웹 앱", 실행 사용자 "나", 액세스 "모든 사용자" → URL(/exec) 복사
 *    (코드를 고친 뒤에는 배포 → 배포 관리 → 연필 → 버전 "새 버전" → 배포. URL은 그대로 유지)
 * 5. 서버 환경변수: MAIL_RELAY_URL=복사한 URL, MAIL_RELAY_KEY=2번 값
 * 6. 편집기에서 testPdf 실행 → 내 메일함에 서명 이미지가 들어간 PDF가 오는지 확인
 *
 * 드라이브 저장: 부서 공유 드라이브의 저장 폴더를 릴레이 계정에 "편집자"로 공유(또는 콘텐츠 관리자로 추가)하면
 * 관리자 화면 회의 설정에 폴더 링크를 넣어 쓸 수 있다. 회의별 하위 폴더를 자동으로 만든다.
 */
function doPost(e) {
  try {
    const key = PropertiesService.getScriptProperties().getProperty('RELAY_KEY');
    const b = JSON.parse(e.postData.contents);
    if (!key || b.key !== key) return out_({ ok: false, error: 'unauthorized' });
    const act = b.action || 'mail';
    if (act === 'mail') return out_(mail_(b));
    if (act === 'save') return out_(save_(b));
    if (act === 'rename') return out_(rename_(b));
    if (act === 'check') return out_(check_(b));
    return out_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  }
}

function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function pdf_(html, name) { return Utilities.newBlob(html, 'text/html', 'resolution.html').getAs('application/pdf').setName(name || 'resolution.pdf'); }

// 메일: noReply 는 Workspace 계정에서 일반 no-reply 주소로 발송, replyTo 는 회의 담당자 메일
function mail_(b) {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.to || '')) return { ok: false, error: 'bad recipient' };
  const opt = { to: b.to, subject: String(b.subject || '').slice(0, 200), htmlBody: b.body || '', name: b.senderName || '', attachments: [pdf_(b.html, b.filename)] };
  if (b.replyTo && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.replyTo)) opt.replyTo = b.replyTo;
  if (b.noReply) opt.noReply = true;
  MailApp.sendEmail(opt);
  return { ok: true };
}

// 저장 폴더(+회의별 하위 폴더)
function folder_(b) {
  const root = DriveApp.getFolderById(b.folderId);
  if (!b.subfolder) return root;
  const it = root.getFoldersByName(b.subfolder);
  return it.hasNext() ? it.next() : root.createFolder(b.subfolder);
}

// html 이 있으면 PDF로, 없으면 text 를 그대로(CSV 등) 저장
function save_(b) {
  const blob = b.html ? pdf_(b.html, b.filename) : Utilities.newBlob(b.text || '', b.mimeType || 'text/plain', b.filename);
  const file = folder_(b).createFile(blob);
  return { ok: true, fileId: file.getId(), url: file.getUrl() };
}

function rename_(b) {
  DriveApp.getFileById(b.fileId).setName(String(b.name || '').slice(0, 200));
  return { ok: true };
}

// 연결 확인: 회의별 하위 폴더를 만들어(이미 있으면 그대로) 쓰기 권한을 확인
function check_(b) {
  const f = folder_(b);
  return { ok: true, folderName: f.getName(), url: f.getUrl() };
}

// 편집기에서 한 번 실행: 메일·드라이브 권한 승인 창을 띄움
function authorize() {
  DriveApp.getRootFolder();
  MailApp.getRemainingDailyQuota();
  Logger.log('권한 승인 완료. 오늘 남은 메일 발송 한도: ' + MailApp.getRemainingDailyQuota());
}

// 편집기에서 직접 실행: data URI 서명 이미지가 PDF에 들어가는지 확인
function testPdf() {
  const dot = 'iVBORw0KGgoAAAANSUhEUgAAADwAAAAUCAAAAAD0aAH1AAAAEklEQVR4nGNgGAWjYBSMgqELAATEAAE0eCSYAAAAAElFTkSuQmCC';
  const html = '<html><body><h1>PDF 테스트</h1><p>아래 검은 사각형이 보이면 서명 이미지도 들어갑니다.</p><img src="data:image/png;base64,' + dot + '" style="height:34pt"/></body></html>';
  MailApp.sendEmail({ to: Session.getActiveUser().getEmail(), subject: '서면결의 메일 릴레이 테스트', htmlBody: '첨부 PDF를 확인하세요.', attachments: [pdf_(html, 'test.pdf')] });
}
