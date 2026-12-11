// server.js — SMART INTERACTION (MVP)
// Backend: Node.js + Express. Luu tru: MongoDB (khi co MONGODB_URI)
// hoac bo nho tam (khi chua cau hinh) — xem src/store.js.

const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { createStore } = require('./src/store');
const { buildExportWorkbook } = require('./src/export');

const PORT = process.env.PORT || 3000;

// JWT_SECRET: neu chua cau hinh thi sinh ngau nhien moi lan khoi dong
// (token cu mat hieu luc khi restart) — KHONG hard-code secret.
let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  JWT_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[WARN] JWT_SECRET chua cau hinh, da sinh tam thoi — token se het hieu luc khi restart.');
}

const ACT_TYPES = ['quiz', 'survey', 'poll', 'qa', 'attendance'];
const ACT_STATUS = ['draft', 'open', 'closed'];
const Q_TYPES = ['single', 'multiple', 'scale', 'text'];

function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name };
}

function publicActivity(a) {
  return {
    id: a.id, title: a.title, description: a.description, type: a.type,
    code: a.code, status: a.status, showResults: a.showResults,
    startsAt: a.startsAt, endsAt: a.endsAt, createdAt: a.createdAt,
  };
}

function publicQuestion(q, withAnswer) {
  const out = {
    id: q.id, content: q.content, qtype: q.qtype,
    options: q.options || [], points: q.points || 0,
  };
  if (withAnswer) out.correct = q.correct ?? null;
  return out;
}

// Cau hoi Q&A tra ve cho client: an danh sach voters (chua sessionId),
// chi bao phien hien tai da vote cau nay hay chua.
function publicQaQuestion(q, sessionId) {
  return {
    id: q.id, name: q.name, text: q.text, answer: q.answer || null,
    hidden: !!q.hidden, votes: q.votes || 0,
    voted: Array.isArray(q.voters) && sessionId ? q.voters.includes(sessionId) : false,
    createdAt: q.createdAt,
  };
}

// Cham diem 1 cau trac nghiem. answer: so (single/scale) | mang so (multiple) | chuoi (text)
function scoreQuestion(q, answer) {
  if (q.qtype === 'single') {
    return answer === q.correct ? (q.points || 0) : 0;
  }
  if (q.qtype === 'multiple') {
    if (!Array.isArray(answer) || !Array.isArray(q.correct)) return 0;
    const a = [...answer].sort().join(',');
    const c = [...q.correct].sort().join(',');
    return a === c ? (q.points || 0) : 0;
  }
  return 0; // scale / text khong cham diem
}

async function main() {
  const store = await createStore();
  console.log(`[INFO] Che do luu tru: ${store.mode}`);

  const app = express();
  app.use(express.json());
  app.use(cookieParser());

  // --- Socket.IO (thoi gian thuc, thay polling 5s) ---
  // Cung 1 server HTTP voi Express; socket.io tu phuc vu client lib o
  // /socket.io/socket.io.js nen trang web khong can CDN.
  // Phong (room) theo ma hoat dong: 'act:<CODE>' (ma 6 ky tu).
  // Socket CHI day tin hieu cap nhat (khong kem dap an dung hay du lieu
  // rieng); du lieu day du client van lay qua REST API nhu cu (admin
  // qua JWT, nguoi tham gia qua API cong khai). Nguoi tham gia phong
  // khong can xac thuc vi ma hoat dong von la cong khai (in tren QR).
  const httpServer = http.createServer(app);
  const io = new Server(httpServer);
  const ROOM_PREFIX = 'act:';
  const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/i; // khop dinh dang ma cua store.genCode()

  function emitToActivity(code, event, payload) {
    if (!code || !CODE_RE.test(String(code))) return;
    io.to(ROOM_PREFIX + String(code).toUpperCase()).emit(event, payload);
  }

  io.on('connection', (socket) => {
    let room = null;
    socket.on('join-activity', async (rawCode) => {
      const code = String(rawCode || '').toUpperCase();
      if (!CODE_RE.test(code)) {
        socket.emit('activity:error', { error: 'Ma hoat dong khong hop le' });
        return;
      }
      // Chi cho vao phong cua hoat dong co that (chong phong rac).
      const activity = await store.getActivityByCode(code).catch(() => null);
      if (!activity) {
        socket.emit('activity:error', { error: 'Khong tim thay hoat dong voi ma nay' });
        return;
      }
      if (room) socket.leave(room);
      room = ROOM_PREFIX + code;
      socket.join(room);
      socket.emit('activity:joined', { activityId: activity.id, code });
    });
    socket.on('leave-activity', () => {
      if (room) socket.leave(room);
      room = null;
    });
  });

  // Cookie phien danh cho nguoi tham gia (chan gui trung 1 trinh duyet)
  app.use((req, res, next) => {
    let sid = req.cookies && req.cookies.si_sid;
    if (!sid) {
      sid = crypto.randomUUID();
      res.cookie('si_sid', sid, { httpOnly: true, maxAge: 30 * 24 * 3600 * 1000, sameSite: 'lax' });
    }
    req.sessionId = sid;
    next();
  });

  // --- Auth ---
  // Token JWT mang pv = pwdVersion luc ky. Doi mat khau tang pwdVersion
  // nen token cu (pv cu) bi tu choi ngay — ke ca token chua het han 7 ngay.
  // Token ky truoc khi co pwdVersion (khong co pv) duoc coi nhu pv = 0
  // de khong vo hieu dot ngot phien dang nhap hien co.
  async function auth(req, res, next) {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Chua dang nhap' });
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      const user = await store.findUserById(payload.sub);
      if (!user) return res.status(401).json({ error: 'Khong tim thay tai khoan' });
      if ((payload.pv ?? 0) !== (user.pwdVersion || 0)) {
        return res.status(401).json({ error: 'Phien dang nhap het han' });
      }
      req.userId = payload.sub;
      req.user = user;
      next();
    } catch (e) {
      // Token sai/het han, hoac loi doc user (fail-closed: tu choi phien).
      return res.status(401).json({ error: 'Phien dang nhap het han' });
    }
  }

  function signToken(user) {
    return jwt.sign(
      { sub: user.id, email: user.email, pv: user.pwdVersion || 0 },
      JWT_SECRET, { expiresIn: '7d' }
    );
  }

  app.get('/api/health', (req, res) => {
    const out = { ok: true, mode: store.mode, time: new Date().toISOString() };
    if (store.mongoError) out.mongo_error = store.mongoError;
    res.json(out);
  });

  app.post('/api/auth/register', async (req, res) => {
    const { email, name, password } = req.body || {};
    if (!email || !name || !password || String(password).length < 6) {
      return res.status(400).json({ error: 'Nhap email, ten va mat khau (tu 6 ky tu)' });
    }
    try {
      const hash = await bcrypt.hash(String(password), 10);
      const user = await store.createUser({ email: String(email).toLowerCase(), name, passwordHash: hash });
      res.status(201).json({ token: signToken(user), user: publicUser(user) });
    } catch (e) {
      if (e.code === 'EMAIL_EXISTS') return res.status(409).json({ error: 'Email da duoc dang ky' });
      console.error(e);
      res.status(500).json({ error: 'Loi may chu' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Nhap email va mat khau' });
    const user = await store.findUserByEmail(String(email).toLowerCase());
    if (!user) return res.status(401).json({ error: 'Email hoac mat khau sai' });
    const ok = await bcrypt.compare(String(password), user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'Email hoac mat khau sai' });
    res.json({ token: signToken(user), user: publicUser(user) });
  });

  app.get('/api/auth/me', auth, async (req, res) => {
    const user = await store.findUserById(req.userId);
    if (!user) return res.status(401).json({ error: 'Khong tim thay tai khoan' });
    res.json({ user: publicUser(user) });
  });

  // Doi mat khau (admin da dang nhap). Quy tac giong dang ky: mat khau moi
  // tu 6 ky tu, phai khac mat khau hien tai. Doi xong: token cu bi vo hieu
  // (pwdVersion tang), tra ve token moi cho phien hien tai.
  app.post('/api/auth/change-password', auth, async (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 6) {
      return res.status(400).json({ error: 'Mat khau moi phai tu 6 ky tu' });
    }
    if (String(newPassword) === String(currentPassword)) {
      return res.status(400).json({ error: 'Mat khau moi phai khac mat khau hien tai' });
    }
    try {
      const user = req.user || (await store.findUserById(req.userId));
      if (!user) return res.status(401).json({ error: 'Khong tim thay tai khoan' });
      const ok = await bcrypt.compare(String(currentPassword), user.passwordHash);
      if (!ok) return res.status(401).json({ error: 'Mat khau hien tai khong dung' });
      const hash = await bcrypt.hash(String(newPassword), 10);
      const updated = await store.updateUserPassword(user.id, hash);
      if (!updated) return res.status(500).json({ error: 'Loi may chu' });
      res.json({ ok: true, token: signToken(updated), user: publicUser(updated) });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Loi may chu' });
    }
  });

  // --- Thong ke tong cho dashboard admin ---
  // Tong hoat dong, so hoat dong dang mo, tong nguoi tham gia (so phien
  // nop bai phan biet + so luot diem danh) cua tai khoan hien tai.
  app.get('/api/stats', auth, async (req, res) => {
    try {
      const list = await store.listActivities(req.userId);
      const sessions = new Set();
      let attendanceCount = 0;
      let open = 0;
      for (const a of list) {
        if (a.status === 'open') open++;
        const rs = await store.listResponses(a.id);
        rs.forEach((r) => sessions.add(r.sessionId));
        const att = await store.listAttendance(a.id);
        attendanceCount += att.length;
      }
      res.json({
        activities: list.length,
        open,
        participants: sessions.size + attendanceCount,
      });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Loi may chu' });
    }
  });

  // --- Hoat dong (admin, can dang nhap) ---
  app.get('/api/activities', auth, async (req, res) => {
    const list = await store.listActivities(req.userId);
    res.json({ activities: list.map(publicActivity) });
  });

  app.post('/api/activities', auth, async (req, res) => {
    const { title, description, type, showResults, startsAt, endsAt } = req.body || {};
    if (!title || !String(title).trim()) return res.status(400).json({ error: 'Nhap tieu de hoat dong' });
    if (!ACT_TYPES.includes(type)) return res.status(400).json({ error: 'Loai hoat dong khong hop le' });
    try {
      const a = await store.createActivity({
        userId: req.userId, title: String(title).trim(), description,
        type, showResults, startsAt, endsAt,
      });
      res.status(201).json({ activity: publicActivity(a) });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Loi may chu' });
    }
  });

  async function loadOwnedActivity(req, res, next) {
    const a = await store.getActivity(req.params.id);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong' });
    if (a.userId !== req.userId) return res.status(403).json({ error: 'Khong co quyen' });
    req.activity = a;
    next();
  }

  app.get('/api/activities/:id', auth, loadOwnedActivity, (req, res) => {
    res.json({ activity: publicActivity(req.activity) });
  });

  app.put('/api/activities/:id', auth, loadOwnedActivity, async (req, res) => {
    const patch = {};
    const { title, description, type, status, showResults, startsAt, endsAt } = req.body || {};
    if (title !== undefined) patch.title = String(title).trim();
    if (description !== undefined) patch.description = description;
    if (type !== undefined) {
      if (!ACT_TYPES.includes(type)) return res.status(400).json({ error: 'Loai hoat dong khong hop le' });
      patch.type = type;
    }
    if (status !== undefined) {
      if (!ACT_STATUS.includes(status)) return res.status(400).json({ error: 'Trang thai khong hop le' });
      patch.status = status;
    }
    if (showResults !== undefined) patch.show_results = !!showResults;
    if (startsAt !== undefined) patch.starts_at = startsAt || null;
    if (endsAt !== undefined) patch.ends_at = endsAt || null;
    // Chup gia tri cu TRUOC khi update: store bo nho sua truc tiep tren
    // cung object (Object.assign) nen so sanh sau update se luon bang nhau.
    const prevStatus = req.activity.status;
    const prevShowResults = req.activity.showResults;
    const updated = await store.updateActivity(req.activity.id, req.userId, patch);
    // Bao cho ca phong khi trang thai hoac quyen xem ket qua doi.
    if ((patch.status !== undefined && patch.status !== prevStatus)
      || (patch.show_results !== undefined && patch.show_results !== prevShowResults)) {
      emitToActivity(updated.code, 'activity:status', {
        activityId: updated.id, code: updated.code,
        status: updated.status, showResults: updated.showResults, at: new Date().toISOString(),
      });
    }
    res.json({ activity: publicActivity(updated) });
  });

  app.delete('/api/activities/:id', auth, loadOwnedActivity, async (req, res) => {
    await store.deleteActivity(req.activity.id, req.userId);
    res.json({ ok: true });
  });

  app.post('/api/activities/:id/duplicate', auth, loadOwnedActivity, async (req, res) => {
    const src = req.activity;
    const copy = await store.createActivity({
      userId: req.userId, title: src.title + ' (ban sao)', description: src.description,
      type: src.type, showResults: src.showResults, startsAt: null, endsAt: null,
    });
    const qs = await store.listQuestions(src.id);
    for (const q of qs) {
      await store.addQuestion(copy.id, {
        content: q.content, qtype: q.qtype, options: q.options,
        correct: q.correct, points: q.points,
      });
    }
    res.status(201).json({ activity: publicActivity(copy) });
  });

  // --- Cau hoi ---
  app.get('/api/activities/:id/questions', auth, loadOwnedActivity, async (req, res) => {
    const qs = await store.listQuestions(req.activity.id);
    res.json({ questions: qs.map((q) => publicQuestion(q, true)) });
  });

  app.post('/api/activities/:id/questions', auth, loadOwnedActivity, async (req, res) => {
    const { content, qtype, options, correct, points } = req.body || {};
    if (!content || !String(content).trim()) return res.status(400).json({ error: 'Nhap noi dung cau hoi' });
    if (!Q_TYPES.includes(qtype)) return res.status(400).json({ error: 'Loai cau hoi khong hop le' });
    if ((qtype === 'single' || qtype === 'multiple') && (!Array.isArray(options) || options.length < 2)) {
      return res.status(400).json({ error: 'Cau trac nghiem can it nhat 2 lua chon' });
    }
    const q = await store.addQuestion(req.activity.id, {
      content: String(content).trim(), qtype,
      options: options || [], correct: correct ?? null, points: Number(points) || 0,
    });
    res.status(201).json({ question: publicQuestion(q, true) });
  });

  app.delete('/api/activities/:id/questions/:qid', auth, loadOwnedActivity, async (req, res) => {
    const ok = await store.deleteQuestion(req.activity.id, req.params.qid);
    if (!ok) return res.status(404).json({ error: 'Khong tim thay cau hoi' });
    res.json({ ok: true });
  });

  // --- Ma QR ---
  app.get('/api/activities/:id/qr', auth, loadOwnedActivity, async (req, res) => {
    const joinUrl = `${req.protocol}://${req.get('host')}/join/${req.activity.code}`;
    try {
      const png = await QRCode.toBuffer(joinUrl, { width: 300, margin: 1 });
      res.type('png').send(png);
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Khong tao duoc ma QR' });
    }
  });

  // --- Tham gia (khong can tai khoan) ---
  app.get('/api/join/:code', async (req, res) => {
    const a = await store.getActivityByCode(req.params.code);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong voi ma nay' });
    const qs = await store.listQuestions(a.id);
    const already = await store.hasSubmitted(a.id, req.sessionId);
    res.json({
      activity: publicActivity(a),
      questions: qs.map((q) => publicQuestion(q, false)),
      alreadySubmitted: already,
    });
  });

  app.post('/api/join/:code', async (req, res) => {
    const a = await store.getActivityByCode(req.params.code);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong voi ma nay' });
    const { name } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Nhap ten cua ban' });
    res.json({ ok: true, activity: publicActivity(a), name: String(name).trim() });
  });

  app.post('/api/activities/:id/responses', async (req, res) => {
    const a = await store.getActivity(req.params.id);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong' });
    if (a.status !== 'open') return res.status(403).json({ error: 'Hoat dong chua mo hoac da dong' });
    const { name, answers } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Nhap ten cua ban' });
    if (!Array.isArray(answers) || answers.length === 0) {
      return res.status(400).json({ error: 'Chua co cau tra loi nao' });
    }
    if (await store.hasSubmitted(a.id, req.sessionId)) {
      return res.status(409).json({ error: 'Trinh duyet nay da nop bai cho hoat dong nay roi' });
    }
    const qs = await store.listQuestions(a.id);
    const byId = new Map(qs.map((q) => [q.id, q]));
    const rows = [];
    let score = 0;
    let total = 0;
    for (const ans of answers) {
      const q = byId.get(ans.questionId);
      if (!q) continue;
      const s = scoreQuestion(q, ans.answer);
      score += s;
      total += q.points || 0;
      rows.push({ questionId: q.id, answer: ans.answer, score: s });
    }
    await store.submitResponses(a.id, req.sessionId, String(name).trim(), rows);
    // Chi gui tin hieu "co bai nop moi" — client tu tai lai ket qua qua
    // API (khong day dap an/diem qua socket).
    emitToActivity(a.code, 'stats:update', { activityId: a.id, code: a.code, at: new Date().toISOString() });
    res.status(201).json({ ok: true, score, total });
  });

  // Ket qua cong khai (chi khi admin bat showResults)
  app.get('/api/join/:code/results', async (req, res) => {
    const a = await store.getActivityByCode(req.params.code);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong voi ma nay' });
    if (!a.showResults) return res.status(403).json({ error: 'Ket qua chua duoc cong khai' });
    res.json({ results: await buildResults(a.id) });
  });

  // --- Ket qua cho admin ---
  async function buildResults(activityId) {
    const qs = await store.listQuestions(activityId);
    const rs = await store.listResponses(activityId);
    const sessions = new Set(rs.map((r) => r.sessionId));
    const questions = qs.map((q) => {
      const mine = rs.filter((r) => r.questionId === q.id);
      let counts = null;
      let correctCount = 0;
      let avgScore = null;
      if (q.qtype === 'single' || q.qtype === 'multiple') {
        counts = (q.options || []).map((opt, i) => ({
          option: opt,
          count: mine.filter((r) => {
            if (q.qtype === 'single') return r.answer === i;
            return Array.isArray(r.answer) && r.answer.includes(i);
          }).length,
        }));
        correctCount = mine.filter((r) => r.score > 0).length;
      }
      if (q.qtype === 'scale') {
        const nums = mine.map((r) => Number(r.answer)).filter((n) => !Number.isNaN(n));
        avgScore = nums.length ? nums.reduce((s, n) => s + n, 0) / nums.length : null;
      }
      return {
        question: publicQuestion(q, true),
        answered: mine.length,
        counts, correctCount, avgScore,
        textAnswers: q.qtype === 'text' ? mine.map((r) => String(r.answer ?? '')) : undefined,
      };
    });
    const totalScore = rs.reduce((s, r) => s + (r.score || 0), 0);
    const maxScore = qs.reduce((s, q) => s + (q.points || 0), 0);
    return {
      participants: sessions.size,
      totalResponses: rs.length,
      maxScore,
      avgScore: sessions.size && maxScore ? totalScore / sessions.size : null,
      questions,
    };
  }

  app.get('/api/activities/:id/results', auth, loadOwnedActivity, async (req, res) => {
    res.json({ results: await buildResults(req.activity.id) });
  });

  // --- Xuat Excel (admin, chi chu hoat dong) ---
  app.get('/api/activities/:id/export', auth, loadOwnedActivity, async (req, res) => {
    try {
      const a = req.activity;
      const questions = await store.listQuestions(a.id);
      const responses = await store.listResponses(a.id);
      const attendance = await store.listAttendance(a.id);
      const buf = await buildExportWorkbook({ activity: a, questions, responses, attendance });
      const filename = `ket-qua-${a.code}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(Buffer.from(buf));
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'Khong xuat duoc file Excel' });
    }
  });

  // --- Diem danh ---
  app.post('/api/activities/:id/attendance', async (req, res) => {
    const a = await store.getActivity(req.params.id);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong' });
    if (a.status !== 'open') return res.status(403).json({ error: 'Hoat dong chua mo hoac da dong' });
    const { name } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Nhap ten cua ban' });
    const rec = await store.addAttendance(a.id, String(name).trim());
    // Chi gui tin hieu (khong kem ten nguoi diem danh — danh sach day du
    // admin tu tai qua API JWT).
    emitToActivity(a.code, 'attendance:new', { activityId: a.id, code: a.code, at: new Date().toISOString() });
    res.status(201).json({ attendance: rec });
  });

  app.get('/api/activities/:id/attendance', auth, loadOwnedActivity, async (req, res) => {
    const list = await store.listAttendance(req.activity.id);
    res.json({ attendance: list });
  });

  // --- Hoi dap Q&A ---
  // Nguoi tham gia: xem danh sach cau hoi (chi cau chua an), xep theo vote giam dan
  app.get('/api/join/:code/qa', async (req, res) => {
    const a = await store.getActivityByCode(req.params.code);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong voi ma nay' });
    if (a.type !== 'qa') return res.status(400).json({ error: 'Hoat dong nay khong phai loai hoi dap' });
    const list = await store.listQaQuestions(a.id, false);
    res.json({ questions: list.map((q) => publicQaQuestion(q, req.sessionId)) });
  });

  // Nguoi tham gia: gui cau hoi
  app.post('/api/join/:code/qa', async (req, res) => {
    const a = await store.getActivityByCode(req.params.code);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong voi ma nay' });
    if (a.type !== 'qa') return res.status(400).json({ error: 'Hoat dong nay khong phai loai hoi dap' });
    if (a.status !== 'open') return res.status(403).json({ error: 'Hoat dong chua mo hoac da dong' });
    const { name, text } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Nhap ten cua ban' });
    if (!text || !String(text).trim()) return res.status(400).json({ error: 'Nhap cau hoi cua ban' });
    if (String(text).length > 500) return res.status(400).json({ error: 'Cau hoi toi da 500 ky tu' });
    const q = await store.addQaQuestion(a.id, {
      name: String(name).trim().slice(0, 100),
      text: String(text).trim(),
    });
    // Cau hoi Q&A la du lieu cong khai (ai vao trang cung xem duoc) nen
    // gui kem noi dung cong khai; khong kem danh sach voters.
    emitToActivity(a.code, 'qa:new', {
      activityId: a.id, code: a.code,
      question: publicQaQuestion(q, null), at: new Date().toISOString(),
    });
    res.status(201).json({ question: publicQaQuestion(q, req.sessionId) });
  });

  // Nguoi tham gia: vote 1 cau hoi (1 phien chi vote 1 lan / cau)
  app.post('/api/join/:code/qa/:qid/vote', async (req, res) => {
    const a = await store.getActivityByCode(req.params.code);
    if (!a) return res.status(404).json({ error: 'Khong tim thay hoat dong voi ma nay' });
    if (a.type !== 'qa') return res.status(400).json({ error: 'Hoat dong nay khong phai loai hoi dap' });
    if (a.status !== 'open') return res.status(403).json({ error: 'Hoat dong chua mo hoac da dong' });
    const r = await store.voteQaQuestion(a.id, req.params.qid, req.sessionId);
    if (!r) return res.status(404).json({ error: 'Khong tim thay cau hoi' });
    if (r.already) {
      return res.status(409).json({ error: 'Ban da vote cau hoi nay roi', question: publicQaQuestion(r.question, req.sessionId) });
    }
    // Chi gui so vote moi (khong kem ai da vote).
    emitToActivity(a.code, 'qa:vote', {
      activityId: a.id, code: a.code,
      questionId: r.question.id, votes: r.question.votes || 0, at: new Date().toISOString(),
    });
    res.json({ question: publicQaQuestion(r.question, req.sessionId) });
  });

  // Admin: xem tat ca cau hoi (gom ca cau da an)
  app.get('/api/activities/:id/qa', auth, loadOwnedActivity, async (req, res) => {
    if (req.activity.type !== 'qa') return res.status(400).json({ error: 'Hoat dong nay khong phai loai hoi dap' });
    const list = await store.listQaQuestions(req.activity.id, true);
    res.json({ questions: list.map((q) => publicQaQuestion(q, null)) });
  });

  // Admin: tra loi / an-hien cau hoi
  app.put('/api/activities/:id/qa/:qid', auth, loadOwnedActivity, async (req, res) => {
    if (req.activity.type !== 'qa') return res.status(400).json({ error: 'Hoat dong nay khong phai loai hoi dap' });
    const { answer, hidden } = req.body || {};
    const patch = {};
    if (answer !== undefined) {
      if (typeof answer !== 'string' || answer.length > 1000) {
        return res.status(400).json({ error: 'Cau tra loi toi da 1000 ky tu' });
      }
      patch.answer = answer.trim() || null;
    }
    if (hidden !== undefined) patch.hidden = !!hidden;
    const q = await store.updateQaQuestion(req.activity.id, req.params.qid, patch);
    if (!q) return res.status(404).json({ error: 'Khong tim thay cau hoi' });
    emitToActivity(req.activity.code, 'qa:update', {
      activityId: req.activity.id, code: req.activity.code,
      questionId: q.id, at: new Date().toISOString(),
    });
    res.json({ question: publicQaQuestion(q, null) });
  });

  // Admin: xoa cau hoi
  app.delete('/api/activities/:id/qa/:qid', auth, loadOwnedActivity, async (req, res) => {
    if (req.activity.type !== 'qa') return res.status(400).json({ error: 'Hoat dong nay khong phai loai hoi dap' });
    const ok = await store.deleteQaQuestion(req.activity.id, req.params.qid);
    if (!ok) return res.status(404).json({ error: 'Khong tim thay cau hoi' });
    emitToActivity(req.activity.code, 'qa:delete', {
      activityId: req.activity.id, code: req.activity.code,
      questionId: req.params.qid, at: new Date().toISOString(),
    });
    res.json({ ok: true });
  });

  // --- Trang tinh ---
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
  app.get('/join/:code', (req, res) => res.sendFile(path.join(__dirname, 'public', 'join.html')));
  app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  httpServer.listen(PORT, () => {
    console.log(`[INFO] SMART INTERACTION chay tai port ${PORT} (che do: ${store.mode})`);
  });
}

main().catch((e) => {
  console.error('[FATAL] Khong khoi dong duoc server:', e);
  process.exit(1);
});
