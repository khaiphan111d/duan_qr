// src/store.js — Lop luu tru 2 che do:
//  - Co MONGODB_URI: dung MongoDB Atlas (driver mongodb chinh thuc), db "smart-interaction".
//  - Khong co MONGODB_URI: luu trong bo nho (mat du lieu khi restart).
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

// Chuan hoa patch tu server.js: server gui khoa snake_case (show_results,
// starts_at, ends_at) — doi sang camelCase dung trong doi tuong activity.
function normalizeActivityPatch(patch) {
  const map = { show_results: 'showResults', starts_at: 'startsAt', ends_at: 'endsAt' };
  const out = {};
  for (const [k, v] of Object.entries(patch)) out[map[k] || k] = v;
  return out;
}

// ---------------------------------------------------------------------------
// Bo nho tam (giu nguyen nhu ban cu, chi sua updateActivity de chuan hoa patch)
// ---------------------------------------------------------------------------
function createMemoryStore() {
  const users = new Map(); // id -> user
  const usersByEmail = new Map(); // email -> id
  const activities = new Map(); // id -> activity
  const activitiesByCode = new Map(); // code -> id
  const questions = new Map(); // activityId -> [question]
  const responses = []; // {id, activityId, questionId, sessionId, name, answer, score, createdAt}
  const attendance = []; // {id, activityId, name, createdAt}
  const qaQuestions = []; // {id, activityId, name, text, answer, hidden, votes, voters:[sessionId], createdAt}

  return {
    mode: 'memory',
    async createUser({ email, name, passwordHash }) {
      if (usersByEmail.has(email)) {
        const e = new Error('Email da ton tai');
        e.code = 'EMAIL_EXISTS';
        throw e;
      }
      const user = { id: genId(), email, name, passwordHash, pwdVersion: 0, createdAt: nowIso() };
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
    // Doi mat khau: cap nhat hash moi + tang pwdVersion de vo hieu token JWT cu.
    async updateUserPassword(id, passwordHash) {
      const user = users.get(id);
      if (!user) return null;
      user.passwordHash = passwordHash;
      user.pwdVersion = (user.pwdVersion || 0) + 1;
      return user;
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
      Object.assign(a, normalizeActivityPatch(patch));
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
      for (let i = qaQuestions.length - 1; i >= 0; i--) {
        if (qaQuestions[i].activityId === id) qaQuestions.splice(i, 1);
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
    // --- Hoi dap Q&A ---
    async addQaQuestion(activityId, { name, text }) {
      const rec = {
        id: genId(), activityId, name, text,
        answer: null, hidden: false, votes: 0, voters: [], createdAt: nowIso(),
      };
      qaQuestions.push(rec);
      return rec;
    },
    async listQaQuestions(activityId, includeHidden) {
      return qaQuestions
        .filter((q) => q.activityId === activityId && (includeHidden || !q.hidden))
        .sort((a, b) => (b.votes - a.votes) || a.createdAt.localeCompare(b.createdAt));
    },
    async getQaQuestion(activityId, questionId) {
      return qaQuestions.find((q) => q.activityId === activityId && q.id === questionId) || null;
    },
    async voteQaQuestion(activityId, questionId, sessionId) {
      const q = await this.getQaQuestion(activityId, questionId);
      if (!q || q.hidden) return null;
      if (q.voters.includes(sessionId)) return { already: true, question: q };
      q.voters.push(sessionId);
      q.votes = q.voters.length;
      return { already: false, question: q };
    },
    async updateQaQuestion(activityId, questionId, patch) {
      const q = await this.getQaQuestion(activityId, questionId);
      if (!q) return null;
      if (patch.answer !== undefined) q.answer = patch.answer;
      if (patch.hidden !== undefined) q.hidden = patch.hidden;
      return q;
    },
    async deleteQaQuestion(activityId, questionId) {
      const i = qaQuestions.findIndex((q) => q.activityId === activityId && q.id === questionId);
      if (i === -1) return false;
      qaQuestions.splice(i, 1);
      return true;
    },
  };
}

// ---------------------------------------------------------------------------
// MongoDB (Atlas) — driver mongodb chinh thuc, khong dung mongoose
// ---------------------------------------------------------------------------
const DB_NAME = 'smart-interaction';

// Mongo luu _id (chuoi UUID); server.js dung truong id — doi _id -> id khi doc ra.
function stripId(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return { id: _id, ...rest };
}

function createMongoStore(uri) {
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(uri);
  let db = null;

  function col(name) {
    return db.collection(name);
  }

  return {
    mode: 'mongodb',
    async init() {
      await client.connect();
      db = client.db(DB_NAME);
      await col('users').createIndex({ email: 1 }, { unique: true });
      await col('activities').createIndex({ code: 1 }, { unique: true });
      await col('questions').createIndex({ activityId: 1, ord: 1 });
      await col('responses').createIndex({ activityId: 1, sessionId: 1 });
      await col('attendance').createIndex({ activityId: 1, name: 1 }, { unique: true });
      await col('qa_questions').createIndex({ activityId: 1, votes: -1 });
    },
    async createUser({ email, name, passwordHash }) {
      const user = { _id: genId(), email, name, passwordHash, pwdVersion: 0, createdAt: nowIso() };
      try {
        await col('users').insertOne(user);
      } catch (e) {
        if (e.code === 11000) {
          const err = new Error('Email da ton tai');
          err.code = 'EMAIL_EXISTS';
          throw err;
        }
        throw e;
      }
      return stripId(user);
    },
    async findUserByEmail(email) {
      return stripId(await col('users').findOne({ email }));
    },
    async findUserById(id) {
      return stripId(await col('users').findOne({ _id: id }));
    },
    // Doi mat khau: cap nhat hash moi + tang pwdVersion de vo hieu token JWT cu.
    // $inc tao pwdVersion = 1 neu user cu (tao truoc khi co truong nay) chua co.
    async updateUserPassword(id, passwordHash) {
      const r = await col('users').updateOne(
        { _id: id },
        { $set: { passwordHash }, $inc: { pwdVersion: 1 } }
      );
      if (r.matchedCount === 0) return null;
      return this.findUserById(id);
    },
    async createActivity({ userId, title, description, type, showResults, startsAt, endsAt }) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const a = {
          _id: genId(), userId, title, description: description || '', type,
          code: genCode(), status: 'draft', showResults: !!showResults,
          startsAt: startsAt || null, endsAt: endsAt || null, createdAt: nowIso(),
        };
        try {
          await col('activities').insertOne(a);
          return stripId(a);
        } catch (e) {
          if (e.code !== 11000 || attempt === 4) throw e; // trung ma -> sinh lai
        }
      }
      throw new Error('Khong tao duoc ma tham gia');
    },
    async listActivities(userId) {
      const docs = await col('activities').find({ userId }).sort({ createdAt: -1 }).toArray();
      return docs.map(stripId);
    },
    async getActivity(id) {
      return stripId(await col('activities').findOne({ _id: id }));
    },
    async getActivityByCode(code) {
      return stripId(await col('activities').findOne({ code: String(code).toUpperCase() }));
    },
    async updateActivity(id, userId, patch) {
      const sets = normalizeActivityPatch(patch);
      if (!Object.keys(sets).length) return this.getActivity(id);
      const r = await col('activities').updateOne({ _id: id, userId }, { $set: sets });
      if (r.matchedCount === 0) return null;
      return this.getActivity(id);
    },
    async deleteActivity(id, userId) {
      const r = await col('activities').deleteOne({ _id: id, userId });
      if (r.deletedCount === 0) return false;
      await col('questions').deleteMany({ activityId: id });
      await col('responses').deleteMany({ activityId: id });
      await col('attendance').deleteMany({ activityId: id });
      await col('qa_questions').deleteMany({ activityId: id });
      return true;
    },
    async addQuestion(activityId, { content, qtype, options, correct, points }) {
      const a = await this.getActivity(activityId);
      if (!a) return null;
      const ord = await col('questions').countDocuments({ activityId });
      const q = {
        _id: genId(), activityId, content, qtype,
        options: options || [], correct: correct ?? null,
        points: points || 0, ord, createdAt: nowIso(),
      };
      await col('questions').insertOne(q);
      return stripId(q);
    },
    async listQuestions(activityId) {
      const docs = await col('questions').find({ activityId }).sort({ ord: 1 }).toArray();
      return docs.map(stripId);
    },
    async deleteQuestion(activityId, questionId) {
      const r = await col('questions').deleteOne({ _id: questionId, activityId });
      return r.deletedCount > 0;
    },
    async hasSubmitted(activityId, sessionId) {
      const doc = await col('responses').findOne(
        { activityId, sessionId }, { projection: { _id: 1 } }
      );
      return doc !== null;
    },
    async submitResponses(activityId, sessionId, name, rows) {
      // rows: [{questionId, answer, score}]
      const docs = rows.map((r) => ({
        _id: genId(), activityId, questionId: r.questionId, sessionId,
        name, answer: r.answer, score: r.score || 0, createdAt: nowIso(),
      }));
      if (docs.length) await col('responses').insertMany(docs);
      return docs.map(stripId);
    },
    async listResponses(activityId) {
      const docs = await col('responses').find({ activityId }).sort({ createdAt: 1 }).toArray();
      return docs.map(stripId);
    },
    async addAttendance(activityId, name) {
      const existing = await col('attendance').findOne({ activityId, name });
      if (existing) return stripId(existing);
      const rec = { _id: genId(), activityId, name, createdAt: nowIso() };
      try {
        await col('attendance').insertOne(rec);
      } catch (e) {
        if (e.code === 11000) {
          return stripId(await col('attendance').findOne({ activityId, name }));
        }
        throw e;
      }
      return stripId(rec);
    },
    async listAttendance(activityId) {
      const docs = await col('attendance').find({ activityId }).sort({ createdAt: 1 }).toArray();
      return docs.map(stripId);
    },
    // --- Hoi dap Q&A ---
    async addQaQuestion(activityId, { name, text }) {
      const rec = {
        _id: genId(), activityId, name, text,
        answer: null, hidden: false, votes: 0, voters: [], createdAt: nowIso(),
      };
      await col('qa_questions').insertOne(rec);
      return stripId(rec);
    },
    async listQaQuestions(activityId, includeHidden) {
      const filter = { activityId };
      if (!includeHidden) filter.hidden = false;
      const docs = await col('qa_questions').find(filter).sort({ votes: -1, createdAt: 1 }).toArray();
      return docs.map(stripId);
    },
    async getQaQuestion(activityId, questionId) {
      return stripId(await col('qa_questions').findOne({ _id: questionId, activityId }));
    },
    async voteQaQuestion(activityId, questionId, sessionId) {
      // Update nguyen tu: chi tang vote khi phien nay chua vote cau nay.
      const r = await col('qa_questions').updateOne(
        { _id: questionId, activityId, hidden: false, voters: { $ne: sessionId } },
        { $inc: { votes: 1 }, $addToSet: { voters: sessionId } }
      );
      if (r.matchedCount === 0) {
        const q = await this.getQaQuestion(activityId, questionId);
        if (!q || q.hidden) return null;
        return { already: true, question: q };
      }
      return { already: false, question: await this.getQaQuestion(activityId, questionId) };
    },
    async updateQaQuestion(activityId, questionId, patch) {
      const sets = {};
      if (patch.answer !== undefined) sets.answer = patch.answer;
      if (patch.hidden !== undefined) sets.hidden = patch.hidden;
      if (!Object.keys(sets).length) return this.getQaQuestion(activityId, questionId);
      const r = await col('qa_questions').updateOne({ _id: questionId, activityId }, { $set: sets });
      if (r.matchedCount === 0) return null;
      return this.getQaQuestion(activityId, questionId);
    },
    async deleteQaQuestion(activityId, questionId) {
      const r = await col('qa_questions').deleteOne({ _id: questionId, activityId });
      return r.deletedCount > 0;
    },
  };
}

// ---------------------------------------------------------------------------
async function createStore() {
  const uri = process.env.MONGODB_URI;
  if (uri) {
    const store = createMongoStore(uri);
    try {
      await store.init();
      return store;
    } catch (e) {
      // Sai mat khau / khong noi duoc Atlas thi KHONG lam sap deploy:
      // chay tam bang bo nho, sua lai MONGODB_URI tren Render roi deploy lai la xong.
      // (Khong in URI ra log — trong do co mat khau.)
      console.warn('[WARN] Khong noi duoc MongoDB, tam dung bo nho tam — kiem tra lai MONGODB_URI:', e && e.message ? e.message : e);
      const mem = createMemoryStore();
      mem.mongoError = e && e.message ? String(e.message) : 'Khong noi duoc MongoDB';
      return mem;
    }
  }
  console.warn('[WARN] MONGODB_URI chua cau hinh, dang dung bo nho tam — du lieu mat khi restart.');
  return createMemoryStore();
}

module.exports = { createStore, genCode };
