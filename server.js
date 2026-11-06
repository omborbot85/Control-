const express = require("express");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const app = express();

// .env faylini o'qish (agar mavjud bo'lsa)
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) { /* .env yo'q */ }

const PORT = parseInt(process.env.PORT, 10) || 3000;

// PostgreSQL Pool ulanishi
const pool = new Pool({
  connectionString: process.env.DATABASE_URL || "postgresql://sardor:pantesh85@localhost:5432/shtrix_cod"
});

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// PostgreSQL bazasidagi ma'lumotlarni data.json ga sinxron qilish funksiyasi (Offline zaxira)
async function syncToJson() {
  try {
    const productsRes = await pool.query("SELECT * FROM products ORDER BY name ASC");
    const movementsRes = await pool.query("SELECT * FROM movements ORDER BY date DESC LIMIT 5000");
    const configRes = await pool.query("SELECT val FROM app_config WHERE key = 'counter'");
    
    const counterVal = configRes.rows.length > 0 ? configRes.rows[0].val : 0;

    const dbData = {
      products: productsRes.rows.map(p => ({
        id: p.id,
        name: p.name,
        barcode: p.barcode,
        packageQty: p.package_qty,
        stock: p.stock,
        location: p.location,
        weightPerPiece: parseFloat(p.weight_per_piece) || 0,
        createdAt: p.created_at
      })),
      movements: movementsRes.rows.map(m => ({
        id: m.id,
        productId: m.product_id,
        productName: m.product_name,
        barcode: m.barcode,
        action: m.action,
        unit: m.unit,
        quantity: m.quantity,
        before: m.before_val,
        after: m.after_val,
        note: m.note,
        date: m.date
      })),
      counter: counterVal,
      lastReportDay: new Date().toISOString().split('T')[0]
    };

    const jsonPath = path.join(__dirname, "data.json");
    const tmpPath = jsonPath + ".tmp";
    fs.writeFileSync(tmpPath, JSON.stringify(dbData, null, 2));
    fs.renameSync(tmpPath, jsonPath);
  } catch (e) {
    console.error("data.json ga nusxalashda xatolik:", e.message);
  }
}

// Jadval va bazani dastlabki tekshirish / yaratish va ma'lumotlarni ko'chirish
async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(200) NOT NULL,
      barcode VARCHAR(50) UNIQUE NOT NULL,
      package_qty INT DEFAULT 1,
      stock INT DEFAULT 0,
      location VARCHAR(100),
      weight_per_piece NUMERIC DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS movements (
      id VARCHAR(50) PRIMARY KEY,
      product_id VARCHAR(50) REFERENCES products(id) ON DELETE CASCADE,
      product_name VARCHAR(200),
      barcode VARCHAR(50),
      action VARCHAR(10),
      unit VARCHAR(20),
      quantity INT,
      before_val INT,
      after_val INT,
      note TEXT,
      date TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS app_config (
      key VARCHAR(50) PRIMARY KEY,
      val INT DEFAULT 0
    );
  `);
  
  // Baza bo'sh bo'lsa, data.json dan ma'lumotlarni avtomatik ko'chiramiz
  const countRes = await pool.query("SELECT COUNT(*) FROM products");
  if (parseInt(countRes.rows[0].count) === 0) {
    const jsonPath = path.join(__dirname, "data.json");
    if (fs.existsSync(jsonPath)) {
      try {
        const fileData = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
        if (fileData.products && Array.isArray(fileData.products)) {
          for (const p of fileData.products) {
            await pool.query(
              `INSERT INTO products (id, name, barcode, package_qty, stock, location, weight_per_piece, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING`,
              [p.id, p.name, p.barcode, p.packageQty, p.stock, p.location || '', p.weightPerPiece || 0, p.createdAt || new Date().toISOString()]
            );
          }
        }
        if (fileData.movements && Array.isArray(fileData.movements)) {
          for (const m of fileData.movements) {
            await pool.query(
              `INSERT INTO movements (id, product_id, product_name, barcode, action, unit, quantity, before_val, after_val, note, date)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (id) DO NOTHING`,
              [m.id, m.productId, m.productName, m.barcode, m.action, m.unit, m.quantity, m.before, m.after, m.note || '', m.date || new Date().toISOString()]
            );
          }
        }
        if (fileData.counter) {
          await pool.query("INSERT INTO app_config (key, val) VALUES ('counter', $1) ON CONFLICT (key) DO UPDATE SET val = $1", [fileData.counter]);
        }
        console.log("data.json dagi ma'lumotlar PostgreSQL bazasiga muvaffaqiyatli yuklandi!");
      } catch (e) {
        console.error("Migratsiya xatosi:", e);
      }
    }
  }

  const res = await pool.query("SELECT val FROM app_config WHERE key = 'counter'");
  if (res.rows.length === 0) {
    await pool.query("INSERT INTO app_config (key, val) VALUES ('counter', 32)");
  }

  await syncToJson();
}

function makeId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

/* ---------- EAN-13 va Telegram Bildirishnomalar ---------- */
function ean13Check(d12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(d12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}
function isValidEAN13(code) {
  return /^\d{13}$/.test(code) && ean13Check(code.slice(0, 12)) === Number(code[12]);
}

async function generateBarcode() {
  await pool.query("UPDATE app_config SET val = val + 1 WHERE key = 'counter'");
  const res = await pool.query("SELECT val FROM app_config WHERE key = 'counter'");
  const counterVal = res.rows[0].val;

  const d12 = "200" + String(counterVal).padStart(9, "0");
  const code = d12 + ean13Check(d12);

  const check = await pool.query("SELECT id FROM products WHERE barcode = $1", [code]);
  if (check.rows.length > 0) {
    return await generateBarcode();
  }
  await syncToJson();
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

            if (cmd === "/start" || cmd === "/help") {
              await sendText(chat, helpText);
            } else if (cmd === "/qoldiq") {
              const pRes = await pool.query("SELECT * FROM products ORDER BY name ASC");
              if (!pRes.rows.length) await sendText(chat, "📦 Omborda tovarlar yo'q.");
              else {
                let s = `📋 <b>BARCHA TOVARLAR QOLDIG'I:</b>\n${LINE}\n`;
                pRes.rows.forEach(p => {
                  const l = level(p.stock);
                  s += `${l.e} <b>${hx(p.name)}</b> — <b>${nf(p.stock)}</b> dona\n`;
                });
                await sendText(chat, s);
              }
            } else if (cmd === "/kam") {
              const lowRes = await pool.query("SELECT * FROM products WHERE stock <= $1 ORDER BY name ASC", [LOW_STOCK]);
              if (!lowRes.rows.length) await sendText(chat, `✅ Kam qolgan tovarlar yo'q.`);
              else {
                let s = `⚠️ <b>KAM QOLGAN TOVARLAR:</b>\n${LINE}\n`;
                lowRes.rows.forEach(p => { s += `🔴 <b>${hx(p.name)}</b> — <b>${nf(p.stock)}</b> dona\n`; });
                await sendText(chat, s);
              }
            } else if (cmd === "/jurnal") {
              const movRes = await pool.query("SELECT * FROM movements ORDER BY date DESC LIMIT 10");
              if (!movRes.rows.length) await sendText(chat, "🧾 Jurnal bo'sh.");
              else {
                let s = `🧾 <b>OXIRGI HARAKATLAR:</b>\n${LINE}\n`;
                movRes.rows.forEach(x => {
                  const inn = x.action === "IN";
                  s += `${inn ? "🟢" : "🔴"} <b>${inn ? "+" : "−"}${nf(x.quantity)}</b> ${hx(x.product_name)} (${x.before_val}➔${x.after_val})\n`;
                });
                await sendText(chat, s);
              }
            } else if (cmd === "/hisobot") {
              const tRes = await pool.query("SELECT COUNT(*) as types, SUM(stock) as total FROM products");
              const tTypes = tRes.rows[0].types || 0;
              const tStock = tRes.rows[0].total || 0;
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

app.get("/api/labels.pdf", async (req, res) => {
  let PDFDocument;
  try { PDFDocument = require("pdfkit"); }
  catch (e) { return res.status(500).json({ error: "PDF kutubxonasi yo'q" }); }

  const ids = String(req.query.ids || "").split(",").filter(Boolean);
  const q = String(req.query.q || "").trim().toLowerCase();

  let queryStr = "SELECT * FROM products";
  let queryParams = [];
  if (ids.length) {
    queryStr += " WHERE id = ANY($1::text[])";
    queryParams.push(ids);
  } else if (q) {
    queryStr += " WHERE LOWER(name) LIKE $1 OR barcode LIKE $1 OR LOWER(location) LIKE $1";
    queryParams.push(`%${q}%`);
  }
  queryStr += " ORDER BY name ASC";

  const dbRes = await pool.query(queryStr, queryParams);
  let list = dbRes.rows;

  if (!list.length) return res.status(404).json({ error: "Tovar topilmadi" });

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
        const info = `${p.package_qty} dona/qadoq` + (p.location ? " • " + p.location : "");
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
app.get("/api/products", async (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  let dbRes;
  if (q) {
    dbRes = await pool.query(
      "SELECT * FROM products WHERE LOWER(name) LIKE $1 OR barcode LIKE $1 OR LOWER(location) LIKE $1 ORDER BY name ASC",
      [`%${q}%`]
    );
  } else {
    dbRes = await pool.query("SELECT * FROM products ORDER BY name ASC");
  }
  const products = dbRes.rows.map(p => ({
    id: p.id,
    name: p.name,
    barcode: p.barcode,
    packageQty: p.package_qty,
    stock: p.stock,
    location: p.location,
    weightPerPiece: parseFloat(p.weight_per_piece) || 0,
    createdAt: p.created_at
  }));
  res.json(products);
});

app.get("/api/products/by-barcode/:code", async (req, res) => {
  const dbRes = await pool.query("SELECT * FROM products WHERE barcode = $1", [req.params.code.trim()]);
  if (!dbRes.rows.length) return res.status(404).json({ error: "Topilmadi" });
  const p = dbRes.rows[0];
  res.json({
    id: p.id,
    name: p.name,
    barcode: p.barcode,
    packageQty: p.package_qty,
    stock: p.stock,
    location: p.location,
    weightPerPiece: parseFloat(p.weight_per_piece) || 0,
    createdAt: p.created_at
  });
});

app.post("/api/barcode/generate", async (req, res) => {
  const code = await generateBarcode();
  res.json({ barcode: code });
});

app.get("/api/barcode.svg", (req, res) => {
  let code = String(req.query.code || "").trim();
  if (/^\d{12}$/.test(code)) code = "0" + code;
  if (!isValidEAN13(code)) return res.status(400).send("EAN-13 xato");
  res.type("image/svg+xml").send(ean13Svg(code));
});

app.get("/api/products/:id/barcode.svg", async (req, res) => {
  const dbRes = await pool.query("SELECT barcode FROM products WHERE id = $1", [req.params.id]);
  if (!dbRes.rows.length) return res.status(404).send("Topilmadi");
  let code = dbRes.rows[0].barcode;
  if (/^\d{12}$/.test(code)) code = "0" + code;
  res.type("image/svg+xml").send(ean13Svg(code));
});

app.post("/api/products", async (req, res) => {
  const { name, barcode, packageQty, stock, location, weightPerPiece } = req.body || {};
  if (!name || !String(name).trim() || !Number.isInteger(Number(packageQty)) || Number(packageQty) < 1) {
    return res.status(400).json({ error: "Ma'lumotlar xato" });
  }
  let code = String(barcode || "").trim();
  if (!code) {
    code = await generateBarcode();
  } else {
    const check = await pool.query("SELECT id FROM products WHERE barcode = $1", [code]);
    if (check.rows.length > 0) {
      return res.status(409).json({ error: "Shtrix-kod band" });
    }
  }

  const id = makeId();
  const pName = String(name).trim().slice(0, 200);
  const pPkg = Number(packageQty);
  const pStock = Math.max(0, Math.floor(Number(stock) || 0));
  const pLoc = String(location || "").trim().slice(0, 100);
  const pWeight = Number(weightPerPiece) > 0 ? Number(weightPerPiece) : 0;
  const createdAt = new Date().toISOString();

  await pool.query(
    `INSERT INTO products (id, name, barcode, package_qty, stock, location, weight_per_piece, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, pName, code, pPkg, pStock, pLoc, pWeight, createdAt]
  );

  await syncToJson();

  const product = { id, name: pName, barcode: code, packageQty: pPkg, stock: pStock, location: pLoc, weightPerPiece: pWeight, createdAt };
  tryNotify(() => msgNewProduct(product));
  res.json(product);
});

app.put("/api/products/:id", async (req, res) => {
  const { name, packageQty, location, weightPerPiece } = req.body || {};
  const dbRes = await pool.query("SELECT * FROM products WHERE id = $1", [req.params.id]);
  if (!dbRes.rows.length) return res.status(404).json({ error: "Topilmadi" });
  const p = dbRes.rows[0];

  const newName = name !== undefined ? String(name).trim() : p.name;
  const newPkg = packageQty !== undefined ? Math.max(1, Number(packageQty) || 1) : p.package_qty;
  const newLoc = location !== undefined ? String(location).trim() : p.location;
  const newWeight = weightPerPiece !== undefined ? Math.max(0, Number(weightPerPiece) || 0) : p.weight_per_piece;

  await pool.query(
    `UPDATE products SET name = $1, package_qty = $2, location = $3, weight_per_piece = $4 WHERE id = $5`,
    [newName, newPkg, newLoc, newWeight, req.params.id]
  );

  await syncToJson();

  res.json({
    id: p.id,
    name: newName,
    barcode: p.barcode,
    packageQty: newPkg,
    stock: p.stock,
    location: newLoc,
    weightPerPiece: newWeight,
    createdAt: p.created_at
  });
});

app.post("/api/products/:id/inventory", async (req, res) => {
  const { newStock } = req.body || {};
  const stockVal = parseInt(newStock);
  if (isNaN(stockVal) || stockVal < 0) return res.status(400).json({ error: "Miqdor xato" });

  const dbRes = await pool.query("SELECT * FROM products WHERE id = $1", [req.params.id]);
  if (!dbRes.rows.length) return res.status(404).json({ error: "Topilmadi" });
  const p = dbRes.rows[0];

  const before = p.stock;
  const diff = stockVal - before;
  const after = stockVal;

  await pool.query("UPDATE products SET stock = $1 WHERE id = $2", [after, p.id]);

  const movId = makeId();
  await pool.query(
    `INSERT INTO movements (id, product_id, product_name, barcode, action, unit, quantity, before_val, after_val, note, date)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [movId, p.id, p.name, p.barcode, diff >= 0 ? "IN" : "OUT", "piece", Math.abs(diff), before, after, "Inventarizatsiya (Tuzatish)", new Date().toISOString()]
  );

  await pool.query(`DELETE FROM movements WHERE id NOT IN (SELECT id FROM movements ORDER BY date DESC LIMIT 500)`);
  
  await syncToJson();

  const updatedProduct = {
    id: p.id,
    name: p.name,
    barcode: p.barcode,
    packageQty: p.package_qty,
    stock: after,
    location: p.location,
    weightPerPiece: parseFloat(p.weight_per_piece) || 0,
    createdAt: p.created_at
  };

  tryNotify(() => msgMove(updatedProduct, { action: diff >= 0 ? "IN" : "OUT", quantity: Math.abs(diff), before, after }, "Inventarizatsiya"));
  res.json({ product: updatedProduct, before, after });
});

app.delete("/api/products/:id", async (req, res) => {
  const dbRes = await pool.query("SELECT * FROM products WHERE id = $1", [req.params.id]);
  if (!dbRes.rows.length) return res.status(404).json({ error: "Topilmadi" });
  const p = dbRes.rows[0];

  await pool.query("DELETE FROM products WHERE id = $1", [req.params.id]);
  await syncToJson();

  tryNotify(() => msgDeleted({ name: p.name, stock: p.stock }));
  res.json({ ok: true });
});

app.post("/api/scan", async (req, res) => {
  const { barcode, action, packages, pieces, grams, note } = req.body || {};
  if (!barcode || !["IN", "OUT"].includes(action)) return res.status(400).json({ error: "Amal xato" });

  const dbRes = await pool.query("SELECT * FROM products WHERE barcode = $1", [String(barcode).trim()]);
  if (!dbRes.rows.length) return res.status(404).json({ error: "Topilmadi" });
  const p = dbRes.rows[0];

  let qty = 0;
  let unitType = "package";
  const weightPerPiece = parseFloat(p.weight_per_piece) || 0;

  if (grams !== undefined && grams !== null && String(grams).trim() !== "") {
    const g = Number(grams);
    if (!Number.isFinite(g) || g <= 0) return res.status(400).json({ error: "Gramm xato" });
    if (!weightPerPiece || weightPerPiece <= 0) {
      return res.status(400).json({ error: `«${p.name}» uchun 1 dona og‘irligi kiritilmagan!` });
    }
    qty = Math.round(g / weightPerPiece);
    unitType = "grams";
  } else if (pieces !== undefined && pieces !== null && String(pieces).trim() !== "") {
    qty = Math.floor(Number(pieces));
    unitType = "piece";
  } else {
    const count = Math.max(1, Math.floor(Number(packages) || 1));
    qty = p.package_qty * count;
    unitType = "package";
  }

  if (action === "OUT" && p.stock < qty) return res.status(400).json({ error: `Qoldiq yetarli emas. Bor: ${p.stock}` });

  const before = p.stock;
  const after = before + (action === "IN" ? qty : -qty);

  await pool.query("UPDATE products SET stock = $1 WHERE id = $2", [after, p.id]);

  const movId = makeId();
  const noteStr = String(note || "").trim().slice(0, 200);
  const dateStr = new Date().toISOString();

  await pool.query(
    `INSERT INTO movements (id, product_id, product_name, barcode, action, unit, quantity, before_val, after_val, note, date)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [movId, p.id, p.name, p.barcode, action, unitType, qty, before, after, noteStr, dateStr]
  );

  await pool.query(`DELETE FROM movements WHERE id NOT IN (SELECT id FROM movements ORDER BY date DESC LIMIT 500)`);
  
  await syncToJson();

  const updatedProduct = {
    id: p.id,
    name: p.name,
    barcode: p.barcode,
    packageQty: p.package_qty,
    stock: after,
    location: p.location,
    weightPerPiece: weightPerPiece,
    createdAt: p.created_at
  };

  tryNotify(() => msgMove(updatedProduct, { action, unit: unitType, quantity: qty, before, after }, noteStr));
  res.json({ product: updatedProduct, action, unit: unitType, quantity: qty, before, after });
});

app.get("/api/movements", async (req, res) => {
  const limit = parseInt(req.query.limit) || 100;
  const dbRes = await pool.query("SELECT * FROM movements ORDER BY date DESC LIMIT $1", [limit]);
  const movements = dbRes.rows.map(m => ({
    id: m.id,
    productId: m.product_id,
    productName: m.product_name,
    barcode: m.barcode,
    action: m.action,
    unit: m.unit,
    quantity: m.quantity,
    before: m.before_val,
    after: m.after_val,
    note: m.note,
    date: m.date
  }));
  res.json(movements);
});

app.delete("/api/movements", async (req, res) => {
  await pool.query("DELETE FROM movements");
  await syncToJson();
  res.json({ok: true});
});

initDB().then(() => {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server PostgreSQL ('shtrix_cod') bilan ishga tushdi va data.json sinxron qilindi: http://127.0.0.1:${PORT}`);
    handleTelegramUpdates();
  });
}).catch(err => {
  console.error("Bazaga ulanishda xatolik:", err);
});
