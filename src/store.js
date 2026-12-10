// src/store.js — Lop luu tru 2 che do:
//  - Co DATABASE_URL: dung Postgres (Supabase) qua thu vien pg, tu tao bang.
//  - Khong co DATABASE_URL: luu trong bo nho (mat du lieu khi restart).
// Ca 2 che do dung chung 1 interface bat dong bo de server.js khong phai re.

const crypto = require('crypto');

function genId() {
  return crypto.randomUUID();
}

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // bo I, O, 0, 1 de kho nham
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function nowIso() {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Bo nho tam
// ---------------------------------------------------------------------------
function createMemoryStore() {
  const users = new Map(); // id -> user
  const usersByEmail = new Map(); // email -> id
  const activities = new Map(); // id -> activity
  const activitiesByCode = new Map(); // code -> id
  const questions = new Map(); // activityId -> [question]
  const responses = []; // {id, activityId, questionId, sessionId, name, answer, score, createdAt}
  const attendance = []; // {id, activityId, name, createdAt}

  return {
    mode: 'memory',
    async createUser({ email, name, passwordHash }) {
      if (usersByEmail.has(email)) {
        const e = new Error('Email da ton tai');
        e.code = 'EMAIL_EXISTS';
        throw e;
      }
      const user = { id: genId(), email, name, passwordHash, createdAt: nowIso() };
      users.set(user.id, user);
      usersByEmail.set(email, user.id);
      return user;
    },
    async findUserByEmail(email) {
      const id = usersByEmail.get(email);
      return id ? users.get(id) : null;
    },
    async findUserById(id) {
      return users.get(id) || null;
    },
    async createActivity({ userId, title, description, type, showResults, startsAt, endsAt }) {
      let code = genCode();
      while (activitiesByCode.has(code)) code = genCode();
      const a = {
        id: genId(), userId, title, description: description || '', type,
        code, status: 'draft', showResults: !!showResults,
        startsAt: startsAt || null, endsAt: endsAt || null, createdAt: nowIso(),
      };
      activities.set(a.id, a);
      activitiesByCode.set(code, a.id);
      questions.set(a.id, []);
      return a;
    },
    async listActivities(userId) {
      return [...activities.values()]
        .filter((a) => a.userId === userId)
        .sort((x, y) => y.createdAt.localeCompare(x.createdAt));
    },
    async getActivity(id) {
      return activities.get(id) || null;
    },
    async getActivityByCode(code) {
      const id = activitiesByCode.get(String(code).toUpperCase());
      return id ? activities.get(id) : null;
    },
    async updateActivity(id, userId, patch) {
      const a = activities.get(id);
      if (!a || a.userId !== userId) return null;
      Object.assign(a, patch);
      return a;
    },
    async deleteActivity(id, userId) {
      const a = activities.get(id);
      if (!a || a.userId !== userId) return false;
      activities.delete(id);
      activitiesByCode.delete(a.code);
      questions.delete(id);
      for (let i = responses.length - 1; i >= 0; i--) {
        if (responses[i].activityId === id) responses.splice(i, 1);
      }
      for (let i = attendance.length - 1; i >= 0; i--) {
        if (attendance[i].activityId === id) attendance.splice(i, 1);
      }
      return true;
    },
    async addQuestion(activityId, { content, qtype, options, correct, points }) {
      const list = questions.get(activityId);
      if (!list) return null;
      const q = {
        id: genId(), activityId, content, qtype,
        options: options || [], correct: correct ?? null,
        points: points || 0, ord: list.length, createdAt: nowIso(),
      };
      list.push(q);
      return q;
    },
    async listQuestions(activityId) {
      const list = questions.get(activityId);
      return list ? [...list].sort((a, b) => a.ord - b.ord) : [];
    },
    async deleteQuestion(activityId, questionId) {
      const list = questions.get(activityId);
      if (!list) return false;
      const i = list.findIndex((q) => q.id === questionId);
      if (i === -1) return false;
      list.splice(i, 1);
      return true;
    },
    async hasSubmitted(activityId, sessionId) {
      return responses.some((r) => r.activityId === activityId && r.sessionId === sessionId);
    },
    async submitResponses(activityId, sessionId, name, rows) {
      // rows: [{questionId, answer, score}]
      const out = [];
      for (const r of rows) {
        const rec = {
          id: genId(), activityId, questionId: r.questionId, sessionId,
          name, answer: r.answer, score: r.score || 0, createdAt: nowIso(),
        };
        responses.push(rec);
        out.push(rec);
      }
      return out;
    },
    async listResponses(activityId) {
      return responses.filter((r) => r.activityId === activityId);
    },
    async addAttendance(activityId, name) {
      const exists = attendance.find((a) => a.activityId === activityId && a.name === name);
      if (exists) return exists;
      const rec = { id: genId(), activityId, name, createdAt: nowIso() };
      attendance.push(rec);
      return rec;
    },
    async listAttendance(activityId) {
      return attendance
        .filter((a) => a.activityId === activityId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
  };
}

// ---------------------------------------------------------------------------
// Postgres (Supabase)
// ---------------------------------------------------------------------------
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL,
  code TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  show_results BOOLEAN NOT NULL DEFAULT false,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  qtype TEXT NOT NULL,
  options JSONB NOT NULL DEFAULT '[]',
  correct JSONB,
  points INTEGER NOT NULL DEFAULT 0,
  ord INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS responses (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  answer JSONB,
  score INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(activity_id, name)
);
CREATE INDEX IF NOT EXISTS idx_responses_activity ON responses(activity_id);
CREATE INDEX IF NOT EXISTS idx_questions_activity ON questions(activity_id);
`;

function rowToActivity(r) {
  return {
    id: r.id, userId: r.user_id, title: r.title, description: r.description,
    type: r.type, code: r.code, status: r.status, showResults: r.show_results,
    startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null,
    endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function rowToQuestion(r) {
  return {
    id: r.id, activityId: r.activity_id, content: r.content, qtype: r.qtype,
    options: r.options || [], correct: r.correct ?? null, points: r.points,
    ord: r.ord, createdAt: new Date(r.created_at).toISOString(),
  };
}

function rowToUser(r) {
  return {
    id: r.id, email: r.email, name: r.name, passwordHash: r.password_hash,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function createPgStore(connectionString) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString, ssl: { rejectUnauthorized: false } });
  let ready = null;

  function ensure() {
    if (!ready) ready = pool.query(SCHEMA).catch((e) => { ready = null; throw e; });
    return ready;
  }

  return {
    mode: 'postgres',
    async init() {
      await ensure();
    },
    async createUser({ email, name, passwordHash }) {
      await ensure();
      const id = genId();
      try {
        const r = await pool.query(
          'INSERT INTO users(id, email, name, password_hash) VALUES($1,$2,$3,$4) RETURNING *',
          [id, email, name, passwordHash]
        );
        return rowToUser(r.rows[0]);
      } catch (e) {
        if (e.code === '23505') {
          const err = new Error('Email da ton tai');
          err.code = 'EMAIL_EXISTS';
          throw err;
        }
        throw e;
      }
    },
    async findUserByEmail(email) {
      await ensure();
      const r = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
      return r.rows[0] ? rowToUser(r.rows[0]) : null;
    },
    async findUserById(id) {
      await ensure();
      const r = await pool.query('SELECT * FROM users WHERE id=$1', [id]);
      return r.rows[0] ? rowToUser(r.rows[0]) : null;
    },
    async createActivity({ userId, title, description, type, showResults, startsAt, endsAt }) {
      await ensure();
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = genCode();
        try {
          const r = await pool.query(
            `INSERT INTO activities(id, user_id, title, description, type, code, show_results, starts_at, ends_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
            [genId(), userId, title, description || '', type, code, !!showResults, startsAt || null, endsAt || null]
          );
          return rowToActivity(r.rows[0]);
        } catch (e) {
          if (e.code !== '23505' || attempt === 4) throw e;
        }
      }
      throw new Error('Khong tao duoc ma tham gia');
    },
    async listActivities(userId) {
      await ensure();
      const r = await pool.query(
        'SELECT * FROM activities WHERE user_id=$1 ORDER BY created_at DESC', [userId]
      );
      return r.rows.map(rowToActivity);
    },
    async getActivity(id) {
      await ensure();
      const r = await pool.query('SELECT * FROM activities WHERE id=$1', [id]);
      return r.rows[0] ? rowToActivity(r.rows[0]) : null;
    },
    async getActivityByCode(code) {
      await ensure();
      const r = await pool.query('SELECT * FROM activities WHERE code=$1', [String(code).toUpperCase()]);
      return r.rows[0] ? rowToActivity(r.rows[0]) : null;
    },
    async updateActivity(id, userId, patch) {
      await ensure();
      const allowed = ['title', 'description', 'type', 'status', 'show_results', 'starts_at', 'ends_at'];
      const sets = [];
      const vals = [];
      for (const [k, v] of Object.entries(patch)) {
        if (!allowed.includes(k)) continue;
        vals.push(v);
        sets.push(`${k}=$${vals.length}`);
      }
      if (!sets.length) return this.getActivity(id);
      vals.push(id, userId);
      const r = await pool.query(
        `UPDATE activities SET ${sets.join(', ')} WHERE id=$${vals.length - 1} AND user_id=$${vals.length} RETURNING *`,
        vals
      );
      return r.rows[0] ? rowToActivity(r.rows[0]) : null;
    },
    async deleteActivity(id, userId) {
      await ensure();
      const r = await pool.query('DELETE FROM activities WHERE id=$1 AND user_id=$2', [id, userId]);
      return r.rowCount > 0;
    },
    async addQuestion(activityId, { content, qtype, options, correct, points }) {
      await ensure();
      const a = await this.getActivity(activityId);
      if (!a) return null;
      const r = await pool.query('SELECT COALESCE(MAX(ord), -1) + 1 AS o FROM questions WHERE activity_id=$1', [activityId]);
      const ord = r.rows[0].o;
      const res = await pool.query(
        `INSERT INTO questions(id, activity_id, content, qtype, options, correct, points, ord)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [genId(), activityId, content, qtype, JSON.stringify(options || []),
         correct === undefined || correct === null ? null : JSON.stringify(correct), points || 0, ord]
      );
      return rowToQuestion(res.rows[0]);
    },
    async listQuestions(activityId) {
      await ensure();
      const r = await pool.query('SELECT * FROM questions WHERE activity_id=$1 ORDER BY ord ASC', [activityId]);
      return r.rows.map(rowToQuestion);
    },
    async deleteQuestion(activityId, questionId) {
      await ensure();
      const r = await pool.query(
        'DELETE FROM questions WHERE id=$1 AND activity_id=$2', [questionId, activityId]
      );
      return r.rowCount > 0;
    },
    async hasSubmitted(activityId, sessionId) {
      await ensure();
      const r = await pool.query(
        'SELECT 1 FROM responses WHERE activity_id=$1 AND session_id=$2 LIMIT 1',
        [activityId, sessionId]
      );
      return r.rowCount > 0;
    },
    async submitResponses(activityId, sessionId, name, rows) {
      await ensure();
      const out = [];
      for (const r of rows) {
        const res = await pool.query(
          `INSERT INTO responses(id, activity_id, question_id, session_id, name, answer, score)
           VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
          [genId(), activityId, r.questionId, sessionId, name,
           r.answer === undefined ? null : JSON.stringify(r.answer), r.score || 0]
        );
        const row = res.rows[0];
        out.push({
          id: row.id, activityId: row.activity_id, questionId: row.question_id,
          sessionId: row.session_id, name: row.name, answer: row.answer,
          score: row.score, createdAt: new Date(row.created_at).toISOString(),
        });
      }
      return out;
    },
    async listResponses(activityId) {
      await ensure();
      const r = await pool.query(
        'SELECT * FROM responses WHERE activity_id=$1 ORDER BY created_at ASC', [activityId]
      );
      return r.rows.map((row) => ({
        id: row.id, activityId: row.activity_id, questionId: row.question_id,
        sessionId: row.session_id, name: row.name, answer: row.answer,
        score: row.score, createdAt: new Date(row.created_at).toISOString(),
      }));
    },
    async addAttendance(activityId, name) {
      await ensure();
      const r = await pool.query(
        `INSERT INTO attendance(id, activity_id, name) VALUES($1,$2,$3)
         ON CONFLICT(activity_id, name) DO NOTHING RETURNING *`,
        [genId(), activityId, name]
      );
      if (r.rows[0]) {
        const row = r.rows[0];
        return { id: row.id, activityId: row.activity_id, name: row.name, createdAt: new Date(row.created_at).toISOString() };
      }
      const r2 = await pool.query(
        'SELECT * FROM attendance WHERE activity_id=$1 AND name=$2', [activityId, name]
      );
      const row = r2.rows[0];
      return { id: row.id, activityId: row.activity_id, name: row.name, createdAt: new Date(row.created_at).toISOString() };
    },
    async listAttendance(activityId) {
      await ensure();
      const r = await pool.query(
        'SELECT * FROM attendance WHERE activity_id=$1 ORDER BY created_at ASC', [activityId]
      );
      return r.rows.map((row) => ({
        id: row.id, activityId: row.activity_id, name: row.name,
        createdAt: new Date(row.created_at).toISOString(),
      }));
    },
  };
}

// ---------------------------------------------------------------------------
async function createStore() {
  const url = process.env.DATABASE_URL;
  if (url) {
    const store = createPgStore(url);
    await store.init();
    return store;
  }
  console.warn('[WARN] DATABASE_URL chua cau hinh, dang dung bo nho tam — du lieu mat khi restart.');
  return createMemoryStore();
}

module.exports = { createStore, genCode };
