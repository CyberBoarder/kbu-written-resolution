# 위원회 온라인 서면결의 시스템

위원이 웹에서 **입장(입장 코드 + 성명) → 본인 확인·개인정보 동의 → 심의자료 열람 → 원안찬성/반대/수정의견 선택 → 자필서명 → 제출**하면,
제출 직후 **본인 서명이 들어간 서면결의서**를 팝업으로 보여주고 인쇄/PDF 저장 또는 등록된 메일로 받을 수 있게 합니다.
관리자는 진행 현황, 집계, 결의서 일괄 출력, 제출 무효화, 명단·안건·자료·양식 문구, 백업, 감사 로그를 관리합니다.

- 공모전 심사 시스템(`contest-judging`)을 바탕으로 만들었습니다. 설계는 [`설계서.md`](설계서.md).
- 서면결의서 양식은 위원회 원본 문서(구글 문서 "안건 서면결의서" 탭)와 같은 배치·글자 크기·열 너비로 출력됩니다(`public/form.js`).
- 이 저장소에는 **실제 위원 명단·심의자료·서명·비밀번호가 없습니다.** 실데이터는 `seed/`(git 제외)나 관리자 화면으로 넣습니다.

## 1. 구성

```
server.js              서버 (Node.js 18+). 위원 API, 관리자 API, 정적 파일
store/json.js          저장소 STORE=json: data/db.json 파일 (로컬, Docker 볼륨)
store/pg.js            저장소 STORE=pg: PostgreSQL (디스크가 없는 무료 클라우드)
public/index.html      위원 화면 (/)            + vote.js, signature.js
public/admin.html      관리자 화면 (/admin)     + admin.js
public/form.js         서면결의서 양식 렌더 (위원 팝업 · 관리자 일괄 출력 · 메일 PDF 공용)
apps-script/MailRelay.gs  메일 발송 릴레이 (담당자 구글 계정으로 배포)
scripts/make-bundle.js    seed/ → 회의 파일 1개 (관리자 화면에서 업로드)
seed/example.meeting.json 회의 파일 형식 예시 (가짜 데이터)
test.js                자체 점검 (npm test)
render.yaml, Dockerfile, docker-compose.yml
```

## 2. 무료 클라우드 배포 (Render + Neon)

개인 PC 없이 운영하는 방법입니다. 둘 다 카드 없이 무료입니다.

| 역할 | 서비스 | 무료 조건 |
| --- | --- | --- |
| 웹 서버 | [Render](https://render.com) Free Web Service | 15분 동안 접속이 없으면 잠들고, 다음 접속 때 깨어나는 데 약 1분. 디스크는 재시작 때 지워짐 → 데이터는 DB에 |
| 데이터 | [Neon](https://neon.com) Free Postgres | 1GB, 5분 미사용 시 일시정지(다음 요청 때 1초 내 재개) |

### 2-1. Neon (DB)
1. neon.com 가입(GitHub 로그인 가능) → New Project → Region은 Render 서버와 같은 지역으로(현재 설정: **AWS US East 2 (Ohio)** ↔ Render `ohio`).
2. Connection string 복사 (`postgresql://...neon.tech/neondb?sslmode=require`). 이 값이 `DATABASE_URL`입니다. 외부에 공유하지 않습니다.

### 2-2. Render (웹)
1. render.com 가입(GitHub 로그인) → New → **Blueprint** → 이 저장소 선택 → `render.yaml`이 읽힘.
   (또는 New → Web Service → 이 저장소, Build `npm ci --omit=dev`, Start `node server.js`, Instance Type **Free**)
2. 환경변수 입력:
   - `ADMIN_PASSWORD`: 관리자 비밀번호(긴 값)
   - `DATABASE_URL`: 2-1의 연결 문자열
   - `STORE=pg`, `TRUST_PROXY=1` (블루프린트면 자동)
   - 메일은 나중에: `MAIL_RELAY_URL`, `MAIL_RELAY_KEY` (4절)
3. 배포가 끝나면 `https://kbu-written-resolution.onrender.com` 주소가 생깁니다(이름이 이미 쓰이면 Render가 뒤에 문자를 붙임). HTTPS는 자동. `/api/health`가 `{"ok":true}`면 정상.
4. (선택) 학교 주소를 쓰려면 Render → Settings → Custom Domains에 `vote.kbu.ac.kr` 같은 이름을 추가하고, 전산팀이 학교 DNS에 `CNAME → <서비스>.onrender.com`을 등록하면 인증서까지 자동 발급됩니다.

### 2-3. 회의 등록 (명단·심의자료)
1. 담당자 PC에서 `seed/meeting.json`과 `seed/materials/`를 준비(형식은 `seed/example.meeting.json`) → `npm run bundle` → `seed/meeting.bundle.json` 생성.
2. `https://<주소>/admin` → 로그인(아이디 `admin` 또는 담당자 아이디) → **회의 파일 가져오기** → 위 파일 선택. 가져온 사람이 그 회의의 담당이 됩니다.
3. 화면에 **위원 입장 코드**가 한 번 표시됩니다. 위원 안내문에 적습니다. 분실 시 "회의 설정 → 입장 코드 재발급".
4. "결의서 출력" 탭에서 양식을 미리 확인, "위원 명단"에서 소속·직위·메일 확인·수정.

### 2-4. 진행 당일
- 위원 안내: `https://<주소>/?code=<입장코드>` 링크(코드가 미리 채워짐) + "성명을 입력하세요".
- **잠들기 방지**: 진행 시간 동안 [cron-job.org](https://cron-job.org)·UptimeRobot 등 무료 모니터에 `https://<주소>/api/health`를 5~10분 간격으로 등록하면 위원이 1분 기다리는 일이 없습니다. 끝나면 해제합니다.
- 관리자 "진행 현황"이 10초마다 갱신됩니다. 정정 요청이 오면 해당 위원 "무효화"(사유 기록, 원본 보관) → 위원이 다시 제출.

### 2-5. 마감 후 보관
1. 관리자 → 회의 설정 → 상태 **마감** → 저장.
2. 결의서 출력 → **전체 출력** → 인쇄 창에서 "PDF로 저장" → 결재·보관용 원본.
3. 백업·로그 → **결과 CSV**, **전체 백업 JSON**(서명 포함) 내려받기 → 학교 드라이브의 해당 업무 폴더에 보관(공유 범위 제한).
4. 상태 **보관**으로 바꾸면 위원 입장이 막힙니다. Neon DB는 다음 운영까지 그대로 두거나, 백업 후 삭제합니다.

## 3. 로컬 / 학교 서버 실행

```bash
cp .env.example .env      # ADMIN_PASSWORD 등 입력
npm ci
node --env-file=.env server.js
```

- 처음 실행 때 `seed/meeting.json`이 있으면 회의를 자동 등록하고 입장 코드를 로그에 한 번 출력합니다(`SEED_ENTRY_CODE`로 지정 가능).
- 학교 서버: `docker compose up -d --build` (STORE=json, 데이터는 Docker 볼륨). Nginx 등 HTTPS 프록시 뒤에 두고 `TRUST_PROXY=1`.
- 같은 코드로 **동시에 여러 회의**를 운영할 수 있습니다(입장 코드가 회의를 구분). 오늘 회의와 이후 운영을 한 서버에서 이어 쓰거나, 환경변수만 다르게 해 따로 띄우면 됩니다.

## 4. 메일 발송 연결 (담당자 계정, 나중에)

1. **발신자 = Apps Script를 배포한 계정**입니다. 담당자(발신 계정) 본인이 로그인해 `apps-script/MailRelay.gs`를 배포합니다(파일 상단 안내 1~5). 위원이 메일에 회신하면 담당자에게 갑니다.
2. 편집기에서 `testPdf` 실행 → 서명 이미지가 든 PDF가 오는지 확인.
3. Render 환경변수 `MAIL_RELAY_URL`, `MAIL_RELAY_KEY` 입력 → 재배포.
- 위원은 **명단에 등록된 주소로만** 받을 수 있고(화면엔 `ab***@…`로 가려 표시), 1인 3회까지. 관리자는 현황 화면에서 재발송.
- 연결 전에는 "메일 발송 준비 중" 안내와 함께 인쇄/PDF 저장만 됩니다.

## 4-1. 관리자 계정 (전체 관리자 / 담당자)

| 구분 | 로그인 | 볼 수 있는 것 |
| --- | --- | --- |
| 전체 관리자 | 아이디 `admin` + 비밀번호 `ADMIN_PASSWORD`(서버 환경변수) | 모든 회의, **담당자 관리**, 회의별 담당자 배정, 전체 백업 JSON |
| 담당자 | 전체 관리자가 만든 아이디 + 발급된 비밀번호 | **본인이 만든 회의와 배정받은 회의만**. 다른 회의·담당자 목록·전체 백업은 볼 수 없음 |

- 담당자 추가: 관리자 → **담당자 관리** → 이름·아이디(영문 소문자·숫자)·이메일 → 초기 비밀번호가 한 번 표시됨 → 비공개로 전달 → 담당자가 로그인 후 **비밀번호 변경**(10자 이상).
- 기존 회의 배정: 회의 설정 → **담당자** (전체 관리자만). 담당자가 없는 회의는 전체 관리자만 봅니다.
- 비밀번호 분실: 담당자 관리 → **비밀번호 재설정**(기존 로그인 즉시 끊김). 퇴사·교체: **사용중지**(즉시 차단) 또는 담당 회의를 넘긴 뒤 **삭제**.
- 담당자 비밀번호는 scrypt 해시로만 저장하고, 전체 백업 JSON에서도 해시를 뺍니다.

## 4-2. 위원 명단 편집
- 위원 명단 탭은 칸(소속·직위·성명·이메일) 표로 편집합니다. **+ 위원 추가**, 행별 ↑↓(출력 순서), **삭제**.
- 엑셀에서 4열 여러 행을 복사해 아무 칸에 붙여넣으면 행이 한 번에 추가됩니다(빈 행이면 그 자리에).
- 제출한 위원은 성명 수정·삭제가 막혀 있습니다(무효화 후 가능). 바꾼 뒤 **명단 저장**을 눌러야 반영됩니다.

## 5. 보안·개인정보

- 위원 명단은 어떤 공개 API로도 내려주지 않습니다. 입장 실패 시 코드/성명 중 무엇이 틀렸는지 알려주지 않고, IP당 10회 실패하면 10분 잠금.
- 세션은 HttpOnly·SameSite=Strict 쿠키(https면 Secure). 입장 코드는 해시로만 저장.
- 결의서는 본인 세션이나 관리자만 볼 수 있습니다. 서명 PNG는 서버에서 형식·크기를 검사합니다.
- 제출마다 접수번호·접수시각·확인코드(내용+서명 SHA-256 앞 8자리)·IP를 남기고, 모든 입장·제출·관리 동작은 감사 로그에 기록됩니다.
- `seed/`, `data/`, `.env`, `*.bundle.json`은 `.gitignore` 대상입니다. 커밋 전 `git status`로 실데이터가 없는지 확인하세요.

## 6. 점검

```bash
npm test     # 예시(가짜) 명단으로 서버를 띄워 입장·검증·제출·중복차단·무효화·재제출·집계·CSV·가져오기 확인
```
