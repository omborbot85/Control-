const express = require("express");
const fs = require("fs");
const path = require("path");
const app = express();

// .env faylini oddiy usulda o'qish
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) { /* .env yo'q */ }

const PORT = 3000;
const DB_FILE = path.join(__dirname, "data.json");

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

/* ---------- Baza ---------- */
function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    const initial = { products: [], movements: [], counter: 0 };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  const db = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  if (typeof db.counter !== "number") db.counter = 0;
  return db;
}
function saveDB(db) {
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
function makeId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- EAN-13 ---------- */
function ean13Check(d12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}
function isValidEAN13(code) {
  return /^\d{13}$/.test(code) && ean13Check(code.slice(0, 12)) === Number(code[12]);
}
function generateBarcode(db) {
  let code;
  do {
    db.counter += 1;
    const d12 = "200" + String(db.counter).padStart(9, "0");
    code = d12 + ean13Check(d12);
  } while (db.products.some(p => p.barcode === code));
  return code;
}

const L = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"];
const G = ["0100111","0110011","0011011","0100001","0011101","0111001","0000101","0010001","0001001","0010111"];
const R = ["1110010","1100110","1101100","1000010","1011100","1001110","1010000","1000100","1001000","1110100"];
const PARITY = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"];

function ean13Bits(code) {
  const parity = PARITY[Number(code[0])];
  let bits = "101";
  for (let i = 0; i < 6; i++) bits += (parity[i] === "L" ? L : G)[Number(code[i + 1])];
  bits += "01010";
  for (let i = 0; i < 6; i++) bits += R[Number(code[i + 7])];
  bits += "101";
  return bits;
}

function ean13Svg(code) {
  const bits = ean13Bits(code);
  const m = 3, quiet = 11, barH = 110, w = (bits.length + quiet * 2) * m, h = barH + 26;
  let rects = "", i = 0;
  while (i < bits.length) {
    if (bits[i] === "1") {
      let j = i; while (j < bits.length && bits[j] === "1") j++;
      rects += `<rect x="${(i + quiet) * m}" y="0" width="${(j - i) * m}" height="${barH}"/>`;
      i = j;
    } else i++;
  }
  const t = (x, s) => `<text x="${x}" y="${barH + 20}" font-family="monospace" font-size="20" text-anchor="middle">${s}</text>`;
  const text =
    t((quiet - 6) * m, code[0]) +
    t((quiet + 3 + 21) * m, code.slice(1, 7)) +
    t((quiet + 3 + 42 + 5 + 21) * m, code.slice(7));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">` +
    `<rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g>${text}</svg>`;
}

/* ---------- Global live bildirishnoma (Faqat matnli) ---------- */
global.notifyAdmins = async function(text) {
  const TOKEN = process.env.BOT_TOKEN;
  const ALLOWED = String(process.env.ALLOWED_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
  if (!TOKEN || !ALLOWED.length) return;

  for (const chatId of ALLOWED) {
    try {
      await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: text, parse_mode: "HTML" })
      });
    } catch (e) {
      console.error("[notify] Xatolik:", e.message);
    }
  }
};

/* ---------- Mahsulotlar API ---------- */
app.get("/api/products", (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  let list = loadDB().products;
  if (q) list = list.filter(p => p.name.toLowerCase().includes(q) || p.barcode.includes(q) || (p.location || "").toLowerCase().includes(q));
  res.json(list);
});

app.get("/api/products/by-barcode/:code", (req, res) => {
  const p = loadDB().products.find(x => x.barcode === req.params.code.trim());
  if (!p) return res.status(404).json({ error: "Bu kod bazada topilmadi." });
  res.json(p);
});

app.post("/api/barcode/generate", (req, res) => {
  const db = loadDB();
  const code = generateBarcode(db);
  saveDB(db);
  res.json({ barcode: code });
});

app.get("/api/barcode.svg", (req, res) => {
  let code = String(req.query.code || "").trim();
  if (/^\d{12}$/.test(code)) code = "0" + code;
  if (!isValidEAN13(code)) return res.status(400).send("Faqat EAN-13 / UPC-A.");
  res.type("image/svg+xml").send(ean13Svg(code));
});

app.get("/api/products/:id/barcode.svg", (req, res) => {
  const p = loadDB().products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).send("Topilmadi");
  let code = p.barcode;
  if (/^\d{12}$/.test(code)) code = "0" + code;
  if (!isValidEAN13(code)) return res.status(400).send("Rasm faqat EAN-13 / UPC-A kodlar uchun.");
  res.type("image/svg+xml").send(ean13Svg(code));
});

app.get("/label/:id", (req, res) => {
  const p = loadDB().products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).send("Mahsulot topilmadi");
  const copies = Math.min(100, Math.max(1, parseInt(req.query.n, 10) || 1));
  const one = `<div class="lbl"><div class="nm">${esc(p.name)}</div>
    <img src="/api/products/${esc(p.id)}/barcode.svg" alt="${esc(p.barcode)}">
    <div class="sm">${p.packageQty} dona/qadoq${p.location ? " • " + esc(p.location) : ""}</div></div>`;
  res.send(`<!doctype html><html lang="uz"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Yorliq – ${esc(p.name)}</title>
<style>body{font-family:sans-serif;margin:12px}.lbl{border:1px dashed #999;padding:8px;margin:0 0 8px;
width:280px;text-align:center;page-break-inside:avoid}.nm{font-weight:700;font-size:15px}.sm{font-size:12px;color:#444}
img{width:100%}button{padding:10px 18px;font-size:16px;margin-bottom:12px}@media print{button{display:none}.lbl{border:none}}</style></head>
<body><button onclick="print()">🖨 Chop etish</button>${one.repeat(copies)}</body></html>`);
});

app.post("/api/products", (req, res) => {
  const { name, barcode, packageQty, stock, location } = req.body;
  if (!name || !String(name).trim() || !Number.isInteger(Number(packageQty)) || Number(packageQty) < 1) {
    return res.status(400).json({ error: "Mahsulot nomi va qadoqdagi dona sonini to‘g‘ri kiriting." });
  }
  const db = loadDB();
  let code = String(barcode || "").trim();
  let generated = false;
  if (!code) { code = generateBarcode(db); generated = true; }
  else if (db.products.some(p => p.barcode === code)) {
    return res.status(409).json({ error: "Bu shtrix-kod avval ro‘yxatdan o‘tgan." });
  }
  const p = {
    id: makeId(), name: String(name).trim(), barcode: code, generated,
    packageQty: Number(packageQty), stock: Math.max(0, Math.floor(Number(stock) || 0)),
    location: String(location || "").trim(), createdAt: new Date().toISOString()
  };
  db.products.push(p); saveDB(db);

  if (global.notifyAdmins) {
    global.notifyAdmins(
      `Yangi tovar qo'shildi:\n` +
      `Nomi: ${esc(p.name)}\n` +
      `Boshlang'ich qoldiq: ${p.stock} ta\n` +
      `Joylashuvi: ${p.location ? esc(p.location) : "Ko'rsatilmagan"}`
    );
  }

  res.json({ ...p, barcodeImage: `/api/products/${p.id}/barcode.svg`, labelUrl: `/label/${p.id}` });
});

app.put("/api/products/:id", (req, res) => {
  const db = loadDB();
  const p = db.products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "Tovar topilmadi." });
  const { name, barcode, packageQty, stock, location } = req.body;

  const newName = name === undefined ? p.name : String(name).trim();
  const newQty = packageQty === undefined ? p.packageQty : Number(packageQty);
  if (!newName || !Number.isInteger(newQty) || newQty < 1) {
    return res.status(400).json({ error: "Mahsulot nomi va qadoqdagi dona sonini to‘g‘ri kiriting." });
  }
  let code = barcode === undefined ? p.barcode : String(barcode).trim();
  if (!code) code = p.barcode;
  if (code !== p.barcode && db.products.some(x => x.id !== p.id && x.barcode === code)) {
    return res.status(409).json({ error: "Bu shtrix-kod boshqa tovarga biriktirilgan." });
  }
  let newStock = p.stock;
  if (stock !== undefined && String(stock).trim() !== "") {
    newStock = Math.floor(Number(stock));
    if (!Number.isFinite(newStock) || newStock < 0) return res.status(400).json({ error: "Qoldiq 0 yoki undan katta bo‘lishi kerak." });
  }

  const diff = newStock - p.stock;
  if (diff !== 0) {
    db.movements.unshift({
      id: makeId(), productId: p.id, productName: newName, barcode: code,
      action: diff > 0 ? "IN" : "OUT", unit: "piece", packages: null, quantity: Math.abs(diff),
      before: p.stock, after: newStock, note: "Qoldiq qo‘lda tuzatildi", date: new Date().toISOString()
    });
    db.movements = db.movements.slice(0, 5000);

    if (global.notifyAdmins) {
      const sign = diff > 0 ? "+" : "−";
      global.notifyAdmins(
        `Qoldiq tuzatildi:\n` +
        `Tovar: ${esc(newName)}\n` +
        `O'zgarish: ${sign}${Math.abs(diff)} ta\n` +
        `Jami qoldiq: ${newStock} ta`
      );
    }
  }

  if (code !== p.barcode) p.generated = false;
  Object.assign(p, {
    name: newName, barcode: code, packageQty: newQty, stock: newStock,
    location: location === undefined ? p.location : String(location).trim()
  });
  saveDB(db);
  res.json(p);
});

app.delete("/api/products/:id", (req, res) => {
  const db = loadDB();
  const i = db.products.findIndex(x => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Tovar topilmadi." });
  const [p] = db.products.splice(i, 1);
  saveDB(db);
  res.json({ ok: true, deleted: p.name });
});

app.delete("/api/movements", (req, res) => {
  const db = loadDB();
  const removed = db.movements.length;
  db.movements = [];
  saveDB(db);
  res.json({ ok: true, removed });
});
app.delete("/api/movements/:id", (req, res) => {
  const db = loadDB();
  const i = db.movements.findIndex(x => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Yozuv topilmadi." });
  db.movements.splice(i, 1);
  saveDB(db);
  res.json({ ok: true });
});

function findFont() {
  const c = [
    path.join(__dirname, "fonts", "font.ttf"),
    path.join(__dirname, "fonts", "DejaVuSans.ttf"),
    "C:\\Windows\\Fonts\\arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/TTF/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/Library/Fonts/Arial.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf"
  ];
  return c.find(f => fs.existsSync(f)) || null;
}

app.get("/api/labels.pdf", (req, res) => {
  let PDFDocument;
  try { PDFDocument = require("pdfkit"); }
  catch (e) { return res.status(500).json({ error: "PDF uchun bir marta o‘rnating: npm i pdfkit" }); }

  let list = loadDB().products;
  const ids = String(req.query.ids || "").split(",").filter(Boolean);
  const q = String(req.query.q || "").trim().toLowerCase();
  if (ids.length) list = list.filter(p => ids.includes(p.id));
  else if (q) list = list.filter(p => p.name.toLowerCase().includes(q) || p.barcode.includes(q) || (p.location || "").toLowerCase().includes(q));
  if (!list.length) return res.status(404).json({ error: "Chop etish uchun tovar topilmadi." });
  list = [...list].sort((a, b) => a.name.localeCompare(b.name));

  const LAYOUTS = {
    2: { rows: 7,  fs: 9,   pad: 6, dig: 8,   info: true,  qz: 14, M: 18 },
    3: { rows: 8,  fs: 9,   pad: 6, dig: 8,   info: true,  qz: 14, M: 18 },
    4: { rows: 10, fs: 8,   pad: 6, dig: 8,   info: true,  qz: 14, M: 18 },
    5: { rows: 14, fs: 7,   pad: 3, dig: 6.5, info: false, qz: 12, M: 14 },
    6: { rows: 15, fs: 6.5, pad: 3, dig: 6,   info: false, qz: 12, M: 14 }
  };
  const cols = LAYOUTS[Number(req.query.cols)] ? Number(req.query.cols) : 5;
  const { rows, fs: fsName, pad, dig, info: showInfo, qz, M } = LAYOUTS[cols];
  const PW = 595.28, PH = 841.89, FOOT = 14;
  const cw = (PW - 2 * M) / cols, ch = (PH - 2 * M - FOOT) / rows, per = cols * rows;
  const pages = Math.ceil(list.length / per);
  const nameH = fsName * 2.4;

  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false, info: { Title: "Shtrix-kodlar" } });
  const chunks = [];
  doc.on("data", c => chunks.push(c));
  doc.on("end", () => {
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="shtrix-kodlar.pdf"' });
    res.send(Buffer.concat(chunks));
  });

  try {
    let nameFont = "Helvetica";
    const fontFile = findFont();
    if (fontFile) { try { doc.registerFont("U", fontFile); doc.font("U"); nameFont = "U"; } catch (e) { nameFont = "Helvetica"; } }
    const safe = s => nameFont === "U" ? String(s) : String(s).replace(/[ʻʼ‘’`´]/g, "'").replace(/[^\x20-\xFF]/g, "?");
    const date = new Date().toLocaleDateString("ru-RU");

    list.forEach((p, i) => {
      if (i % per === 0) doc.addPage();
      const k = i % per, x = M + (k % cols) * cw, y = M + Math.floor(k / cols) * ch;

      doc.save().lineWidth(0.4).strokeColor("#bbbbbb").dash(2, { space: 2 }).rect(x + 1, y + 1, cw - 2, ch - 2).stroke().undash().restore();

      doc.fillColor("#000").font(nameFont).fontSize(fsName)
        .text(safe(p.name), x + pad, y + pad, { width: cw - 2 * pad, height: nameH, align: "center", ellipsis: true });

      let code = p.barcode;
      if (/^\d{12}$/.test(code)) code = "0" + code;
      const top = y + pad + nameH + 2;
      const barH = Math.max(14, ch - (top - y) - (dig + 2) - (showInfo ? 12 : 0) - pad);
      if (isValidEAN13(code)) {
        const bits = ean13Bits(code);
        const m = Math.min(1.5, (cw - 2 * pad - qz) / 95);
        const bx = x + (cw - 95 * m) / 2;
        doc.fillColor("#000");
        for (let j = 0; j < bits.length;) {
          if (bits[j] === "1") {
            let e = j; while (e < bits.length && bits[e] === "1") e++;
            doc.rect(bx + j * m, top, (e - j) * m, barH).fill();
            j = e;
          } else j++;
        }
        const ty = top + barH + 1;
        doc.font("Helvetica").fontSize(dig);
        doc.text(code[0], bx - 9, ty, { width: 8, align: "right", lineBreak: false });
        doc.text(code.slice(1, 7), bx + 3 * m, ty, { width: 42 * m, align: "center", lineBreak: false });
        doc.text(code.slice(7), bx + 50 * m, ty, { width: 42 * m, align: "center", lineBreak: false });
      } else {
        doc.font("Helvetica").fontSize(11)
          .text(String(p.barcode), x + pad, top + barH / 2 - 6, { width: cw - 2 * pad, align: "center", lineBreak: false });
      }

      if (showInfo) {
        const info = `${p.packageQty} dona/qadoq` + (p.location ? " • " + p.location : "");
        doc.font(nameFont).fontSize(7).fillColor("#555")
          .text(safe(info), x + pad, y + ch - pad - 8, { width: cw - 2 * pad, align: "center", lineBreak: false, ellipsis: true });
      }

      if (k === per - 1 || i === list.length - 1) {
        doc.font("Helvetica").fontSize(7).fillColor("#888")
          .text(`Sahifa ${Math.floor(i / per) + 1}/${pages}  •  ${list.length} ta tovar  •  ${date}`, M, PH - 16, { width: PW - 2 * M, align: "right", lineBreak: false });
      }
    });
    doc.end();
  } catch (e) {
    res.status(500).json({ error: "PDF yaratib bo‘lmadi: " + e.message });
  }
});

/* ---------- ASOSIY API: Kirim / Chiqim (Live xabar bilan) ---------- */
app.post("/api/scan", (req, res) => {
  const { barcode, action, packages, pieces, note } = req.body;
  if (!barcode || !["IN", "OUT"].includes(action)) return res.status(400).json({ error: "Kod yoki amal noto‘g‘ri." });
  const db = loadDB();
  const p = db.products.find(x => x.barcode === String(barcode).trim());
  if (!p) return res.status(404).json({ error: "Bu kod bazada topilmadi. Avval mahsulotga kod biriktiring." });

  const byPiece = pieces !== undefined && pieces !== null && String(pieces).trim() !== "";
  let count = null, qty;
  if (byPiece) {
    qty = Math.floor(Number(pieces));
    if (!Number.isFinite(qty) || qty < 1) return res.status(400).json({ error: "Dona sonini to‘g‘ri kiriting." });
  } else {
    count = Math.max(1, Math.floor(Number(packages) || 1));
    qty = p.packageQty * count;
  }
  if (action === "OUT" && p.stock < qty) return res.status(400).json({ error: `Qoldiq yetarli emas. Hozir ${p.stock} dona bor, ${qty} dona so‘raldi.` });

  const before = p.stock;
  p.stock += action === "IN" ? qty : -qty;
  const unit = byPiece ? "piece" : "package";
  
  db.movements.unshift({
    id: makeId(), productId: p.id, productName: p.name, barcode: p.barcode,
    action, unit, packages: count, quantity: qty, before, after: p.stock,
    note: String(note || "").trim().slice(0, 200),
    date: new Date().toISOString()
  });
  db.movements = db.movements.slice(0, 5000);
  saveDB(db);

  // 🚀 LIVE XABAR: Serverda har bir kirim/chiqim bo'lganda faqat matnli bildirishnoma ketadi
  if (global.notifyAdmins) {
    const inn = action === "IN";
    const actionTitle = inn ? "Kirim qilindi" : "Chiqim qilindi";
    const sign = inn ? "+" : "−";
    const amountStr = `${qty} ta`;

    let liveMsg = 
      `Mahsulot: ${esc(p.name)}\n` +
      `Amal: ${actionTitle}\n` +
      `Soni: ${sign}${amountStr}\n` +
      `Qoldiq: ${p.stock} ta` +
      (note ? `\nIzoh: ${esc(note)}` : "");
    
    if (!inn && p.stock === 0) {
      liveMsg += `\n\nDiqqat: Tovar to'liq tugadi!`;
    }

    global.notifyAdmins(liveMsg);
  }

  res.json({ product: p, action, unit, packages: count, quantity: qty, before, after: p.stock });
});

app.get("/api/movements", (req, res) => {
  const n = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
  res.json(loadDB().movements.slice(0, n));
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Telefon ombor ilovasi ishga tushdi: http://127.0.0.1:${PORT}`);
});

const KEY_FILE = path.join(__dirname, "key.pem");
const CERT_FILE = path.join(__dirname, "cert.pem");
if (fs.existsSync(KEY_FILE) && fs.existsSync(CERT_FILE)) {
  require("https")
    .createServer({ key: fs.readFileSync(KEY_FILE), cert: fs.readFileSync(CERT_FILE) }, app)
    .listen(3443, "0.0.0.0", () => console.log("HTTPS (kamera uchun): https://<kompyuter-IP>:3443"));
}

/* ======================================================================
 * TELEGRAM BOT (Tugmalarsiz, faqat toza matnli live xabar beruvchi rejim)
 * ====================================================================== */
function startTelegramBot() {
  "use strict";

  const TOKEN = process.env.BOT_TOKEN;
  if (!TOKEN) { console.log("[bot] BOT_TOKEN berilmagan — Telegram boti o‘chiq."); return; }

  const ALLOWED = new Set(String(process.env.ALLOWED_IDS || "").split(",").map(s => s.trim()).filter(Boolean));
  const TG = process.env.TG_API || "https://api.telegram.org";

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const esc = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

  async function tg(method, body) {
    const r = await fetch(`${TG}/bot${TOKEN}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {})
    });
    const d = await r.json().catch(() => ({ ok: false, description: "noto‘g‘ri javob" }));
    if (!d.ok) throw new Error(`${method}: ${d.description}`);
    return d.result;
  }
  const send = (chat, text) => tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true });

  async function onMessage(m) {
    const chat = m.chat.id, user = m.from;
    if (!ALLOWED.has(String(user.id))) {
      return send(chat, `Ruxsat yo‘q.\nSizning Telegram ID: ${user.id}`);
    }
    const text = (m.text || "").trim();
    if (text === "/start" || text === "/help") {
      return send(chat, 
        `Ombor Live Monitor Boti\n\n` +
        `Bu bot faqatgina serverdagi o'zgarishlarni (kirim/chiqim) sizga real vaqt rejimida toza va tushunarli matn ko'rinishida xabar qilib turadi.`
      );
    }
  }

  async function handle(u) {
    try {
      if (u.message) await onMessage(u.message);
    } catch (e) {
      console.error("[bot] xato:", e.message);
    }
  }

  (async function main() {
    try {
      const me = await tg("getMe");
      await tg("deleteWebhook").catch(() => {});
      console.log(`[bot] Toza Matnli Live Monitor Boti ishga tushdi: @${me.username}`);
    } catch (e) { console.error("[bot] Telegramga ulanib bo‘lmadi:", e.message); }
    let offset = 0;
    for (;;) {
      try {
        const ups = await tg("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] });
        for (const u of ups) { offset = u.update_id + 1; await handle(u); }
      } catch (e) {
        console.error("[bot] so‘rov xatosi:", e.message);
        await sleep(3000);
      }
    }
  })();
}
startTelegramBot();
