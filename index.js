const express = require("express");
const fs = require("fs");
const path = require("path");
const app = express();

try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) { /* .env yo'q */ }

const PORT = parseInt(process.env.PORT, 10) || 3000;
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
  let db;
  try { db = JSON.parse(fs.readFileSync(DB_FILE, "utf8")); }
  catch (e) { throw new Error("data.json o‘qib bo‘lmadi yoki buzilgan."); }
  if (!db || typeof db !== "object" || Array.isArray(db)) db = {};
  if (!Array.isArray(db.products)) db.products = [];
  if (!Array.isArray(db.movements)) db.movements = [];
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

/* ---------- EAN-13 va Telegram Bildirishnomalar ---------- */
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

const LOW_STOCK = Number.isFinite(parseInt(process.env.LOW_STOCK, 10)) ? Math.max(0, parseInt(process.env.LOW_STOCK, 10)) : 10;
const TG_BASE = process.env.TG_API || "https://api.telegram.org";
const LINE = "━━━━━━━━━━━━━━";
const hx = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const nf = n => Number(n).toLocaleString("ru-RU");

function level(n) {
  if (n <= 0) return { e: "⚫", t: "Tugadi" };
  if (n <= LOW_STOCK) return { e: "🔴", t: "Juda kam" };
  if (n <= LOW_STOCK * 3) return { e: "🟡", t: "Kam" };
  return { e: "🟢", t: "Yetarli" };
}

const TG_TIMEOUT = 20000;
async function tgCall(method, body) {
  const token = process.env.BOT_TOKEN;
  if (!token) return null;
  let r;
  try {
    r = await fetch(`${TG_BASE}/bot${token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(TG_TIMEOUT)
    });
  } catch (e) { return null; }
  const d = await r.json().catch(() => ({ ok: false }));
  if (!d.ok) return null;
  return d.result;
}
async function sendText(chat, text) {
  const body = { chat_id: chat, text: String(text).slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true };
  try { return await tgCall("sendMessage", body); } catch (e) {}
}
const adminIds = () => String(process.env.ALLOWED_IDS || "").split(",").map(x => x.trim()).filter(Boolean);

let _nq = Promise.resolve();
function notify(text) {
  if (!process.env.BOT_TOKEN) return _nq;
  _nq = _nq.then(async () => {
    for (const id of adminIds()) {
      await sendText(id, text);
    }
  }).catch(() => {});
  return _nq;
}
function tryNotify(build) {
  try { const msg = build(); if (msg) notify(msg); } catch (e) {}
}

const clip = (x, n) => { x = String(x); return x.length > n ? x.slice(0, n - 1) + "…" : x; };
const badge = n => { const l = level(n); return l.e === "🟢" ? "" : " " + l.e + (n <= 0 ? "🚨" : ""); };

function msgMove(p, r, note) {
  const inn = r.action === "IN";
  return `${inn ? "🟢" : "🔴"} <b>${inn ? "+" : "−"}${nf(r.quantity)}</b> ${hx(clip(p.name, 28))} ▸ ${nf(r.before)}➜<b>${nf(r.after)}</b>${badge(r.after)}` +
    (note ? ` 💬${hx(clip(note, 18))}` : "");
}
function msgNewProduct(p) {
  return `🆕 <b>${hx(clip(p.name, 28))}</b> · ${nf(p.stock)} dona${p.location ? ` · 📍${hx(clip(p.location, 12))}` : ""}${badge(p.stock)}`;
}
const msgDeleted = p => `🗑 <b>${hx(clip(p.name, 28))}</b> o‘chirildi · ${nf(p.stock)} dona edi`;

const helpText = `👋 <b>OMBOR BOTI</b>\n\n` +
  `📲 Har bir amal shu yerga avtomatik keladi:\n` +
  `🟢 kirim · 🔴 chiqim · 🟡 tuzatish · 🆕 yangi tovar · 🗑 o'chirildi\n` +
  `⚠️ Qoldiq ${LOW_STOCK} dona va undan kam bo'lsa – ogohlantirish\n\n` +
  `<b>Buyruqlar:</b>\n` +
  `/qoldiq — barcha modellar qoldig'i\n` +
  `/kam — kam qolgan tovarlar\n` +
  `/jurnal — oxirgi harakatlar\n` +
  `/hisobot — bugungi hisobot`;

/* ---------- Telegram Polling ---------- */
async function handleTelegramUpdates() {
  const token = process.env.BOT_TOKEN;
  if (!token) return;
  let offset = 0;
  while (true) {
    try {
      const r = await fetch(`${TG_BASE}/bot${token}/getUpdates?offset=${offset}&timeout=30`, {
        signal: AbortSignal.timeout(35000)
      });
      const d = await r.json().catch(() => ({ ok: false }));
      if (d.ok && Array.isArray(d.result)) {
        for (const upd of d.result) {
          offset = upd.update_id + 1;
          if (upd.message && upd.message.text) {
            const chat = upd.message.chat.id;
            const text = upd.message.text.trim();
            const parts = text.split(" ");
            const cmd = parts[0].toLowerCase();
            const db = loadDB();

            if (cmd === "/start" || cmd === "/help") {
              await sendText(chat, helpText);
            } else if (cmd === "/qoldiq") {
              if (!db.products.length) await sendText(chat, "📦 Omborda tovarlar yo'q.");
              else {
                let s = `📋 <b>BARCHA TOVARLAR QOLDIG'I:</b>\n${LINE}\n`;
                db.products.forEach(p => {
                  const l = level(p.stock);
                  s += `${l.e} <b>${hx(p.name)}</b> — <b>${nf(p.stock)}</b> dona\n`;
                });
                await sendText(chat, s);
              }
            } else if (cmd === "/kam") {
              const low = db.products.filter(p => p.stock <= LOW_STOCK);
              if (!low.length) await sendText(chat, `✅ Kam qolgan tovarlar yo'q.`);
              else {
                let s = `⚠️ <b>KAM QOLGAN TOVARLAR:</b>\n${LINE}\n`;
                low.forEach(p => { s += `🔴 <b>${hx(p.name)}</b> — <b>${nf(p.stock)}</b> dona\n`; });
                await sendText(chat, s);
              }
            } else if (cmd === "/jurnal") {
              const movs = db.movements.slice(0, 10);
              if (!movs.length) await sendText(chat, "🧾 Jurnal bo'sh.");
              else {
                let s = `🧾 <b>OXIRGI HARAKATLAR:</b>\n${LINE}\n`;
                movs.forEach(x => {
                  const inn = x.action === "IN";
                  s += `${inn ? "🟢" : "🔴"} <b>${inn ? "+" : "−"}${nf(x.quantity)}</b> ${hx(x.productName)} (${x.before}➔${x.after})\n`;
                });
                await sendText(chat, s);
              }
            } else if (cmd === "/hisobot") {
              const tTypes = db.products.length;
              const tStock = db.products.reduce((acc, p) => acc + p.stock, 0);
              let s = `📊 <b>KUNLIK HISOBOT</b>\n${LINE}\n📦 Tovar turlari: ${tTypes} xil\n🔢 Jami qoldiq: ${nf(tStock)} dona`;
              await sendText(chat, s);
            }
          }
        }
      }
    } catch (e) {
      await new Promise(res => setTimeout(res, 5000));
    }
  }
}

/* ---------- PDF generatsiya ---------- */
function findFont() {
  const c = [
    path.join(__dirname, "fonts", "DejaVuSans.ttf"),
    "C:\\Windows\\Fonts\\arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/TTF/DejaVuSans.ttf",
    "/Library/Fonts/Arial.ttf"
  ];
  return c.find(f => fs.existsSync(f)) || null;
}

app.get("/api/labels.pdf", (req, res) => {
  let PDFDocument;
  try { PDFDocument = require("pdfkit"); }
  catch (e) { return res.status(500).json({ error: "PDF kutubxonasi yo'q" }); }

  let list = loadDB().products;
  const ids = String(req.query.ids || "").split(",").filter(Boolean);
  const q = String(req.query.q || "").trim().toLowerCase();
  if (ids.length) list = list.filter(p => ids.includes(p.id));
  else if (q) list = list.filter(p => p.name.toLowerCase().includes(q) || p.barcode.includes(q) || (p.location || "").toLowerCase().includes(q));
  if (!list.length) return res.status(404).json({ error: "Tovar topilmadi" });
  list = [...list].sort((a, b) => a.name.localeCompare(b.name, "uz"));

  const LAYOUTS = {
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

  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false });
  const chunks = [];
  doc.on("data", c => chunks.push(c));
  doc.on("end", () => {
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": 'inline; filename="shtrix-kodlar.pdf"' });
    res.send(Buffer.concat(chunks));
  });

  try {
    let nameFont = "Helvetica";
    const fontFile = findFont();
    if (fontFile) { try { doc.registerFont("U", fontFile); doc.font("U"); nameFont = "U"; } catch (e) {} }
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
    res.status(500).json({ error: "PDF xatosi: " + e.message });
  }
});

/* ---------- API CRUD ---------- */
app.get("/api/products", (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  let list = loadDB().products;
  if (q) list = list.filter(p => p.name.toLowerCase().includes(q) || p.barcode.includes(q) || (p.location || "").toLowerCase().includes(q));
  res.json(list);
});

app.get("/api/products/by-barcode/:code", (req, res) => {
  const p = loadDB().products.find(x => x.barcode === req.params.code.trim());
  if (!p) return res.status(404).json({ error: "Topilmadi" });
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
  if (!isValidEAN13(code)) return res.status(400).send("EAN-13 xato");
  res.type("image/svg+xml").send(ean13Svg(code));
});

app.get("/api/products/:id/barcode.svg", (req, res) => {
  const p = loadDB().products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).send("Topilmadi");
  let code = p.barcode;
  if (/^\d{12}$/.test(code)) code = "0" + code;
  res.type("image/svg+xml").send(ean13Svg(code));
});

app.post("/api/products", (req, res) => {
  const { name, barcode, packageQty, stock, location, weightPerPiece } = req.body || {};
  if (!name || !String(name).trim() || !Number.isInteger(Number(packageQty)) || Number(packageQty) < 1) {
    return res.status(400).json({ error: "Ma'lumotlar xato" });
  }
  const db = loadDB();
  let code = String(barcode || "").trim();
  if (!code) { code = generateBarcode(db); }
  else if (db.products.some(p => p.barcode === code)) {
    return res.status(409).json({ error: "Shtrix-kod band" });
  }
  const p = {
    id: makeId(), name: String(name).trim().slice(0, 200), barcode: code,
    packageQty: Number(packageQty), stock: Math.max(0, Math.floor(Number(stock) || 0)),
    location: String(location || "").trim().slice(0, 100),
    weightPerPiece: Number(weightPerPiece) > 0 ? Number(weightPerPiece) : 0,
    createdAt: new Date().toISOString()
  };
  db.products.push(p); saveDB(db);
  tryNotify(() => msgNewProduct(p));
  res.json(p);
});

app.put("/api/products/:id", (req, res) => {
  const { name, packageQty, location, weightPerPiece } = req.body || {};
  const db = loadDB();
  const p = db.products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "Topilmadi" });

  if (name !== undefined) p.name = String(name).trim();
  if (packageQty !== undefined) p.packageQty = Math.max(1, Number(packageQty) || 1);
  if (location !== undefined) p.location = String(location).trim();
  if (weightPerPiece !== undefined) p.weightPerPiece = Math.max(0, Number(weightPerPiece) || 0);

  saveDB(db);
  res.json(p);
});

/* Inventarizatsiya (Soni to'g'ridan-to'g'ri o'zgartirish) */
app.post("/api/products/:id/inventory", (req, res) => {
  const { newStock } = req.body || {};
  const stockVal = parseInt(newStock);
  if (isNaN(stockVal) || stockVal < 0) return res.status(400).json({ error: "Miqdor xato" });

  const db = loadDB();
  const p = db.products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "Topilmadi" });

  const before = p.stock;
  const diff = stockVal - before;
  p.stock = stockVal;

  db.movements.unshift({
    id: makeId(), productId: p.id, productName: p.name, barcode: p.barcode,
    action: diff >= 0 ? "IN" : "OUT", unit: "piece", quantity: Math.abs(diff),
    before, after: p.stock, note: "Inventarizatsiya (Tuzatish)",
    date: new Date().toISOString()
  });
  db.movements = db.movements.slice(0, 5000);
  saveDB(db);

  tryNotify(() => msgMove(p, { action: diff >= 0 ? "IN" : "OUT", quantity: Math.abs(diff), before, after: p.stock }, "Inventarizatsiya"));
  res.json({ product: p, before, after: p.stock });
});

app.delete("/api/products/:id", (req, res) => {
  const db = loadDB();
  const idx = db.products.findIndex(x => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: "Topilmadi" });
  const [removed] = db.products.splice(idx, 1);
  saveDB(db);
  tryNotify(() => msgDeleted(removed));
  res.json({ ok: true });
});

app.post("/api/scan", (req, res) => {
  const { barcode, action, packages, pieces, grams, note } = req.body || {};
  if (!barcode || !["IN", "OUT"].includes(action)) return res.status(400).json({ error: "Amal xato" });
  const db = loadDB();
  const p = db.products.find(x => x.barcode === String(barcode).trim());
  if (!p) return res.status(404).json({ error: "Topilmadi" });

  let qty = 0;
  let unitType = "package";

  if (grams !== undefined && grams !== null && String(grams).trim() !== "") {
    const g = Number(grams);
    if (!Number.isFinite(g) || g <= 0) return res.status(400).json({ error: "Gramm xato" });
    if (!p.weightPerPiece || p.weightPerPiece <= 0) {
      return res.status(400).json({ error: `«${p.name}» uchun 1 dona og‘irligi kiritilmagan!` });
    }
    qty = Math.round(g / p.weightPerPiece);
    unitType = "grams";
  } else if (pieces !== undefined && pieces !== null && String(pieces).trim() !== "") {
    qty = Math.floor(Number(pieces));
    unitType = "piece";
  } else {
    const count = Math.max(1, Math.floor(Number(packages) || 1));
    qty = p.packageQty * count;
    unitType = "package";
  }

  if (action === "OUT" && p.stock < qty) return res.status(400).json({ error: `Qoldiq yetarli emas. Bor: ${p.stock}` });

  const before = p.stock;
  p.stock += action === "IN" ? qty : -qty;
  
  db.movements.unshift({
    id: makeId(), productId: p.id, productName: p.name, barcode: p.barcode,
    action, unit: unitType, quantity: qty, before, after: p.stock,
    note: String(note || "").trim().slice(0, 200),
    date: new Date().toISOString()
  });
  db.movements = db.movements.slice(0, 5000);
  saveDB(db);
  tryNotify(() => msgMove(p, { action, unit: unitType, quantity: qty, before, after: p.stock }, String(note || "").trim()));
  res.json({ product: p, action, unit: unitType, quantity: qty, before, after: p.stock });
});

app.get("/api/movements", (req, res) => {
  res.json(loadDB().movements.slice(0, 100));
});

app.delete("/api/movements", (req, res) => {
  const db = loadDB();
  db.movements = [];
  saveDB(db);
  res.json({ ok: true });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server ishga tushdi: http://127.0.0.1:${PORT}`);
  handleTelegramUpdates();
});
