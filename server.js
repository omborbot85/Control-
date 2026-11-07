const express = require("express");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const app = express();

// .env faylini o'qish
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) { /* .env yo'q */ }

const PORT = parseInt(process.env.PORT, 10) || 3000;

// PostgreSQL ulanishi (Render'dagi DATABASE_URL avtomatik olinadi)
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes("render.com") ? { rejectUnauthorized: false } : false
});

// Ma'lumotlar bazasi jadvallarini yaratish (agar mavjud bo'lmasa)
async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id VARCHAR(64) PRIMARY KEY,
      name TEXT NOT NULL,
      barcode VARCHAR(64) UNIQUE NOT NULL,
      generated BOOLEAN DEFAULT FALSE,
      package_qty INT NOT NULL,
      stock INT NOT NULL DEFAULT 0,
      location TEXT,
      weight_per_piece REAL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS movements (
      id VARCHAR(64) PRIMARY KEY,
      product_id VARCHAR(64),
      product_name TEXT,
      barcode VARCHAR(64),
      action VARCHAR(10),
      unit VARCHAR(20),
      packages INT,
      grams REAL,
      quantity INT,
      before_stock INT,
      after_stock INT,
      note TEXT,
      date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS app_config (
      key TEXT PRIMARY KEY,
      val TEXT
    );
  `);
  // Hisobot kuni uchun yozuvni tekshirish
  await pool.query(`INSERT INTO app_config (key, val) VALUES ('lastReportDay', '') ON CONFLICT (key) DO NOTHING;`);
}
initDB().catch(err => console.error("Baza yaratishda xato:", err));

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const MAX_QTY = 1e9;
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

async function generateBarcode(client) {
  // Counter'ni bazadan olish yoki yaratish
  let res = await client.query("SELECT val FROM app_config WHERE key = 'counter'");
  let counter = res.rows.length ? parseInt(res.rows[0].val, 10) || 0 : 0;
  let code;
  while (true) {
    counter += 1;
    const d12 = "200" + String(counter).padStart(9, "0");
    code = d12 + ean13Check(d12);
    const check = await client.query("SELECT id FROM products WHERE barcode = $1", [code]);
    if (check.rows.length === 0) break;
  }
  await client.query("INSERT INTO app_config (key, val) VALUES ('counter', $1) ON CONFLICT (key) DO UPDATE SET val = $1", [String(counter)]);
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

/* ---------- Telegram va Xabarlar ---------- */
let BOT_TZ = process.env.BOT_TZ || "Asia/Tashkent";
const LOW_STOCK = Number.isFinite(parseInt(process.env.LOW_STOCK, 10)) ? Math.max(0, parseInt(process.env.LOW_STOCK, 10)) : 10;
const TG_BASE = process.env.TG_API || "https://api.telegram.org";
const LINE = "━━━━━━━━━━━━━━";
const hx = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const nf = n => Number(n).toLocaleString("ru-RU");
const hhmm = d => new Date(d || Date.now()).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: BOT_TZ });
const ddmm = d => new Date(d || Date.now()).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: BOT_TZ });
const ddmmyyyy = d => new Date(d || Date.now()).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: BOT_TZ });
const dayKey = d => new Date(d || Date.now()).toLocaleDateString("en-CA", { timeZone: BOT_TZ });

function level(n) {
  if (n <= 0) return { e: "⚫", t: "Tugadi" };
  if (n <= LOW_STOCK) return { e: "🔴", t: "Juda kam" };
  if (n <= LOW_STOCK * 3) return { e: "🟡", t: "Kam" };
  return { e: "🟢", t: "Yetarli" };
}

const TG_TIMEOUT = Math.max(1000, parseInt(process.env.TG_TIMEOUT_MS, 10) || 20000);
async function tgCall(method, body, timeoutMs) {
  const token = process.env.BOT_TOKEN;
  if (!token) return null;
  let r;
  try {
    r = await fetch(`${TG_BASE}/bot${token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs || TG_TIMEOUT)
    });
  } catch (e) {
    const timedOut = e && (e.name === "TimeoutError" || e.name === "AbortError");
    const err = new Error(`${method}: ` + (timedOut ? "javob kelmadi" : `tarmoq xatosi`));
    err.network = true; throw err;
  }
  const d = await r.json().catch(() => ({ ok: false, description: "noto‘g‘ri javob" }));
  if (!d.ok) {
    const err = new Error(`${method}: ${d.description}`);
    err.code = d.error_code || r.status;
    throw err;
  }
  return d.result;
}
const stripTags = t => String(t).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
async function sendText(chat, text, extra) {
  const body = { chat_id: chat, text: String(text).slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true, ...extra };
  try { return await tgCall("sendMessage", body); }
  catch (e) {
    if (e.code === 400 && /parse entities/i.test(e.message)) { delete body.parse_mode; body.text = stripTags(text).slice(0, 4000); return tgCall("sendMessage", body); }
    throw e;
  }
}
const adminIds = () => String(process.env.ALLOWED_IDS || "").split(",").map(x => x.trim()).filter(Boolean);

let _nq = Promise.resolve();
function notify(text, extra) {
  if (!process.env.BOT_TOKEN || typeof fetch !== "function") return _nq;
  _nq = _nq.then(async () => {
    for (const id of adminIds()) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try { await sendText(id, text, extra); break; }
        catch (e) {
          const again = attempt < 3 && (e.network || e.code === 429 || e.code >= 500);
          if (!again) break;
          await new Promise(r => setTimeout(r, 1500));
        }
      }
    }
  }).catch(e => console.error("[notify] xato:", e && e.message));
  return _nq;
}
global.notifyAdmins = notify;

const BATCH_MS = Number.isFinite(parseInt(process.env.BATCH_MS, 10)) ? Math.max(0, parseInt(process.env.BATCH_MS, 10)) : 2000;
let _buf = [], _timer = null;
function flushLines() {
  if (_timer) { clearTimeout(_timer); _timer = null; }
  const lines = _buf.splice(0);
  while (lines.length) notify(lines.splice(0, 25).join("\n"));
}
function tryNotify(build) { try { notifyLine(build()); } catch (e) {} }
function notifyLine(line) {
  if (!process.env.BOT_TOKEN || !line) return;
  _buf.push(line);
  if (!BATCH_MS || _buf.length >= 25) return flushLines();
  if (!_timer) _timer = setTimeout(flushLines, BATCH_MS);
}

const clip = (x, n) => { x = String(x); return x.length > n ? x.slice(0, n - 1) + "…" : x; };
const badge = n => { const l = level(n); return l.e === "🟢" ? "" : " " + l.e + (n <= 0 ? "🚨" : ""); };

function msgMove(p, r, note) {
  const inn = r.action === "IN";
  return `${inn ? "🟢" : "🔴"} <b>${inn ? "+" : "−"}${nf(r.quantity)}</b> ${hx(clip(p.name, 28))} ▸ ${nf(r.before)}➜<b>${nf(r.after)}</b>${badge(r.after)}` +
    (note ? ` 💬${hx(clip(note, 18))}` : "");
}
function msgAdjust(p, before, after) {
  const d = after - before;
  return `🟡 <b>${d > 0 ? "+" : "−"}${nf(Math.abs(d))}</b> ${hx(clip(p.name, 28))} ▸ ${nf(before)}➜<b>${nf(after)}</b>${badge(after)} ✏️`;
}
function msgNewProduct(p) {
  return `🆕 <b>${hx(clip(p.name, 28))}</b> · ${nf(p.stock)} dona${p.location ? ` · 📍${hx(clip(p.location, 12))}` : ""}${badge(p.stock)}`;
}
function msgEdit(o, n) {
  const ch = [];
  if (o.name !== n.name) ch.push("nomi");
  if (o.barcode !== n.barcode) ch.push("kod");
  if (o.packageQty !== n.packageQty) ch.push(`qadoq ${n.packageQty}`);
  return ch.length ? `✏️ <b>${hx(clip(n.name, 24))}</b> · ${ch.join(", ")}` : null;
}
const msgDeleted = p => `🗑 <b>${hx(clip(p.name, 28))}</b> o‘chirildi · ${nf(p.stock)} dona edi`;
const msgLogCleared = n => `🧹 Jurnal tozalandi · ${nf(n)} yozuv`;

function stockLine(p, w, withLoc) {
  return `${level(p.stock).e} <code>${nf(p.stock).padStart(w)}</code> ${hx(clip(p.name, withLoc ? 22 : 30))}${withLoc && p.location ? ` 📍${hx(clip(p.location, 8))}` : ""}`;
}
function stockMessages(list, title) {
  const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name, "uz"));
  const total = sorted.reduce((x, p) => x + p.stock, 0);
  const w = Math.max(1, ...sorted.map(p => nf(p.stock).length));
  const withLoc = sorted.length <= 15;
  const msgs = []; let cur = `📦 <b>${title}</b> · ${nf(sorted.length)} model · jami <b>${nf(total)}</b> dona\n${LINE}`;
  for (const p of sorted) {
    const ln = stockLine(p, w, withLoc);
    if ((cur + "\n" + ln).length > 3800) { msgs.push(cur); cur = ln; } else cur += "\n" + ln;
  }
  msgs.push(cur + `\n${LINE}\n🟢 yetarli · 🟡 kam · 🔴 juda kam · ⚫ tugadi`);
  return msgs;
}

function parseWeight(v) {
  if (v === undefined || v === null || String(v).trim() === "") return 0;
  const w = Number(String(v).replace(",", "."));
  return Number.isFinite(w) && w >= 0 && w <= 1e6 ? Math.round(w * 1000) / 1000 : NaN;
}
const BAD_WEIGHT = { error: "1 dona og‘irligi noto‘g‘ri." };

/* ---------- API Endpoints (PostgreSQL) ---------- */
app.get("/api/products", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim().toLowerCase();
    let queryStr = "SELECT id, name, barcode, generated, package_qty AS \"packageQty\", stock, location, weight_per_piece AS \"weightPerPiece\", created_at AS \"createdAt\" FROM products";
    let values = [];
    if (q) {
      queryStr += " WHERE LOWER(name) LIKE $1 OR barcode LIKE $1 OR LOWER(location) LIKE $1";
      values.push(`%${q}%`);
    }
    queryStr += " ORDER BY name ASC";
    const result = await pool.query(queryStr, values);
    res.json(result.rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/api/products/by-barcode/:code", async (req, res) => {
  try {
    const result = await pool.query("SELECT id, name, barcode, generated, package_qty AS \"packageQty\", stock, location, weight_per_piece AS \"weightPerPiece\", created_at AS \"createdAt\" FROM products WHERE barcode = $1", [req.params.code.trim()]);
    if (!result.rows.length) return res.status(404).json({ error: "Bu kod bazada topilmadi." });
    res.json(result.rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/barcode/generate", async (req, res) => {
  const client = await pool.connect();
  try {
    const code = await generateBarcode(client);
    res.json({ barcode: code });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.get("/api/barcode.svg", (req, res) => {
  let code = String(req.query.code || "").trim();
  if (/^\d{12}$/.test(code)) code = "0" + code;
  if (!isValidEAN13(code)) return res.status(400).send("Faqat EAN-13 / UPC-A.");
  res.type("image/svg+xml").send(ean13Svg(code));
});

app.get("/api/products/:id/barcode.svg", async (req, res) => {
  try {
    const result = await pool.query("SELECT barcode FROM products WHERE id = $1", [req.params.id]);
    if (!result.rows.length) return res.status(404).send("Topilmadi");
    let code = result.rows[0].barcode;
    if (/^\d{12}$/.test(code)) code = "0" + code;
    if (!isValidEAN13(code)) return res.status(400).send("Rasm faqat EAN-13 uchun.");
    res.type("image/svg+xml").send(ean13Svg(code));
  } catch (e) {
    res.status(500).send(e.message);
  }
});

app.get("/label/:id", async (req, res) => {
  try {
    const result = await pool.query("SELECT id, name, barcode, package_qty AS \"packageQty\", location FROM products WHERE id = $1", [req.params.id]);
    if (!result.rows.length) return res.status(404).send("Mahsulot topilmadi");
    const p = result.rows[0];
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
  } catch (e) {
    res.status(500).send(e.message);
  }
});

app.post("/api/products", async (req, res) => {
  const { name, barcode, packageQty, stock, location, weightPerPiece } = req.body || {};
  if (!name || !String(name).trim() || !Number.isInteger(Number(packageQty)) || Number(packageQty) < 1 || Number(packageQty) > 1e6) {
    return res.status(400).json({ error: "Mahsulot nomi va qadoqdagi dona sonini to‘g‘ri kiriting." });
  }
  if (Number(stock) > MAX_QTY) return res.status(400).json({ error: "Qoldiq juda katta." });
  const wpp = parseWeight(weightPerPiece);
  if (Number.isNaN(wpp)) return res.status(400).json(BAD_WEIGHT);

  const client = await pool.connect();
  try {
    let code = String(barcode || "").trim();
    if (code.length > 64) return res.status(400).json({ error: "Shtrix-kod juda uzun." });
    let generated = false;
    if (!code) { code = await generateBarcode(client); generated = true; }
    else {
      const check = await client.query("SELECT id FROM products WHERE barcode = $1", [code]);
      if (check.rows.length > 0) return res.status(409).json({ error: "Bu shtrix-kod avval ro‘yxatdan o‘tgan." });
    }
    const id = makeId();
    const cleanName = String(name).trim().slice(0, 200);
    const cleanStock = Math.max(0, Math.floor(Number(stock) || 0));
    const cleanLoc = String(location || "").trim().slice(0, 100);

    await client.query(
      `INSERT INTO products (id, name, barcode, generated, package_qty, stock, location, weight_per_piece) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, cleanName, code, generated, Number(packageQty), cleanStock, cleanLoc, wpp]
    );

    const p = { id, name: cleanName, barcode: code, generated, packageQty: Number(packageQty), stock: cleanStock, location: cleanLoc, weightPerPiece: wpp };
    tryNotify(() => msgNewProduct(p));
    res.json({ ...p, barcodeImage: `/api/products/${p.id}/barcode.svg`, labelUrl: `/label/${p.id}` });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.put("/api/products/:id", async (req, res) => {
  const client = await pool.connect();
  try {
    const resOld = await client.query("SELECT id, name, barcode, package_qty AS \"packageQty\", stock, location, weight_per_piece AS \"weightPerPiece\" FROM products WHERE id = $1", [req.params.id]);
    if (!resOld.rows.length) return res.status(404).json({ error: "Tovar topilmadi." });
    const p = resOld.rows[0];

    const { name, barcode, packageQty, stock, location, weightPerPiece } = req.body || {};
    const newName = name === undefined ? p.name : String(name).trim().slice(0, 200);
    const newQty = packageQty === undefined ? p.packageQty : Number(packageQty);
    if (!newName || !Number.isInteger(newQty) || newQty < 1 || newQty > 1e6) {
      return res.status(400).json({ error: "Ma'lumotlarni to'g'ri kiriting." });
    }
    let code = barcode === undefined ? p.barcode : String(barcode).trim();
    if (!code) code = p.barcode;
    if (code !== p.barcode) {
      const check = await client.query("SELECT id FROM products WHERE barcode = $1 AND id != $2", [code, p.id]);
      if (check.rows.length > 0) return res.status(409).json({ error: "Bu shtrix-kod boshqa tovarga biriktirilgan." });
    }
    let newStock = p.stock;
    if (stock !== undefined && String(stock).trim() !== "") {
      newStock = Math.floor(Number(stock));
      if (!Number.isFinite(newStock) || newStock < 0 || newStock > MAX_QTY) return res.status(400).json({ error: "Qoldiq xato." });
    }
    let newW = p.weightPerPiece || 0;
    if (weightPerPiece !== undefined) {
      newW = parseWeight(weightPerPiece);
      if (Number.isNaN(newW)) return res.status(400).json(BAD_WEIGHT);
    }
    const newLoc = location === undefined ? p.location : String(location).trim().slice(0, 100);

    const diff = newStock - p.stock;
    if (diff !== 0) {
      await client.query(
        `INSERT INTO movements (id, product_id, product_name, barcode, action, unit, quantity, before_stock, after_stock, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [makeId(), p.id, newName, code, diff > 0 ? "IN" : "OUT", "piece", Math.abs(diff), p.stock, newStock, "Qoldiq qo‘lda tuzatildi"]
      );
    }

    await client.query(
      `UPDATE products SET name = $1, barcode = $2, package_qty = $3, stock = $4, location = $5, weight_per_piece = $6 WHERE id = $7`,
      [newName, code, newQty, newStock, newLoc, newW, p.id]
    );

    const updated = { id: p.id, name: newName, barcode: code, packageQty: newQty, stock: newStock, location: newLoc, weightPerPiece: newW };
    if (diff !== 0) tryNotify(() => msgAdjust(updated, p.stock, newStock));
    res.json(updated);
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.delete("/api/products/:id", async (req, res) => {
  try {
    const resProd = await pool.query("SELECT name, stock FROM products WHERE id = $1", [req.params.id]);
    if (!resProd.rows.length) return res.status(404).json({ error: "Tovar topilmadi." });
    const p = resProd.rows[0];
    await pool.query("DELETE FROM products WHERE id = $1", [req.params.id]);
    tryNotify(() => msgDeleted(p));
    res.json({ ok: true, deleted: p.name });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete("/api/movements", async (req, res) => {
  try {
    const countRes = await pool.query("SELECT COUNT(*) FROM movements");
    const removed = parseInt(countRes.rows[0].count, 10);
    await pool.query("DELETE FROM movements");
    if (removed) tryNotify(() => msgLogCleared(removed));
    res.json({ ok: true, removed });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post("/api/scan", async (req, res) => {
  const { barcode, action, packages, pieces, grams, note } = req.body || {};
  if (!barcode || !["IN", "OUT"].includes(action)) return res.status(400).json({ error: "Kod yoki amal noto‘g‘ri." });
  
  const client = await pool.connect();
  try {
    const resProd = await client.query("SELECT id, name, barcode, package_qty AS \"packageQty\", stock, weight_per_piece AS \"weightPerPiece\" FROM products WHERE barcode = $1", [String(barcode).trim()]);
    if (!resProd.rows.length) return res.status(404).json({ error: "Bu kod bazada topilmadi." });
    const p = resProd.rows[0];

    const byPiece = pieces !== undefined && pieces !== null && String(pieces).trim() !== "";
    const byGrams = !byPiece && grams !== undefined && grams !== null && String(grams).trim() !== "";
    let count = null, qty, gramsVal = null;

    if (byPiece) {
      qty = Math.floor(Number(pieces));
      if (!Number.isFinite(qty) || qty < 1) return res.status(400).json({ error: "Dona sonini to‘g‘ri kiriting." });
    } else if (byGrams) {
      gramsVal = Number(String(grams).replace(",", "."));
      const w = Number(p.weightPerPiece) || 0;
      if (!Number.isFinite(gramsVal) || gramsVal <= 0) return res.status(400).json({ error: "Og‘irlikni to‘g‘ri kiriting." });
      if (w <= 0) return res.status(400).json({ error: "1 dona og‘irligi kiritilmagan." });
      qty = Math.round(gramsVal / w);
      if (qty < 1) return res.status(400).json({ error: "1 donadan kam." });
    } else {
      count = Math.max(1, Math.floor(Number(packages) || 1));
      qty = p.packageQty * count;
    }

    const noteTxt = String(note || "").trim() || (byGrams ? `${gramsVal} g` : "");
    if (!Number.isFinite(qty) || qty > MAX_QTY || (action === "IN" && p.stock + qty > MAX_QTY)) return res.status(400).json({ error: "Son juda katta." });
    if (action === "OUT" && p.stock < qty) return res.status(400).json({ error: `Qoldiq yetarli emas. Hozir ${p.stock} dona bor.` });

    const before = p.stock;
    const after = action === "IN" ? p.stock + qty : p.stock - qty;
    const unit = byGrams ? "grams" : byPiece ? "piece" : "package";

    await client.query("UPDATE products SET stock = $1 WHERE id = $2", [after, p.id]);
    await client.query(
      `INSERT INTO movements (id, product_id, product_name, barcode, action, unit, packages, grams, quantity, before_stock, after_stock, note) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [makeId(), p.id, p.name, p.barcode, action, unit, count, gramsVal, qty, before, after, noteTxt.slice(0, 200)]
    );

    p.stock = after;
    tryNotify(() => msgMove(p, { action, unit, packages: count, quantity: qty, before, after }, noteTxt));
    res.json({ product: p, action, unit, packages: count, grams: gramsVal, quantity: qty, before, after });
  } catch (e) {
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.get("/api/movements", async (req, res) => {
  try {
    const n = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const result = await pool.query(
      `SELECT id, product_id AS "productId", product_name AS "productName", barcode, action, unit, packages, grams, quantity, before_stock AS "before", after_stock AS "after", note, date FROM movements ORDER BY date DESC LIMIT $1`,
      [n]
    );
    res.json(result.rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.use("/api", (req, res) => res.status(404).json({ error: "Bunday manzil yo‘q." }));

const httpServer = app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server ishga tushdi: http://127.0.0.1:${PORT}`);
});

/* ---------- Telegram Bot ---------- */
function startTelegramBot() {
  const TOKEN = process.env.BOT_TOKEN;
  if (!TOKEN) return;
  const ALLOWED = new Set(adminIds());
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const reply = (chat, text) => sendText(chat, text);

  async function onMessage(m) {
    const chat = m.chat.id, uid = m.from && m.from.id, text = (m.text || "").trim();
    if (!ALLOWED.has(String(uid))) return reply(chat, `⛔ Ruxsat yo‘q. ID: <code>${uid}</code>`);
    if (!text.startsWith("/")) return reply(chat, "Buyruqlar: /help");
    
    if (text.startsWith("/qoldiq")) {
      const res = await pool.query("SELECT name, stock, location FROM products ORDER BY name ASC");
      if (!res.rows.length) return reply(chat, "Omborda tovar yo'q");
      for (const sm of stockMessages(res.rows, "QOLDIQ")) await reply(chat, sm);
    } else if (text.startsWith("/ping")) {
      return reply(chat, `🏓 Ishlayapti · ${hhmm()}`);
    } else {
      return reply(chat, "Noma’lum buyruq.");
    }
  }

  (async function main() {
    let me = null;
    while (!me) {
      try {
        me = await tgCall("getMe");
        await tgCall("deleteWebhook").catch(() => {});
      } catch (e) {
        await sleep(5000);
      }
    }
    let offset = 0;
    for (;;) {
      try {
        const ups = await tgCall("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, 30000);
        for (const u of ups) {
          offset = u.update_id + 1;
          if (u.message) await onMessage(u.message).catch(() => {});
        }
      } catch (e) {
        await sleep(5000);
      }
    }
  })();
}
startTelegramBot();
