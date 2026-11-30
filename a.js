const express = require("express");
const fs = require("fs");
const path = require("path");
const app = express();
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
// "200" – do'kon ichki ishlatish uchun ajratilgan prefiks (tashqi kodlar bilan to'qnashmaydi)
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

function ean13Svg(code) {
  const parity = PARITY[Number(code[0])];
  let bits = "101";
  for (let i = 0; i < 6; i++) bits += (parity[i] === "L" ? L : G)[Number(code[i + 1])];
  bits += "01010";
  for (let i = 0; i < 6; i++) bits += R[Number(code[i + 7])];
  bits += "101";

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

/* ---------- Mahsulotlar ---------- */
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

// Shtrix-kod rasmi (SVG): <img src="/api/products/ID/barcode.svg">
app.get("/api/products/:id/barcode.svg", (req, res) => {
  const p = loadDB().products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).send("Topilmadi");
  let code = p.barcode;
  if (/^\d{12}$/.test(code)) code = "0" + code; // UPC-A -> EAN-13
  if (!isValidEAN13(code)) return res.status(400).send("Rasm faqat EAN-13 / UPC-A kodlar uchun.");
  res.type("image/svg+xml").send(ean13Svg(code));
});

// Chop etish uchun yorliq (etiketka)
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
  if (!code) { code = generateBarcode(db); generated = true; }   // kod kiritilmasa — avtomatik yaratiladi
  else if (db.products.some(p => p.barcode === code)) {
    return res.status(409).json({ error: "Bu shtrix-kod avval ro‘yxatdan o‘tgan." });
  }
  const p = {
    id: makeId(), name: String(name).trim(), barcode: code, generated,
    packageQty: Number(packageQty), stock: Math.max(0, Math.floor(Number(stock) || 0)),
    location: String(location || "").trim(), createdAt: new Date().toISOString()
  };
  db.products.push(p); saveDB(db);
  res.json({ ...p, barcodeImage: `/api/products/${p.id}/barcode.svg`, labelUrl: `/label/${p.id}` });
});

/* ---------- Kirim / chiqim ---------- */
app.post("/api/scan", (req, res) => {
  const { barcode, action, packages } = req.body;
  const count = Math.max(1, Math.floor(Number(packages) || 1));
  if (!barcode || !["IN", "OUT"].includes(action)) return res.status(400).json({ error: "Kod yoki amal noto‘g‘ri." });
  const db = loadDB();
  const p = db.products.find(x => x.barcode === String(barcode).trim());
  if (!p) return res.status(404).json({ error: "Bu kod bazada topilmadi. Avval mahsulotga kod biriktiring." });
  const qty = p.packageQty * count;
  if (action === "OUT" && p.stock < qty) return res.status(400).json({ error: `Qoldiq yetarli emas. Hozir ${p.stock} dona bor, ${qty} dona so‘raldi.` });
  const before = p.stock;
  p.stock += action === "IN" ? qty : -qty;
  db.movements.unshift({
    id: makeId(), productId: p.id, productName: p.name, barcode: p.barcode,
    action, packages: count, quantity: qty, before, after: p.stock,
    date: new Date().toISOString()
  });
  db.movements = db.movements.slice(0, 5000); // baza juda kattalashib ketmasin
  saveDB(db);
  res.json({ product: p, action, packages: count, quantity: qty, before, after: p.stock });
});

app.get("/api/movements", (req, res) => res.json(loadDB().movements.slice(0, 100)));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Telefon ombor ilovasi ishga tushdi: http://127.0.0.1:${PORT}`);
});
