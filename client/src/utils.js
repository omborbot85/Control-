export const LOW = 10;
export const nf = n => Number(n).toLocaleString("ru-RU");
export const fmtN = (n, d = 2) => Number(n).toLocaleString("ru-RU", { maximumFractionDigits: d });
export const lv = n => (n <= 0 ? "z" : n <= LOW ? "r" : n <= LOW * 3 ? "a" : "g");
export const fmtTime = d => new Date(d).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

export function loadJSON(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || "null"); return v == null ? fallback : v; } catch { return fallback; }
}
export function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* xotira to'la yoki o'chiq */ } }

/* ---------- Ovoz ---------- */
export const snd = { on: true, ac: null };
export function playBeep(ok = true) {
  if (!snd.on) return;
  try {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return;
    if (!snd.ac) snd.ac = new C();
    if (snd.ac.state === "suspended") snd.ac.resume();
    const ac = snd.ac, o = ac.createOscillator(), g = ac.createGain();
    o.type = "sine"; o.frequency.value = ok ? 1200 : 350;
    g.gain.setValueAtTime(0.1, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.15);
    o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.15);
  } catch { /* ovoz muhim emas */ }
}

/* ---------- Boshlang'ich qoldiq kalkulyatori: 12*50+30, 5q (q = qadoq) ---------- */
export function calcEval(src, q = 1) {
  const s = String(src).replace(/(\d|\)|\.)\s*[qQ]\b/g, "$1*" + q).replace(/\b[qQ]\b/g, String(q))
    .replace(/[×xX*]/g, "*").replace(/[÷:/]/g, "/").replace(/[−–]/g, "-").replace(/,/g, ".").replace(/\s+/g, "");
  if (!s) return null;
  if (!/^[0-9+\-*/().]+$/.test(s)) throw new Error("Faqat raqam, + − × ÷ ( ) va q (qadoq) ishlating");
  let i = 0; const pk = () => s[i];
  const expr = () => { let v = term(); while (pk() === "+" || pk() === "-") { const o = s[i++], r = term(); v = o === "+" ? v + r : v - r; } return v; };
  const term = () => { let v = unary(); while (pk() === "*" || pk() === "/") { const o = s[i++], r = unary(); if (o === "/" && r === 0) throw new Error("0 ga bo‘lib bo‘lmaydi"); v = o === "*" ? v * r : v / r; } return v; };
  const unary = () => { if (pk() === "-") { i++; return -unary(); } if (pk() === "+") { i++; return unary(); } return atom(); };
  const atom = () => {
    if (pk() === "(") { i++; const v = expr(); if (pk() !== ")") throw new Error("Qavs yopilmagan"); i++; return v; }
    const m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i)); if (!m) throw new Error("Ifoda noto‘g‘ri"); i += m[0].length; return parseFloat(m[0]);
  };
  const v = expr(); if (i < s.length) throw new Error("Ifoda noto‘g‘ri");
  if (!Number.isFinite(v)) throw new Error("Natija noto‘g‘ri");
  return v;
}
export function calcVal(src, q) {
  const v = calcEval(src, q); if (v === null) return 0;
  if (v < 0) throw new Error("Qoldiq manfiy bo‘lishi mumkin emas");
  return Math.floor(v + 1e-9);
}

/* ---------- Konfetti + tebranish ---------- */
export function burst(kind) {
  try { navigator.vibrate && navigator.vibrate(kind === "err" ? [60, 40, 60] : 25); } catch { /* */ }
  if (kind === "err" || (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
  const cols = kind === "IN" ? ["#3ddc84", "#ffd60a", "#5ad1ff", "#111"] : ["#ff5a4d", "#ff8fb8", "#ffd60a", "#111"];
  const x0 = innerWidth / 2, y0 = innerHeight * 0.55;
  for (let i = 0; i < 28; i++) {
    const e = document.createElement("i"); e.className = "cf"; e.style.background = cols[i % cols.length];
    e.style.left = x0 + "px"; e.style.top = y0 + "px"; document.body.appendChild(e);
    const a = Math.random() * Math.PI * 2, v = 90 + Math.random() * 190, dx = Math.cos(a) * v, dy = Math.sin(a) * v - 120;
    e.animate([{ transform: "translate(0,0) rotate(0deg)", opacity: 1 }, { transform: `translate(${dx}px,${dy + 260}px) rotate(${Math.round(Math.random() * 720)}deg)`, opacity: 0 }],
      { duration: 900 + Math.random() * 400, easing: "cubic-bezier(.2,.7,.4,1)" }).onfinish = () => e.remove();
  }
}
