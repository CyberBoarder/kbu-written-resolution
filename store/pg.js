// 저장소 (STORE=pg): PostgreSQL (Neon 무료, 학교 DB 등). 디스크가 없는 무료 호스팅(Render)용.
// 전체 상태를 app_state.value(jsonb) 1행에, 심의자료 파일을 app_files 에 둔다.
// ponytail: 매 저장마다 전체 문서를 씀 — 위원회 1건(수십 명) 규모엔 충분. 회의가 많아지면 설계서 5절 테이블로 정규화.
'use strict';
const { Pool } = require('pg');
const { blank } = require('./json.js');

async function open({ databaseUrl }) {
  if (!databaseUrl) throw new Error('STORE=pg 에는 DATABASE_URL 이 필요합니다.');
  const pool = new Pool({ connectionString: databaseUrl, max: 3 });
  await pool.query(`create table if not exists app_state (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
    create table if not exists app_files (name text primary key, data bytea not null, updated_at timestamptz not null default now());`);
  const r = await pool.query("select value from app_state where key = 'db'");
  const db = Object.assign(blank(), r.rows[0] ? r.rows[0].value : {});
  let chain = Promise.resolve();
  return {
    db,
    // 저장은 순서대로 한 번에 하나씩. 반환된 Promise 를 기다리면 DB에 기록된 것이 보장됨.
    save() {
      const snap = JSON.stringify(db);
      chain = chain.catch(() => {}).then(() => pool.query(
        "insert into app_state (key, value) values ('db', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [snap]));
      return chain;
    },
    async putFile(name, buf) {
      await pool.query('insert into app_files (name, data) values ($1, $2) on conflict (name) do update set data = excluded.data, updated_at = now()', [name, buf]);
    },
    async getFile(name) {
      const x = await pool.query('select data from app_files where name = $1', [name]);
      return x.rows[0] ? x.rows[0].data : null;
    },
  };
}

module.exports = { open };
