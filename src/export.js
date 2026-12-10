// src/export.js — Xuat Excel ket qua + diem danh cho admin.
// Dung chung du lieu tu store (listQuestions / listResponses / listAttendance)
// nen chay duoc ca che do bo nho (memory) lan MongoDB.

const ExcelJS = require('exceljs');

const QTYPE_LABEL = {
  single: 'Trac nghiem 1 dap an',
  multiple: 'Trac nghiem nhieu dap an',
  scale: 'Thang diem 1-5',
  text: 'Tu luan ngan',
};

function pct(count, total) {
  if (!total) return 0;
  return Math.round((count / total) * 1000) / 10; // lam tron 1 chu so thap phan
}

function fmtAvg(nums) {
  if (!nums.length) return null;
  const avg = nums.reduce((s, n) => s + n, 0) / nums.length;
  return Math.round(avg * 100) / 100;
}

// activity, questions, responses, attendance: doi tuong tu store (da chuan hoa id).
// Tra ve Buffer cua file .xlsx.
async function buildExportWorkbook({ activity, questions, responses, attendance }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SMART INTERACTION';
  wb.created = new Date();

  // ---------------------------------------------------------------- Sheet 1: Ket qua
  const ws = wb.addWorksheet('Ket qua');
  const participants = new Set(responses.map((r) => r.sessionId)).size;

  ws.addRow(['Hoat dong', activity.title]);
  ws.addRow(['Ma tham gia', activity.code]);
  ws.addRow(['Loai', activity.type]);
  ws.addRow(['Trang thai', activity.status]);
  ws.addRow(['So nguoi tham gia', participants]);
  ws.addRow(['Tong luot tra loi', responses.length]);
  ws.addRow([]);
  const header = ws.addRow(['Cau hoi', 'Loai cau', 'Dap an / Noi dung', 'So luot chon', 'Ti le (%)', 'Diem trung binh']);
  header.font = { bold: true };

  for (const q of questions) {
    const mine = responses.filter((r) => r.questionId === q.id);
    const label = QTYPE_LABEL[q.qtype] || q.qtype;

    if (q.qtype === 'single' || q.qtype === 'multiple') {
      const options = q.options || [];
      options.forEach((opt, i) => {
        const count = mine.filter((r) => {
          if (q.qtype === 'single') return r.answer === i;
          return Array.isArray(r.answer) && r.answer.includes(i);
        }).length;
        const isCorrect = q.qtype === 'single'
          ? q.correct === i
          : Array.isArray(q.correct) && q.correct.includes(i);
        ws.addRow([
          q.content, label,
          isCorrect ? `${opt} (dap an dung)` : opt,
          count, pct(count, mine.length), '',
        ]);
      });
      const correctCount = mine.filter((r) => (r.score || 0) > 0).length;
      ws.addRow([q.content, label, 'So nguoi tra loi dung', correctCount, pct(correctCount, mine.length), '']);
    } else if (q.qtype === 'scale') {
      for (let v = 1; v <= 5; v++) {
        const count = mine.filter((r) => Number(r.answer) === v).length;
        ws.addRow([q.content, label, `Muc ${v}`, count, pct(count, mine.length), '']);
      }
      const nums = mine.map((r) => Number(r.answer)).filter((n) => !Number.isNaN(n));
      const avg = fmtAvg(nums);
      ws.addRow([q.content, label, 'Diem trung binh', '', '', avg === null ? 'Chua co du lieu' : avg]);
    } else if (q.qtype === 'text') {
      if (!mine.length) {
        ws.addRow([q.content, label, 'Chua co cau tra loi', '', '', '']);
      } else {
        for (const r of mine) {
          ws.addRow([q.content, label, String(r.answer ?? ''), '', '', '']);
        }
      }
    }
    // Dong "da tra loi" rieng cho cau khong co dong nao o tren (phong khi qtype la)
    if (q.qtype !== 'single' && q.qtype !== 'multiple' && q.qtype !== 'scale' && q.qtype !== 'text') {
      ws.addRow([q.content, label, 'So nguoi da tra loi', mine.length, '', '']);
    }
  }

  ws.columns = [
    { width: 55 }, { width: 24 }, { width: 45 },
    { width: 14 }, { width: 12 }, { width: 16 },
  ];

  // ---------------------------------------------------------------- Sheet 2: Diem danh
  const ws2 = wb.addWorksheet('Diem danh');
  ws2.addRow(['Hoat dong', activity.title]);
  ws2.addRow(['Ma tham gia', activity.code]);
  ws2.addRow(['Tong so luot diem danh', attendance.length]);
  ws2.addRow([]);
  const h2 = ws2.addRow(['STT', 'Ten', 'Thoi gian diem danh']);
  h2.font = { bold: true };
  attendance.forEach((a, i) => {
    const row = ws2.addRow([i + 1, a.name, a.createdAt ? new Date(a.createdAt) : '']);
    row.getCell(3).numFmt = 'dd/mm/yyyy hh:mm:ss';
  });
  ws2.columns = [{ width: 8 }, { width: 35 }, { width: 24 }];

  return wb.xlsx.writeBuffer();
}

module.exports = { buildExportWorkbook };
