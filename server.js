const express = require("express");
const fs = require("fs");
const path = require("path");
const app = express();
// .env faylini oddiy usulda o'qish (qo'shimcha kutubxonasiz)
try {
  for (const line of fs.readFileSync(path.join(__dirname, ".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch (e) { /* .env yo'q — muhit o'zgaruvchilari ishlatiladi */ }

const PORT = parseInt(process.env.PORT, 10) || 3000;
// Ma'lumot fayli: DATA_FILE (masalan Render Disk: /var/data/data.json) yoki ./data.json
const DB_FILE = process.env.DATA_FILE ? path.resolve(process.env.DATA_FILE) : path.join(__dirname, "data.json");

app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.get("/healthz", (req, res) => res.type("text").send("ok"));
// baza tayyor bo'lmaguncha (yoki ulanmasa) API so'rovlari kutadi / aniq xato beradi — jim bo'sh baza yaratilmaydi
app.use((req, res, next) => storageReady.then(() => pgSync().catch(() => {})).then(() => next(), e => res.status(503).json({ error: "Baza ulanmagan: " + e.message })));

/* ---------- Baza ---------- */
// Saqlash usuli:
//  • DATABASE_URL berilsa — Postgres (Render Postgres, Neon, Supabase...): DOIMIY, deploy/uyqudan keyin ham saqlanadi.
//  • aks holda — fayl (DATA_FILE yoki ./data.json). Render BEPUL tarifida fayl HAR deploy/qayta ishga tushish/uyqudan keyin O'CHADI!
const PG_URL = process.env.DATABASE_URL || "";
const EPHEMERAL = !PG_URL && !!process.env.RENDER && !process.env.DATA_FILE;   // Render'da doimiy joy yo'q
let pgPool = null, pgCache = null, pgBusy = false, pgDirty = false, pgFail = "", freshDB = false;
let pgBaseRev = 0, pgSnapDay = "", pgLastSync = 0;   // pgBaseRev — bazadagi oxirgi ma'lum "versiya" (boshqa nusxa o'zgartirganini bilish uchun)
const revOf = db => Number(db && db.rev) || 0;

function normDB(db) {
  if (!db || typeof db !== "object" || Array.isArray(db)) db = {};
  if (!Array.isArray(db.products)) db.products = [];
  if (!Array.isArray(db.movements)) db.movements = [];
  if (typeof db.counter !== "number") db.counter = 0;
  return db;
}
async function initStorage() {
  if (!PG_URL) {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    if (EPHEMERAL) console.error("⚠️  DIQQAT: Render’da DATABASE_URL (Postgres) ham, DATA_FILE (Disk) ham berilmagan — ma’lumot har deploy/uyqudan keyin YO‘QOLADI!");
    return;
  }
  let Pool;
  try { ({ Pool } = require("pg")); } catch (e) { throw new Error("DATABASE_URL berilgan, lekin «pg» o‘rnatilmagan (npm i pg)"); }
  const noSsl = process.env.PGSSL === "off" || /@(localhost|127\.0\.0\.1)[:/]/.test(PG_URL);
  pgPool = new Pool({ connectionString: PG_URL, max: 3, ssl: noSsl ? false : { rejectUnauthorized: false } });
  await pgPool.query("create table if not exists app_state (key text primary key, value jsonb not null, updated_at timestamptz not null default now())");
  const r = await pgPool.query("select value from app_state where key = 'db'");
  if (r.rows.length) {
    pgCache = normDB(r.rows[0].value); pgBaseRev = revOf(pgCache);
    console.log(`[baza] Postgres: ${pgCache.products.length} ta tovar, ${pgCache.movements.length} ta harakat o‘qildi`);
    return;
  }
  let seed = null;
  if (fs.existsSync(DB_FILE)) {
    try { seed = normDB(JSON.parse(fs.readFileSync(DB_FILE, "utf8"))); console.log("[baza] data.json Postgresga ko‘chirildi"); } catch (e) { seed = null; }
  }
  if (!seed) { seed = normDB({}); freshDB = true; console.log("[baza] Postgresda baza yo‘q edi — YANGI bo‘sh baza yaratildi"); }
  // mavjud bazani HECH QACHON ustidan yozmaydi (ikki nusxa bir vaqtda ishga tushsa ham)
  await pgPool.query("insert into app_state (key, value) values ('db', $1::jsonb) on conflict (key) do nothing", [JSON.stringify(seed)]);
  const r2 = await pgPool.query("select value from app_state where key = 'db'");
  pgCache = normDB(r2.rows[0].value); pgBaseRev = revOf(pgCache);
}
const storageReady = initStorage();
storageReady.catch(e => console.error("❌ Baza xatosi:", e.message));

async function pgWrite() {           // bitta yozish: kunlik zaxira nusxa + "faqat hech kim o'zgartirmagan bo'lsa" yozish
  const snapRev = revOf(pgCache), snap = JSON.stringify(pgCache), today = new Date().toISOString().slice(0, 10);
  if (pgSnapDay !== today) {         // har kuni birinchi yozishdan oldin: bazaning kechagi holatini saqlab qo'yamiz (oxirgi 7 kun)
    await pgPool.query("insert into app_state (key, value) select 'snap_' || $1, value from app_state where key = 'db' on conflict (key) do nothing", [today]);
    await pgPool.query("delete from app_state where key like 'snap\\_%' and key < $1", ["snap_" + new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)]);
    pgSnapDay = today;
  }
  const r = await pgPool.query("update app_state set value = $1::jsonb, updated_at = now() where key = 'db' and coalesce((value->>'rev')::bigint, 0) = $2 returning 1 as ok", [snap, pgBaseRev]);
  if (r.rows.length) { pgBaseRev = snapRev; pgFail = ""; return; }
  // Bazani boshqa nusxa (masalan, deploy paytidagi eski server yoki kompyuterdagi sinov) o'zgartirgan — USTIDAN YOZMAYMIZ
  const key = "conflict_" + new Date().toISOString().replace(/[:.]/g, "-");
  await pgPool.query("insert into app_state (key, value, updated_at) values ($1, $2::jsonb, now()) on conflict (key) do update set value = excluded.value, updated_at = now()", [key, snap]);
  const cur = await pgPool.query("select value from app_state where key = 'db'");
  if (cur.rows.length) { pgCache = normDB(cur.rows[0].value); pgBaseRev = revOf(pgCache); }
  pgFail = "Bazani boshqa server nusxasi ham o‘zgartirgan. Oxirgi o‘zgarishlaringiz «" + key + "» nomi bilan alohida saqlandi, joriy baza yangilandi — natijani tekshiring.";
  console.error("[baza] KONFLIKT:", pgFail);
}
function pgFlush() {                 // eng so'nggi holatni Postgresga yozadi (ketma-ket saqlashlar birlashtiriladi)
  if (pgBusy) { pgDirty = true; return; }
  pgBusy = true; pgDirty = false;
  pgWrite()
    .catch(e => { pgFail = e.message; console.error("[baza] Postgresga yozilmadi:", e.message); pgDirty = false; })
    .finally(() => { pgBusy = false; if (pgDirty) pgFlush(); });
}
async function pgSync() {            // har so'rovdan oldin: boshqa nusxa bazani o'zgartirgan bo'lsa, yangisini o'qiymiz (eskirgan nusxa ustidan yozmaslik uchun)
  if (!PG_URL || !pgPool || pgBusy || pgDirty || Date.now() - pgLastSync < 700) return;
  pgLastSync = Date.now();
  const r = await pgPool.query("select coalesce((value->>'rev')::bigint, 0) as rev from app_state where key = 'db'");
  if (!r.rows.length || Number(r.rows[0].rev) === pgBaseRev) return;
  const cur = await pgPool.query("select value from app_state where key = 'db'");
  if (cur.rows.length && !pgBusy && !pgDirty) { pgCache = normDB(cur.rows[0].value); pgBaseRev = revOf(pgCache); console.log("[baza] boshqa nusxa o‘zgartirgan — yangilandi (rev " + pgBaseRev + ")"); }
}
async function storageFlush() { for (let i = 0; i < 60 && (pgBusy || pgDirty); i++) await new Promise(r => setTimeout(r, 100)); }

function loadDB() {
  if (PG_URL) { if (!pgCache) throw new Error("Baza hali tayyor emas"); return structuredClone(pgCache); }
  if (!fs.existsSync(DB_FILE)) {
    freshDB = true;
    console.error(`⚠️  ${DB_FILE} topilmadi — YANGI bo‘sh baza yaratildi.`);
    const initial = { products: [], movements: [], counter: 0 };
    fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  let db;
  try { db = JSON.parse(fs.readFileSync(DB_FILE, "utf8")); }
  catch (e) { throw new Error("data.json o‘qib bo‘lmadi yoki buzilgan (" + e.message + "). Faylni tekshiring yoki zaxira nusxadan tiklang."); }
  return normDB(db);
}
function saveDB(db) {
  if (PG_URL) { const base = revOf(pgCache); pgCache = normDB(structuredClone(db)); pgCache.rev = base + 1; pgFlush(); return; }
  const tmp = DB_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
const MAX_QTY = 1e9;   // bitta tovar qoldig'i / bitta amal chegarasi (Infinity va yozuv xatolaridan himoya)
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

/* ======================================================================
 * TELEGRAM XABARLARI — chiroyli, ixcham, rangli:
 * 🟢 kirim · 🔴 chiqim · 🟡 tuzatish · 🆕 yangi tovar · 🗑 o'chirildi · 📊 hisobot
 * ====================================================================== */
let BOT_TZ = process.env.BOT_TZ || "Asia/Tashkent";
for (const tzc of [BOT_TZ, "Asia/Tashkent", "UTC"]) {          // noto'g'ri vaqt mintaqasi botni buzib qo'ymasin
  try { new Intl.DateTimeFormat("en-GB", { timeZone: tzc }); if (tzc !== BOT_TZ) console.error(`[bot] BOT_TZ «${BOT_TZ}» noto‘g‘ri — ${tzc} ishlatiladi.`); BOT_TZ = tzc; break; } catch (e) { /* keyingisi */ }
}
const LOW_STOCK = Number.isFinite(parseInt(process.env.LOW_STOCK, 10)) ? Math.max(0, parseInt(process.env.LOW_STOCK, 10)) : 10;   // shu va undan kam qolsa — ogohlantirish
const TG_BASE = process.env.TG_API || "https://api.telegram.org";
// Bot holati (ilovadagi Hisobot › Zaxira kartasida ko'rinadi): nega javob bermayotganini tezda aniqlash uchun
const botState = { enabled: false, reason: "Hali ishga tushmagan", user: "", lastOk: 0, lastError: "", started: 0 };
const LINE = "━━━━━━━━━━━━━━";
const hx = s => String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const nf = n => Number(n).toLocaleString("ru-RU");
const hhmm = d => new Date(d || Date.now()).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: BOT_TZ });
const ddmm = d => new Date(d || Date.now()).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", timeZone: BOT_TZ });
const ddmmyyyy = d => new Date(d || Date.now()).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: BOT_TZ });
const dayKey = d => new Date(d || Date.now()).toLocaleDateString("en-CA", { timeZone: BOT_TZ });   // YYYY-MM-DD

// qoldiq holati: rangli belgi
function level(n) {
  if (n <= 0) return { e: "⚫", t: "Tugadi" };
  if (n <= LOW_STOCK) return { e: "🔴", t: "Juda kam" };
  if (n <= LOW_STOCK * 3) return { e: "🟡", t: "Kam" };
  return { e: "🟢", t: "Yetarli" };
}

const TG_TIMEOUT = Math.max(1000, parseInt(process.env.TG_TIMEOUT_MS, 10) || 20000);   // Telegramga har bir so'rov uchun kutish (ms)
async function tgCall(method, body, timeoutMs) {
  const token = process.env.BOT_TOKEN;
  if (!token) return null;
  let r;
  try {
    r = await fetch(`${TG_BASE}/bot${token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs || TG_TIMEOUT)      // osilib qolgan ulanish butun botni to'xtatib qo'ymasin
    });
  } catch (e) {
    const timedOut = e && (e.name === "TimeoutError" || e.name === "AbortError");
    const err = new Error(`${method}: ` + (timedOut ? "javob kelmadi (vaqt tugadi)" : `tarmoq xatosi (${(e && e.cause && (e.cause.code || e.cause.message)) || (e && e.message)})`));
    err.network = true; throw err;
  }
  const d = await r.json().catch(() => ({ ok: false, description: "noto‘g‘ri javob" }));
  if (!d.ok) {
    const err = new Error(`${method}: ${d.description}`);
    err.code = d.error_code || r.status;
    err.retryAfter = d.parameters && d.parameters.retry_after;
    throw err;
  }
  return d.result;
}
const stripTags = t => String(t).replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
// HTML formatida xato bo'lsa (Telegram "can't parse entities"), xabar yo'qolmasin — oddiy matn bo'lib yuboriladi
async function sendText(chat, text, extra) {
  const body = { chat_id: chat, text: String(text).slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true, ...extra };
  try { return await tgCall("sendMessage", body); }
  catch (e) {
    if (e.code === 400 && /parse entities/i.test(e.message)) { delete body.parse_mode; body.text = stripTags(text).slice(0, 4000); return tgCall("sendMessage", body); }
    throw e;
  }
}
const adminIds = () => String(process.env.ALLOWED_IDS || "").split(",").map(x => x.trim()).filter(Boolean);

// Xabarlar navbat bilan, yuborilgan tartibda ketadi
let _nq = Promise.resolve();
function notify(text, extra) {
  if (!process.env.BOT_TOKEN || typeof fetch !== "function") return _nq;
  _nq = _nq.then(async () => {
    for (const id of adminIds()) {
      for (let attempt = 1; attempt <= 3; attempt++) {
        try { await sendText(id, text, extra); break; }
        catch (e) {
          const again = attempt < 3 && (e.network || e.code === 429 || e.code >= 500);
          console.error(`[notify] ${id}: ${e.message}${again ? " — qayta uriniladi" : ""}`);
          if (!again) break;
          await new Promise(r => setTimeout(r, e.code === 429 ? Math.min(30, e.retryAfter || 3) * 1000 : 1500));
        }
      }
    }
  }).catch(e => console.error("[notify] kutilmagan xato:", e && e.message));   // navbat hech qachon uzilib qolmasin
  return _nq;
}
global.notifyAdmins = notify;   // eski nom bilan ham ishlayveradi

// Amallar: har biri BITTA qator. Qisqa vaqtda ketma-ket bo'lgan amallar bitta xabarga yig'iladi
// (Telegram chegarasiga tushmaslik va chat to'lib ketmasligi uchun). BATCH_MS=0 — darhol yuborish.
const BATCH_MS = Number.isFinite(parseInt(process.env.BATCH_MS, 10)) ? Math.max(0, parseInt(process.env.BATCH_MS, 10)) : 2000;
let _buf = [], _timer = null;
function flushLines() {
  if (_timer) { clearTimeout(_timer); _timer = null; }
  const lines = _buf.splice(0);
  while (lines.length) notify(lines.splice(0, 25).join("\n"));
}
function tryNotify(build) {            // xabar tuzishda xato bo'lsa ham API javobi buzilmaydi
  try { notifyLine(build()); } catch (e) { console.error("[notify] xabar tuzib bo‘lmadi:", e.message); }
}
function notifyLine(line) {
  if (!process.env.BOT_TOKEN || !line) return;
  _buf.push(line);
  if (!BATCH_MS || _buf.length >= 25) return flushLines();
  if (!_timer) _timer = setTimeout(flushLines, BATCH_MS);
}

const clip = (x, n) => { x = String(x); return x.length > n ? x.slice(0, n - 1) + "…" : x; };
// qoldiq belgisi faqat e'tibor kerak bo'lganda (🟡 kam · 🔴 juda kam · ⚫🚨 tugadi)
const badge = n => { const l = level(n); return l.e === "🟢" ? "" : " " + l.e + (n <= 0 ? "🚨" : ""); };

// Har bir amal — bitta qator:  🟢 +20 Ip 40/2 ▸ 50➜70   |   🔴 −8 Zamok ▸ 8➜0 ⚫🚨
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
  if ((o.weightPerPiece || 0) !== (n.weightPerPiece || 0)) ch.push(`og‘irlik ${n.weightPerPiece || 0} g`);
  if ((o.location || "") !== (n.location || "")) ch.push(`joy ${hx(n.location || "—")}`);
  return ch.length ? `✏️ <b>${hx(clip(n.name, 24))}</b> · ${ch.join(", ")}` : null;
}
const msgDeleted = p => `🗑 <b>${hx(clip(p.name, 28))}</b> o‘chirildi · ${nf(p.stock)} dona edi`;
const msgLogCleared = n => `🧹 Jurnal tozalandi · ${nf(n)} yozuv`;

// Qoldiq — HAR BIR MODEL ALOHIDA QATORDA:  🟢   47  Zamok 5 mm 📍A-1
function stockLine(p, w, withLoc) {
  return `${level(p.stock).e} <code>${nf(p.stock).padStart(w)}</code> ${hx(clip(p.name, withLoc ? 22 : 30))}${withLoc && p.location ? ` 📍${hx(clip(p.location, 8))}` : ""}`;
}
// Ro'yxat uzun bo'lsa, Telegram chegarasiga (4096) sig'ishi uchun bir nechta xabarga bo'linadi
function stockMessages(list, title) {
  const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name, "uz"));
  const total = sorted.reduce((x, p) => x + p.stock, 0);
  const w = Math.max(1, ...sorted.map(p => nf(p.stock).length));
  const withLoc = sorted.length <= 15;   // uzun ro'yxatda joy ko'rsatilmaydi — har model aniq bitta qatorga sig'sin
  const msgs = []; let cur = `📦 <b>${title}</b> · ${nf(sorted.length)} model · jami <b>${nf(total)}</b> dona\n${LINE}`;
  for (const p of sorted) {
    const ln = stockLine(p, w, withLoc);
    if ((cur + "\n" + ln).length > 3800) { msgs.push(cur); cur = ln; } else cur += "\n" + ln;
  }
  msgs.push(cur + `\n${LINE}\n🟢 yetarli · 🟡 kam · 🔴 juda kam · ⚫ tugadi`);
  return msgs;
}

// davr statistikasi (fromKey = "YYYY-MM-DD" dan boshlab)
function stats(db, fromKey) {
  const s = { inN: 0, inQty: 0, outN: 0, outQty: 0, adjN: 0, byOut: {} };
  for (const m of db.movements) {
    if (dayKey(m.date) < fromKey) continue;
    if (m.note && /tuzatildi|bekor qilindi/.test(m.note)) { s.adjN++; continue; }
    if (m.action === "IN") { s.inN++; s.inQty += m.quantity; }
    else { s.outN++; s.outQty += m.quantity; s.byOut[m.productName] = (s.byOut[m.productName] || 0) + m.quantity; }
  }
  s.top = Object.entries(s.byOut).sort((a, b) => b[1] - a[1]);
  return s;
}
const MEDALS = ["🥇", "🥈", "🥉", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "🔟"];
function lowList(db, max) {
  const low = db.products.filter(p => p.stock <= LOW_STOCK).sort((a, b) => a.stock - b.stock);
  if (!low.length) return "";
  return `⚠️ <b>Kam qoldiq (${low.length}):</b>\n` + low.slice(0, max).map(p => `${level(p.stock).e} ${hx(p.name)} — <b>${nf(p.stock)}</b>`).join("\n") +
    (low.length > max ? `\n… yana ${low.length - max} ta` : "");
}
function msgReport(db, title, fromKey) {
  const s = stats(db, fromKey), total = db.products.reduce((a, p) => a + p.stock, 0);
  let t = `📊 <b>${title}</b> · ${ddmmyyyy()}\n${LINE}\n`;
  if (!s.inN && !s.outN && !s.adjN) t += `😴 Bu davrda harakat bo‘lmadi\n`;
  else {
    t += `🟢 Kirim:  <b>${s.inN}</b> ta · <b>+${nf(s.inQty)}</b> dona\n🔴 Chiqim: <b>${s.outN}</b> ta · <b>−${nf(s.outQty)}</b> dona\n`;
    if (s.adjN) t += `🟡 Tuzatish: <b>${s.adjN}</b> ta\n`;
    const sum = s.inQty + s.outQty;
    if (sum) { const g = Math.round(10 * s.inQty / sum); t += "🟩".repeat(g) + "🟥".repeat(10 - g) + "\n"; }
  }
  t += `${LINE}\n📦 Tovar turi: <b>${nf(db.products.length)}</b> · Jami qoldiq: <b>${nf(total)}</b> dona`;
  if (s.top.length) t += `\n\n🏆 <b>Ko‘p chiqqan:</b>\n` + s.top.slice(0, 3).map((x, i) => `${MEDALS[i]} ${hx(x[0])} — <b>${nf(x[1])}</b>`).join("\n");
  const low = lowList(db, 8);
  return low ? t + "\n\n" + low : t;
}
function msgTop(db) {
  const from = dayKey(Date.now() - 6 * 86400000), s = stats(db, from);
  let t = `🏆 <b>7 KUNLIK TOP</b> · ${ddmm(Date.now() - 6 * 86400000)} – ${ddmm()}\n${LINE}\n`;
  if (!s.top.length) return t + "😴 Chiqim bo‘lmadi";
  t += s.top.slice(0, 10).map((x, i) => `${MEDALS[i]} ${hx(x[0])} — <b>${nf(x[1])}</b> dona`).join("\n");
  return t + `\n${LINE}\n🟢 Kirim: <b>+${nf(s.inQty)}</b> · 🔴 Chiqim: <b>−${nf(s.outQty)}</b> dona`;
}

// Har kuni belgilangan vaqtda hisobot (REPORT_TIME=20:00, o'chirish: off)
function startReports() {
  const rt = String(process.env.REPORT_TIME || "20:00").trim();
  if (/^off$/i.test(rt)) return;
  const m = rt.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) { console.log("[bot] REPORT_TIME noto‘g‘ri (masalan 20:00) — kunlik hisobot o‘chiq."); return; }
  const fmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: BOT_TZ });
  setInterval(() => {
    try {
      const [hh, mm] = fmt.format(new Date()).split(":").map(Number);
      if (hh !== +m[1] || mm !== +m[2]) return;
      const db = loadDB(), key = dayKey();
      if (db.lastReportDay === key) return;           // bugun yuborilgan
      db.lastReportDay = key; saveDB(db);
      notify(msgReport(db, "KUNLIK HISOBOT", key));
      for (const sm of stockMessages(db.products, "QOLDIQ")) notify(sm);   // har bir model alohida qatorda
    } catch (e) { console.error("[report]", e.message); }
  }, 20 * 1000);
}

// 1 dona og'irligi (gramm): bo'sh yoki 0 = kiritilmagan; noto'g'ri bo'lsa NaN
function parseWeight(v) {
  if (v === undefined || v === null || String(v).trim() === "") return 0;
  const w = Number(String(v).replace(",", "."));
  return Number.isFinite(w) && w >= 0 && w <= 1e6 ? Math.round(w * 1000) / 1000 : NaN;
}
const BAD_WEIGHT = { error: "1 dona og‘irligi noto‘g‘ri (gramm, 0 yoki undan katta son)." };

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

// Yangi noyob kod yaratish (tugma bosilganda)
app.post("/api/barcode/generate", (req, res) => {
  const db = loadDB();
  const code = generateBarcode(db);
  saveDB(db);
  res.json({ barcode: code });
});

// Ixtiyoriy kod uchun rasm: /api/barcode.svg?code=2000000000017
app.get("/api/barcode.svg", (req, res) => {
  let code = String(req.query.code || "").trim();
  if (/^\d{12}$/.test(code)) code = "0" + code;
  if (!isValidEAN13(code)) return res.status(400).send("Faqat EAN-13 / UPC-A.");
  res.type("image/svg+xml").send(ean13Svg(code));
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
  const { name, barcode, packageQty, stock, location, weightPerPiece } = req.body || {};
  if (!name || !String(name).trim() || !Number.isInteger(Number(packageQty)) || Number(packageQty) < 1 || Number(packageQty) > 1e6) {
    return res.status(400).json({ error: "Mahsulot nomi va qadoqdagi dona sonini to‘g‘ri kiriting." });
  }
  if (Number(stock) > MAX_QTY) return res.status(400).json({ error: "Qoldiq juda katta." });
  const wpp = parseWeight(weightPerPiece);
  if (Number.isNaN(wpp)) return res.status(400).json(BAD_WEIGHT);
  const db = loadDB();
  let code = String(barcode || "").trim();
  if (code.length > 64) return res.status(400).json({ error: "Shtrix-kod juda uzun (64 belgigacha)." });
  let generated = false;
  if (!code) { code = generateBarcode(db); generated = true; }   // kod kiritilmasa — avtomatik yaratiladi
  else if (db.products.some(p => p.barcode === code)) {
    return res.status(409).json({ error: "Bu shtrix-kod avval ro‘yxatdan o‘tgan." });
  }
  const p = {
    id: makeId(), name: String(name).trim().slice(0, 200), barcode: code, generated,
    packageQty: Number(packageQty), stock: Math.max(0, Math.floor(Number(stock) || 0)),
    location: String(location || "").trim().slice(0, 100), weightPerPiece: wpp, createdAt: new Date().toISOString()
  };
  db.products.push(p); saveDB(db);
  tryNotify(() => msgNewProduct(p));
  res.json({ ...p, barcodeImage: `/api/products/${p.id}/barcode.svg`, labelUrl: `/label/${p.id}` });
});

/* ---------- Tahrirlash / o'chirish (CRUD) ---------- */
app.put("/api/products/:id", (req, res) => {
  const db = loadDB();
  const p = db.products.find(x => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "Tovar topilmadi." });
  const { name, barcode, packageQty, stock, location, weightPerPiece } = req.body || {};

  const newName = name === undefined ? p.name : String(name).trim().slice(0, 200);
  const newQty = packageQty === undefined ? p.packageQty : Number(packageQty);
  if (!newName || !Number.isInteger(newQty) || newQty < 1 || newQty > 1e6) {
    return res.status(400).json({ error: "Mahsulot nomi va qadoqdagi dona sonini to‘g‘ri kiriting." });
  }
  let code = barcode === undefined ? p.barcode : String(barcode).trim();
  if (!code) code = p.barcode;
  if (code.length > 64) return res.status(400).json({ error: "Shtrix-kod juda uzun (64 belgigacha)." });
  if (code !== p.barcode && db.products.some(x => x.id !== p.id && x.barcode === code)) {
    return res.status(409).json({ error: "Bu shtrix-kod boshqa tovarga biriktirilgan." });
  }
  let newStock = p.stock;
  if (stock !== undefined && String(stock).trim() !== "") {
    newStock = Math.floor(Number(stock));
    if (!Number.isFinite(newStock) || newStock < 0 || newStock > MAX_QTY) return res.status(400).json({ error: "Qoldiq 0 dan 1 000 000 000 gacha bo‘lishi kerak." });
  }

  // qoldiq qo'lda o'zgartirilsa — jurnalga tuzatish yozuvi qo'shiladi (jurnal va qoldiq mos qoladi)
  let newW = p.weightPerPiece || 0;
  if (weightPerPiece !== undefined) {
    newW = parseWeight(weightPerPiece);
    if (Number.isNaN(newW)) return res.status(400).json(BAD_WEIGHT);
  }
  const diff = newStock - p.stock;
  if (diff !== 0) {
    db.movements.unshift({
      id: makeId(), productId: p.id, productName: newName, barcode: code,
      action: diff > 0 ? "IN" : "OUT", unit: "piece", packages: null, quantity: Math.abs(diff),
      before: p.stock, after: newStock, note: "Qoldiq qo‘lda tuzatildi", date: new Date().toISOString()
    });
    db.movements = db.movements.slice(0, 5000);
  }
  const oldP = { name: p.name, barcode: p.barcode, packageQty: p.packageQty, location: p.location || "", weightPerPiece: p.weightPerPiece || 0 };
  const oldStock = p.stock;
  if (code !== p.barcode) p.generated = false;
  Object.assign(p, {
    name: newName, barcode: code, packageQty: newQty, stock: newStock, weightPerPiece: newW,
    location: location === undefined ? p.location : String(location).trim().slice(0, 100)
  });
  saveDB(db);
  if (diff !== 0) tryNotify(() => msgAdjust(p, oldStock, newStock));
  tryNotify(() => msgEdit(oldP, p));
  res.json(p);
});

app.delete("/api/products/:id", (req, res) => {
  const db = loadDB();
  const i = db.products.findIndex(x => x.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Tovar topilmadi." });
  const [p] = db.products.splice(i, 1);   // jurnal tarixi saqlanib qoladi
  saveDB(db);
  tryNotify(() => msgDeleted(p));
  res.json({ ok: true, deleted: p.name });
});

// Jurnalni tozalash (tovar qoldiqlariga tegmaydi)
app.delete("/api/movements", (req, res) => {
  const db = loadDB();
  const removed = db.movements.length;
  db.movements = [];
  saveDB(db);
  if (removed) tryNotify(() => msgLogCleared(removed));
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

/* ---------- PDF: barcha shtrix-kodlar (A4, chop etishga tayyor) ---------- */
function findFont() {
  const c = [
    path.join(__dirname, "fonts", "font.ttf"),            // xohlasangiz o'z shriftingizni shu yerga qo'ying
    path.join(__dirname, "fonts", "DejaVuSans.ttf"),      // loyiha bilan birga keladi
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

// /api/labels.pdf?cols=3&ids=a,b,c  yoki  ?q=qidiruv  (bo'sh bo'lsa — hamma tovar)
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

  // Ustunlar soni ko'paygan sayin yorliq kichrayadi va bir sahifaga ko'proq sig'adi (qog'oz tejaladi).
  // 5-6 ustunda qadoq/joy qatori tushiriladi. Shtrix-kod ~0.29 mm modul (6 ustun) — skanerlar o'qiydi.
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
    // shrift topilmasa, standart shriftda ko'rinmaydigan belgilarni almashtiramiz
    const safe = s => nameFont === "U" ? String(s) : String(s).replace(/[ʻʼ‘’`´]/g, "'").replace(/[^\x20-\xFF]/g, "?");
    const date = new Date().toLocaleDateString("ru-RU");

    list.forEach((p, i) => {
      if (i % per === 0) doc.addPage();
      const k = i % per, x = M + (k % cols) * cw, y = M + Math.floor(k / cols) * ch;

      // kesish uchun nuqtali chiziq
      doc.save().lineWidth(0.4).strokeColor("#bbbbbb").dash(2, { space: 2 }).rect(x + 1, y + 1, cw - 2, ch - 2).stroke().undash().restore();

      // nom (2 qatorgacha)
      doc.fillColor("#000").font(nameFont).fontSize(fsName)
        .text(safe(p.name), x + pad, y + pad, { width: cw - 2 * pad, height: nameH, align: "center", ellipsis: true });

      // shtrix-kod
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

      // qadoq / joy (zich joylashuvda tushiriladi)
      if (showInfo) {
        const info = `${p.packageQty} dona/qadoq` + (p.location ? " • " + p.location : "");
        doc.font(nameFont).fontSize(7).fillColor("#555")
          .text(safe(info), x + pad, y + ch - pad - 8, { width: cw - 2 * pad, align: "center", lineBreak: false, ellipsis: true });
      }

      // sahifa tagligi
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

/* ---------- Kirim / chiqim ---------- */
app.post("/api/scan", (req, res) => {
  const { barcode, action, packages, pieces, grams, note } = req.body || {};
  if (!barcode || !["IN", "OUT"].includes(action)) return res.status(400).json({ error: "Kod yoki amal noto‘g‘ri." });
  const db = loadDB();
  const p = db.products.find(x => x.barcode === String(barcode).trim());
  if (!p) return res.status(404).json({ error: "Bu kod bazada topilmadi. Avval mahsulotga kod biriktiring." });

  // pieces berilsa — donalab (masalan, qaytgan 3 dona); aks holda qadoq bo'yicha
  // birlik: pieces (dona) > grams (tarozida o'lchangan og'irlik) > packages (qadoq, standart)
  const byPiece = pieces !== undefined && pieces !== null && String(pieces).trim() !== "";
  const byGrams = !byPiece && grams !== undefined && grams !== null && String(grams).trim() !== "";
  let count = null, qty, gramsVal = null;
  if (byPiece) {
    qty = Math.floor(Number(pieces));
    if (!Number.isFinite(qty) || qty < 1) return res.status(400).json({ error: "Dona sonini to‘g‘ri kiriting." });
  } else if (byGrams) {
    gramsVal = Number(String(grams).replace(",", "."));
    const w = Number(p.weightPerPiece) || 0;
    if (!Number.isFinite(gramsVal) || gramsVal <= 0) return res.status(400).json({ error: "Og‘irlikni (gramm) to‘g‘ri kiriting." });
    if (w <= 0) return res.status(400).json({ error: "Bu tovarning 1 dona og‘irligi kiritilmagan. Tovarni tahrirlab (✏️) og‘irligini yozing." });
    qty = Math.round(gramsVal / w);
    if (qty < 1) return res.status(400).json({ error: `${gramsVal} g — 1 donadan kam (1 dona = ${w} g).` });
  } else {
    count = Math.max(1, Math.floor(Number(packages) || 1));
    qty = p.packageQty * count;
  }
  const noteTxt = String(note || "").trim() || (byGrams ? `${gramsVal} g ÷ ${p.weightPerPiece} g` : "");
  if (!Number.isFinite(qty) || qty > MAX_QTY || (action === "IN" && p.stock + qty > MAX_QTY)) return res.status(400).json({ error: "Son juda katta." });
  if (action === "OUT" && p.stock < qty) return res.status(400).json({ error: `Qoldiq yetarli emas. Hozir ${p.stock} dona bor, ${qty} dona so‘raldi.` });

  const before = p.stock;
  p.stock += action === "IN" ? qty : -qty;
  const unit = byGrams ? "grams" : byPiece ? "piece" : "package";
  db.movements.unshift({
    id: makeId(), productId: p.id, productName: p.name, barcode: p.barcode,
    action, unit, packages: count, grams: gramsVal, quantity: qty, before, after: p.stock,
    note: noteTxt.slice(0, 200),
    date: new Date().toISOString()
  });
  db.movements = db.movements.slice(0, 5000);
  saveDB(db);
  tryNotify(() => msgMove(p, { action, unit, packages: count, quantity: qty, before, after: p.stock }, noteTxt));
  res.json({ product: p, action, unit, packages: count, grams: gramsVal, quantity: qty, before, after: p.stock });
});

app.get("/api/movements", (req, res) => {
  const n = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 100));
  res.json(loadDB().movements.slice(0, n));
});

/* ---------- Zaxira va saqlash holati ---------- */
app.get("/api/bot", (req, res) => {
  const ago = botState.lastOk ? Math.round((Date.now() - botState.lastOk) / 1000) : null;
  res.json({ enabled: botState.enabled, reason: botState.reason, user: botState.user, lastOkAgo: ago, lastError: botState.lastError, keepAlive: !!process.env.RENDER_EXTERNAL_URL && !/^off$/i.test(process.env.KEEP_ALIVE || "") });
});
app.get("/api/storage", (req, res) => {
  const db = loadDB();
  res.json({ mode: PG_URL ? "postgres" : "file", ephemeral: EPHEMERAL, fresh: freshDB, restoreLocked: !!process.env.ADMIN_KEY, rev: revOf(pgCache), error: pgFail || "", products: db.products.length, movements: db.movements.length, lastBackupAt: db.lastBackupAt || null });
});
app.get("/api/backup", (req, res) => {
  res.set({ "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="ombor-zaxira-${dayKey()}.json"` });
  res.send(JSON.stringify(loadDB(), null, 1));
});
app.post("/api/restore", async (req, res) => {
  const b = req.body || {}, d = b.data;
  if (b.confirm !== "TIKLASH") return res.status(400).json({ error: "Tasdiqlash kerak." });
  if (process.env.ADMIN_KEY) {       // ixtiyoriy himoya: ADMIN_KEY berilsa, tiklash faqat kalit bilan
    const A = Buffer.from(String(b.key || "")), K = Buffer.from(process.env.ADMIN_KEY);
    if (A.length !== K.length || !require("crypto").timingSafeEqual(A, K)) return res.status(403).json({ error: "Admin kaliti noto‘g‘ri." });
  }
  if (!d || typeof d !== "object" || !Array.isArray(d.products) || !Array.isArray(d.movements)) return res.status(400).json({ error: "Zaxira fayli noto‘g‘ri: tovarlar (products) va harakatlar (movements) ro‘yxati kerak." });
  if (d.products.length > 100000 || d.movements.length > 200000) return res.status(400).json({ error: "Zaxira fayli juda katta." });
  if (!d.products.every(p => p && typeof p === "object" && typeof p.id === "string" && p.id && typeof p.name === "string" && typeof p.barcode === "string" && Number.isFinite(Number(p.stock)))) return res.status(400).json({ error: "Zaxiradagi tovarlar noto‘g‘ri (id, name, barcode, stock kerak)." });
  const prev = loadDB();
  try {         // tiklashdan oldin hozirgi bazani saqlab qo'yamiz
    if (PG_URL) await pgPool.query("insert into app_state (key, value, updated_at) values ('db_before_restore', $1::jsonb, now()) on conflict (key) do update set value = excluded.value, updated_at = now()", [JSON.stringify(prev)]);
    else fs.writeFileSync(DB_FILE + ".before-restore", JSON.stringify(prev));
  } catch (e) { return res.status(500).json({ error: "Hozirgi bazani saqlab bo‘lmadi, tiklash to‘xtatildi: " + e.message }); }
  const db = normDB({ counter: Number(d.counter) || 0 });
  db.products = d.products.map(p => ({ ...p, stock: Math.max(0, Math.floor(Number(p.stock))) }));
  db.movements = d.movements.slice(0, 5000);
  freshDB = false; saveDB(db);
  console.log(`[zaxira] tiklandi: ${db.products.length} ta tovar, ${db.movements.length} ta harakat`);
  res.json({ ok: true, products: db.products.length, movements: db.movements.length });
});

app.use("/api", (req, res) => res.status(404).json({ error: "Bunday manzil yo‘q." }));
// Har qanday xato JSON bo'lib qaytadi (HTML sahifa va server yo'llari ko'rinmaydi)
app.use((err, req, res, next) => {
  const code = err && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (code >= 500) console.error("[xato]", req.method, req.url, "—", err && err.message);
  if (res.headersSent) return next(err);
  res.status(code).json({ error: code < 500 ? "So‘rov noto‘g‘ri (JSON xato yoki juda katta)." : "Server xatosi: " + (err && err.message) });
});

process.on("unhandledRejection", e => console.error("[xato] unhandledRejection:", (e && e.stack) || e));
process.on("uncaughtException", e => console.error("[xato] uncaughtException:", (e && e.stack) || e));
const httpServer = app.listen(PORT, "0.0.0.0", err => {
  if (err) return;   // Express 5 xatoni shu yerga ham uzatadi; u pastdagi "error" ishlovchisida ko'rsatiladi
  console.log(`Telefon ombor ilovasi ishga tushdi: http://127.0.0.1:${PORT}  (Node ${process.version})`);
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, async () => {      // Docker/pm2 to'xtatganda oxirgi (yig'ilgan) xabarlar ketib ulgursin
    try { flushLines(); await Promise.race([_nq, new Promise(r => setTimeout(r, 4000))]); } catch (e) { /* chiqamiz */ }
    try { await storageFlush(); } catch (e) { /* chiqamiz */ }
    process.exit(0);
  });
}
httpServer.on("error", e => {
  if (e.code === "EADDRINUSE") console.error(`❌ ${PORT}-port band: eski server hali ishlayapti. Avval uni to‘xtating (boshqa terminal / Docker / eski jarayon), keyin qayta ishga tushiring.`);
  else console.error("❌ Server xatosi:", e.message);
  process.exit(1);
});

// Telefon kamerasi HTTPS (yoki localhost) talab qiladi.
// key.pem va cert.pem fayllari bo'lsa, HTTPS ham 3443 portda ochiladi.
const KEY_FILE = path.join(__dirname, "key.pem");
const CERT_FILE = path.join(__dirname, "cert.pem");
if (fs.existsSync(KEY_FILE) && fs.existsSync(CERT_FILE)) {
  require("https")
    .createServer({ key: fs.readFileSync(KEY_FILE), cert: fs.readFileSync(CERT_FILE) }, app)
    .listen(3443, "0.0.0.0", () => console.log("HTTPS (kamera uchun): https://<kompyuter-IP>:3443"));
}

/* ======================================================================
 * TELEGRAM BOT (tugmasiz, faqat chiroyli matnli buyruqlar + avtomatik xabarlar)
 *
 * .env yoki muhit o'zgaruvchilari:
 *   BOT_TOKEN=123456:ABC...          (@BotFather beradi)
 *   ALLOWED_IDS=111111111,222222222  (ruxsat berilgan Telegram ID lar)
 *   ixtiyoriy: LOW_STOCK=10 (kam qoldiq chegarasi), REPORT_TIME=20:00 (off = o'chiq), BOT_TZ=Asia/Tashkent
 * ====================================================================== */
function startTelegramBot() {
  "use strict";
  const TOKEN = process.env.BOT_TOKEN;
  if (!TOKEN) { botState.reason = "BOT_TOKEN berilmagan — Render → Environment bo‘limiga BOT_TOKEN va ALLOWED_IDS ni qo‘shing (.env fayli GitHub’ga yuklanmaydi)"; console.log("[bot] BOT_TOKEN berilmagan — Telegram boti o‘chiq. (.env faylini va uning server.js bilan bir papkada ekanini tekshiring)"); return; }
  if (typeof fetch !== "function" || typeof AbortSignal.timeout !== "function") {
    console.error(`[bot] Node ${process.version} eski. Telegram boti uchun Node 18 yoki yangiroq kerak.`); return;
  }
  const ALLOWED = new Set(adminIds());
  if (!ALLOWED.size) console.log("[bot] ALLOWED_IDS bo‘sh: hamma rad etiladi, lekin o‘z ID sini ko‘rsatadi. ID ni .env ga yozing.");
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const reply = (chat, text) => sendText(chat, text);
  const replyMany = async (chat, msgs) => { for (const m of [].concat(msgs)) await reply(chat, m); };

  const HELP =
    `👋 <b>OMBOR BOTI</b>\n${LINE}\n` +
    `📲 Har bir amal shu yerga <b>avtomatik</b> keladi:\n` +
    `🟢 kirim · 🔴 chiqim · 🟡 tuzatish · 🆕 yangi tovar · 🗑 o‘chirildi\n` +
    `⚠️ Qoldiq <b>${LOW_STOCK}</b> dona va undan kam bo‘lsa — ogohlantirish\n` +
    `📊 Har kuni <b>${hx(process.env.REPORT_TIME || "20:00")}</b> da kunlik hisobot\n${LINE}\n` +
    `<b>Buyruqlar:</b>\n` +
    `/qoldiq — <b>barcha modellar</b> qoldig‘i (har biri alohida qatorda)\n/qoldiq <i>nom</i> — tanlangan modellar\n/kam — kam qolgan tovarlar\n/jurnal <i>[son]</i> — oxirgi harakatlar\n` +
    `/hisobot — bugungi hisobot\n/top — 7 kunlik eng ko‘p chiqqanlar\n/ping — bot tirikmi`;

  function cmdQoldiq(arg) {
    const db = loadDB(), q = arg.toLowerCase();
    if (!db.products.length) return "📦 Omborda tovar yo‘q";
    if (!q) return stockMessages(db.products, "QOLDIQ");
    const list = db.products.filter(p => p.name.toLowerCase().includes(q) || p.barcode.includes(q) || (p.location || "").toLowerCase().includes(q));
    return list.length ? stockMessages(list, `«${hx(arg)}»`) : `🔍 «${hx(arg)}» topilmadi`;
  }
  function cmdKam() {
    const low = loadDB().products.filter(p => p.stock <= LOW_STOCK);
    return low.length ? stockMessages(low, "KAM QOLGAN") : `✅ Hamma tovar yetarli (chegara: ${LOW_STOCK} dona)`;
  }
  function cmdJurnal(arg) {
    const n = Math.min(30, Math.max(1, parseInt(arg, 10) || 12)), m = loadDB().movements.slice(0, n);
    if (!m.length) return "🧾 Jurnal bo‘sh";
    const today = dayKey();
    return `🧾 <b>OXIRGI ${m.length} TA AMAL</b>\n${LINE}\n` + m.map(x => {
      const inn = x.action === "IN", adj = x.note && /tuzatildi/.test(x.note);
      const when = dayKey(x.date) === today ? hhmm(x.date) : `${ddmm(x.date)} ${hhmm(x.date)}`;
      return `${adj ? "🟡" : inn ? "🟢" : "🔴"} <code>${when}</code> ${hx(clip(x.productName, 22))} <b>${inn ? "+" : "−"}${nf(x.quantity)}</b> ${nf(x.before)}➜<b>${nf(x.after)}</b>`;
    }).join("\n");
  }

  async function onMessage(m) {
    const chat = m.chat.id, uid = m.from && m.from.id, text = (m.text || "").trim();
    if (!ALLOWED.has(String(uid))) {
      return reply(chat, `⛔ <b>Ruxsat yo‘q</b>\nSizning Telegram ID: <code>${uid}</code>\nAdmin bu raqamni <code>ALLOWED_IDS</code> ga qo‘shishi kerak.`);
    }
    if (!text.startsWith("/")) return reply(chat, "Buyruqlar ro‘yxati: /help");
    const sp = text.indexOf(" ");
    const cmd = (sp < 0 ? text : text.slice(0, sp)).split("@")[0].toLowerCase(), arg = sp < 0 ? "" : text.slice(sp + 1).trim();
    switch (cmd) {
      case "/start": case "/help": return reply(chat, HELP);
      case "/qoldiq": return replyMany(chat, cmdQoldiq(arg));
      case "/kam": return replyMany(chat, cmdKam());
      case "/jurnal": return reply(chat, cmdJurnal(arg));
      case "/hisobot": { const db = loadDB(); return replyMany(chat, [msgReport(db, "BUGUNGI HISOBOT", dayKey()), ...stockMessages(db.products, "QOLDIQ")]); }
      case "/top": return reply(chat, msgTop(loadDB()));
      case "/ping": return reply(chat, `🏓 <b>Ishlayapti</b> · 🕐 ${hhmm()} · Node ${process.version}`);
      default: return reply(chat, "Noma’lum buyruq. /help");
    }
  }

  (async function main() {
    let me = null;
    for (let i = 1; !me; i++) {                      // getMe — token va ulanish tekshiruvi
      try {
        me = await tgCall("getMe");
        await tgCall("deleteWebhook").catch(() => {});
        botState.enabled = true; botState.user = me.username; botState.started = Date.now(); botState.reason = "";
        console.log(`[bot] ishga tushdi: @${me.username}  (ruxsat berilgan ID lar: ${ALLOWED.size})`);
      } catch (e) {
        botState.reason = e.code === 401 ? "BOT_TOKEN noto‘g‘ri yoki bekor qilingan" : "Telegramga ulanib bo‘lmadi: " + e.message;
        console.error(`[bot] ${e.code === 401 ? "BOT_TOKEN noto‘g‘ri yoki bekor qilingan (@BotFather da tekshiring)" : "Telegramga ulanib bo‘lmadi: " + e.message}${i > 1 ? ` (urinish ${i})` : ""}`);
        await sleep(Math.min(30000, 3000 * i));
      }
    }
    try { startReports(); } catch (e) { console.error("[bot] kunlik hisobot ishga tushmadi:", e.message); }
    if (!/^off$/i.test(process.env.STARTUP_MSG || "")) notify(`🟢 <b>Ombor boti ishga tushdi</b> · 🕐 ${hhmm()}`);
    let offset = 0, fails = 0, lastMsg = "";
    for (;;) {
      try {
        const ups = await tgCall("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, 25000 + TG_TIMEOUT);
        botState.lastOk = Date.now(); botState.lastError = "";
        if (fails) { console.log(`[bot] aloqa tiklandi (${fails} marta xato bo‘lgan edi)`); fails = 0; lastMsg = ""; }
        for (const u of ups) {
          offset = u.update_id + 1;
          if (!u.message) continue;
          try { await onMessage(u.message); }
          catch (e) { console.error("[bot] xato:", e.message); await reply(u.message.chat.id, "⚠️ Xatolik: " + hx(e.message)).catch(() => {}); }
        }
      } catch (e) {
        fails++;
        const msg = e.code === 401 ? "BOT_TOKEN noto‘g‘ri yoki bekor qilingan (@BotFather da tekshiring)"
          : e.code === 409 ? "Shu bot boshqa joyda ham ishlayapti (eski server, Docker yoki boshqa kompyuter). Faqat bittasi ishlashi kerak"
          : e.message;
        if (msg !== lastMsg || fails % 10 === 0) console.error(`[bot] ${msg}${fails > 1 ? ` (takror: ${fails})` : ""}`);
        lastMsg = msg; botState.lastError = msg;
        await sleep(Math.min(30000, 2000 * fails));   // 2s, 4s, 6s ... 30s
      }
    }
  })();
}

// Kuniga bir marta (va har ishga tushganda, agar 20 soatdan oshgan bo'lsa) zaxira faylni Telegramdagi adminlarga yuboradi.
// Bu — server/baza yo'qolsa ham ma'lumotni tiklash uchun tashqi nusxa. O'chirish: BACKUP_TELEGRAM=off
function startBackupJob() {
  if (!process.env.BOT_TOKEN || /^off$/i.test(process.env.BACKUP_TELEGRAM || "")) return;
  if (typeof fetch !== "function" || typeof FormData !== "function" || typeof Blob !== "function") return;
  const run = async () => {
    try {
      const ids = adminIds(), db = loadDB();
      if (!ids.length || !db.products.length) return;                       // bo'sh bazani yubormaymiz
      if (db.lastBackupAt && Date.now() - Date.parse(db.lastBackupAt) < 20 * 3600 * 1000) return;
      const json = JSON.stringify(db, null, 1); let sent = 0;
      for (const id of ids) {
        const f = new FormData();
        f.append("chat_id", id);
        f.append("caption", `💾 Ombor zaxirasi · ${ddmmyyyy()} ${hhmm()}\n${db.products.length} ta tovar, ${db.movements.length} ta harakat`);
        f.append("document", new Blob([json], { type: "application/json" }), `ombor-zaxira-${dayKey()}.json`);
        const r = await fetch(`${TG_BASE}/bot${process.env.BOT_TOKEN}/sendDocument`, { method: "POST", body: f, signal: AbortSignal.timeout(60000) });
        if (r.ok) sent++; else console.error("[zaxira] Telegram javobi:", r.status);
      }
      if (sent) { const d2 = loadDB(); d2.lastBackupAt = new Date().toISOString(); saveDB(d2); console.log("[zaxira] Telegramga yuborildi:", sent); }
    } catch (e) { console.error("[zaxira]", e.message); }
  };
  setTimeout(run, 30 * 1000); setInterval(run, 60 * 60 * 1000);
}
storageReady.then(() => { startTelegramBot(); startBackupJob(); }).catch(e => { botState.reason = "Baza ulanmagani uchun bot ishga tushmadi: " + e.message; });

// Render bepul tarifi 15 daqiqa so'rov bo'lmasa servisni "uxlatadi" — shunda bot (long polling) va kunlik hisobot to'xtaydi.
// Shuning uchun servis vaqti-vaqti bilan o'ziga so'rov yuboradi. Render RENDER_EXTERNAL_URL ni o'zi beradi. O'chirish: KEEP_ALIVE=off
(function startKeepAlive() {
  const url = process.env.RENDER_EXTERNAL_URL;
  if (!url || /^off$/i.test(process.env.KEEP_ALIVE || "") || typeof fetch !== "function") return;
  const every = Math.max(0.05, Number(process.env.KEEP_ALIVE_MIN) || 9) * 60 * 1000;
  setInterval(() => { fetch(url.replace(/\/$/, "") + "/healthz", { signal: AbortSignal.timeout(20000) }).catch(e => console.error("[keep-alive]", e.message)); }, every);
  console.log(`[keep-alive] har ${Math.round(every / 60000 * 10) / 10} daqiqada o‘ziga so‘rov yuboradi (uxlab qolmasligi uchun). O‘chirish: KEEP_ALIVE=off`);
})();
