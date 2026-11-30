import { useCallback, useEffect, useRef, useState } from "react";
import { AppCtx } from "./context.js";
import { get, post } from "./api.js";
import { nf, playBeep, snd } from "./utils.js";
import { Header, Nav, Ticker, Toast, UndoBar } from "./components/Layout.jsx";
import Scanner from "./components/Scanner.jsx";
import ProductModal from "./components/ProductModal.jsx";
import ScanTab from "./tabs/ScanTab.jsx";
import AddTab from "./tabs/AddTab.jsx";
import ListTab from "./tabs/ListTab.jsx";
import LogTab from "./tabs/LogTab.jsx";
import ReportTab from "./tabs/ReportTab.jsx";

export default function App() {
  const [tab, setTab] = useState("scan");
  const [products, setProducts] = useState([]);
  const [moves, setMoves] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [netErr, setNetErr] = useState("");
  const [store, setStore] = useState(null);
  const [bot, setBot] = useState(null);
  const [toastS, setToastS] = useState({ text: "", type: "ok", show: false });
  const [undo, setUndo] = useState(null);
  const [undoOn, setUndoOn] = useState(false);
  const [scanner, setScanner] = useState(null);
  const [modal, setModal] = useState(null);
  const [sound, setSound] = useState(true);
  const [incoming, setIncoming] = useState(null);
  const toastT = useRef(), undoT = useRef(), seq = useRef(0), scanAction = useRef(null);

  /* ---------- Ma'lumot ---------- */
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    try {
      const [p, m] = await Promise.all([get("/api/products"), get("/api/movements?limit=500")]);
      if (id !== seq.current) return;
      setProducts(p); setMoves(m); setNetErr(""); setLoaded(true);
    } catch (e) { if (id === seq.current) setNetErr(e.message); }
  }, []);
  const loadStorage = useCallback(async () => {
    try { setStore(await get("/api/storage")); } catch { setStore(null); }
    try { setBot(await get("/api/bot")); } catch { setBot(null); }
  }, []);

  useEffect(() => {
    refresh(); loadStorage();
    const a = setInterval(() => { if (!document.hidden) refresh(); }, 30000);   // boshqa qurilmadagi o'zgarishlar ko'rinsin
    const b = setInterval(() => { if (!document.hidden) loadStorage(); }, 60000);
    const vis = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", vis); window.addEventListener("focus", vis);
    return () => { clearInterval(a); clearInterval(b); document.removeEventListener("visibilitychange", vis); window.removeEventListener("focus", vis); };
  }, [refresh, loadStorage]);

  /* ---------- Yordamchilar ---------- */
  const toast = useCallback((text, type = "ok") => {
    setToastS({ text, type, show: true });
    clearTimeout(toastT.current); toastT.current = setTimeout(() => setToastS(s => ({ ...s, show: false })), 3000);
  }, []);
  const goTab = useCallback(t => {
    setTab(t); window.scrollTo({ top: 0, behavior: "smooth" });
    if (t !== "add") refresh();
    if (t === "profile") loadStorage();
  }, [refresh, loadStorage]);
  const offerUndo = useCallback((r, action) => {
    const inn = action === "IN";
    setUndo({ k: Date.now(), barcode: r.product.barcode, qty: r.quantity, action: inn ? "OUT" : "IN", name: r.product.name, label: (inn ? "▲ " : "▼ ") + r.product.name + " " + (inn ? "+" : "−") + nf(r.quantity) });
    setUndoOn(true); clearTimeout(undoT.current); undoT.current = setTimeout(() => setUndoOn(false), 8000);
  }, []);
  async function doUndo() {
    const o = undo; if (!o) return;
    setUndoOn(false); clearTimeout(undoT.current);
    try {
      const r = await post("/api/scan", { barcode: o.barcode, action: o.action, pieces: o.qty, note: "Bekor qilindi (xato kiritilgan)" });
      playBeep(true); toast("Bekor qilindi: " + o.name + " → qoldiq " + nf(r.after)); refresh();
    } catch (e) { toast("Bekor qilib bo‘lmadi: " + e.message, "err"); }
  }
  const openScanner = useCallback(cb => setScanner({ cb }), []);
  const openModal = useCallback((mode, product) => setModal({ mode, product }), []);
  function toggleSound() { const on = !sound; snd.on = on; setSound(on); if (on) playBeep(true); }

  /* ---------- Klaviatura: / qidiruv, Ctrl+Enter KIRIM, Shift+Enter CHIQIM, Esc yopish ---------- */
  useEffect(() => {
    const h = e => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || ""));
      if (e.key === "Escape") { setModal(null); setScanner(null); return; }
      if (modal || scanner) return;
      if (e.key === "/" && !typing) { e.preventDefault(); goTab("list"); setTimeout(() => { const q = document.getElementById("q"); q && q.focus(); }, 60); return; }
      if (e.key === "Enter" && (e.ctrlKey || e.shiftKey) && tab === "scan") { e.preventDefault(); scanAction.current && scanAction.current(e.ctrlKey ? "IN" : "OUT"); }
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [tab, modal, scanner, goTab]);

  /* ---------- Ogohlantirish chizig'i ---------- */
  let warn = "";
  if (netErr && !loaded) warn = "✖ Serverga ulanib bo‘lmadi: " + netErr;
  else if (netErr) warn = "⚠ Aloqa uzildi, ma’lumot eskirgan bo‘lishi mumkin: " + netErr;
  else if (store && store.ephemeral) warn = "⚠ DIQQAT: server ma’lumotni vaqtinchalik xotirada saqlayapti. Render uni har deploy, qayta ishga tushish yoki uyqudan keyin O‘CHIRIB yuboradi. Doimiy baza (Postgres) ulang va hozir zaxira nusxa oling!";
  else if (store && store.error) warn = "⚠ Ma’lumot bazaga yozilmadi: " + store.error;
  else if (store && store.fresh && store.products === 0) warn = "ℹ Baza yangi (bo‘sh) yaratilgan. Eski ma’lumotingiz bo‘lsa: Hisobot › Zaxiradan tiklash.";
  else if (bot && !bot.enabled) warn = "✖ Telegram bot o‘chiq — " + (bot.reason || "noma’lum sabab");

  const ctx = { products, moves, store, bot, refresh, loadStorage, toast, goTab, offerUndo, openScanner, openModal };
  return (
    <AppCtx.Provider value={ctx}>
      <Toast t={toastS} />
      <UndoBar undo={undo} on={undoOn} onUndo={doUndo} />
      <div className="stripe" />
      <Header tab={tab} sound={sound} onSound={toggleSound} onAdd={() => goTab("add")} />
      <Ticker products={products} />
      <Nav tab={tab} onTab={goTab} onCam={() => { goTab("scan"); openScanner(code => setIncoming({ code, n: Date.now() })); }} />
      <main>
        <div id="warn" className="warn" style={{ display: warn ? "block" : "none" }}>{warn}</div>
        <ScanTab active={tab === "scan"} incoming={incoming} actionRef={scanAction} />
        <AddTab active={tab === "add"} />
        <ListTab active={tab === "list"} />
        <LogTab active={tab === "log"} />
        <ReportTab active={tab === "profile"} />
      </main>
      {modal && <ProductModal key={modal.mode + modal.product.id} mode={modal.mode} product={modal.product} onClose={() => setModal(null)} />}
      {scanner && <Scanner onClose={() => setScanner(null)} onResult={code => { const cb = scanner.cb; setScanner(null); cb(String(code).trim()); }} />}
    </AppCtx.Provider>
  );
}
