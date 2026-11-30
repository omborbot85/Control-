import { useEffect, useRef, useState } from "react";
import { useApp } from "../context.js";
import { get, post } from "../api.js";
import { nf, lv, LOW, playBeep, burst, loadJSON, saveJSON } from "../utils.js";
import { CountUp, MoveRow, Converter, Empty } from "../components/bits.jsx";

export default function ScanTab({ active, incoming, actionRef }) {
  const { products, moves, refresh, toast, offerUndo, openScanner, openModal } = useApp();
  const [code, setCode] = useState("");
  const [unit, setUnit] = useState("package");
  const [qty, setQty] = useState("1");
  const [found, setFound] = useState(null);
  const [notFound, setNotFound] = useState(false);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState(() => loadJSON("lastCode", { c: "", n: "" }));
  const [recent, setRecent] = useState(() => loadJSON("recentCodes", []));
  const codeRef = useRef(null), qtyRef = useRef(null), lock = useRef(false), reqId = useRef(0), checked = useRef("");

  useEffect(() => saveJSON("lastCode", last), [last]);
  useEffect(() => saveJSON("recentCodes", recent), [recent]);

  function remember(c, n) {
    if (!c) return;
    setLast(l => ({ c, n: n === undefined ? (l.c === c ? l.n : "") : n }));
    setRecent(r => {
      const old = r.find(x => x.c === c);
      return [{ c, n: n === undefined ? (old ? old.n : "") : n }, ...r.filter(x => x.c !== c)].slice(0, 6);
    });
  }

  async function checkCode(raw) {
    const c = (raw || "").trim(); if (!c) return;
    const id = ++reqId.current; checked.current = c; remember(c);
    try {
      const p = await get("/api/products/by-barcode/" + encodeURIComponent(c));
      if (id !== reqId.current) return;
      setFound(p); setNotFound(false); remember(c, p.name); playBeep(true);
      setMsg({ ok: true, body: <>✅ <b>Topildi:</b> {p.name} ({nf(p.stock)} dona)</> });
      setTimeout(() => { qtyRef.current && qtyRef.current.focus(); qtyRef.current && qtyRef.current.select(); }, 0);
    } catch (e) {
      if (id !== reqId.current) return;
      setFound(null); setNotFound(true); remember(c, ""); playBeep(false);
      setMsg({ ok: false, body: "❌ " + e.message });
    }
  }

  // nav'dagi kamera tugmasi yoki tashqaridan kelgan kod
  useEffect(() => { if (incoming) { setCode(incoming.code); checkCode(incoming.code); } }, [incoming]); // eslint-disable-line

  async function scan(action) {
    if (lock.current) return;
    const c = code.trim(), n = parseFloat(String(qty).replace(",", "."));
    if (!c) { setMsg({ ok: false, body: "❌ Avval shtrix-kodni skanerlang yoki yozing." }); playBeep(false); return; }
    if (!(n > 0)) { setMsg({ ok: false, body: "❌ Miqdorni kiriting (0 dan katta son)." }); playBeep(false); return; }
    lock.current = true; setBusy(true);
    try {
      remember(c);
      const body = { barcode: c, action };
      if (unit === "grams") body.grams = qty; else if (unit === "piece") body.pieces = qty; else body.packages = qty;
      const r = await post("/api/scan", body), inn = action === "IN";
      playBeep(true);
      setMsg({
        ok: true, body: <>
          ✅ <b>{inn ? "KIRIM QILINDI" : "CHIQIM QILINDI"}</b><br />
          📦 <b>Tovar:</b> {r.product.name}<br />
          🔢 <b>O‘zgarish:</b> {inn ? "+" : "-"}{nf(r.quantity)} dona{r.grams ? " (" + r.grams + " g)" : ""}<br />
          📊 <b>Qoldiq:</b> {nf(r.before)} ➔ <b>{nf(r.after)}</b> dona
        </>,
      });
      toast(`${inn ? "▲ KIRIM" : "▼ CHIQIM"}: ${r.product.name} — ${nf(r.quantity)} dona. Qoldiq: ${nf(r.before)} → ${nf(r.after)}`);
      remember(c, r.product.name); burst(action); offerUndo(r, action);
      setCode(""); setQty("1"); setFound(null); setNotFound(false); checked.current = "";
      refresh(); codeRef.current && codeRef.current.focus();
    } catch (e) {
      playBeep(false); burst("err"); setMsg({ ok: false, body: "❌ " + e.message }); toast(e.message, "err");
    } finally { lock.current = false; setBusy(false); }
  }
  actionRef.current = scan;

  const live = found ? products.find(p => p.id === found.id) || found : null;
  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const today = moves.reduce((a, m) => { if (new Date(m.date) >= d0) m.action === "IN" ? a.i++ : a.o++; return a; }, { i: 0, o: 0 });
  const pick = (u, v) => { setUnit(u); setQty(String(v)); };

  return (
    <section id="scan" className={active ? "on" : ""}>
      <div className="stats">
        <div className="st"><i className="fa-solid fa-cubes" /><b><CountUp value={products.length} /></b><span>Tovar turi</span></div>
        <button className="st g" onClick={() => { if (last.c) { setCode(last.c); checkCode(last.c); toast("Kod skanerga yozildi: " + last.c); } }} title="Bosing: kod skanerga qayta yoziladi">
          <i className="fa-solid fa-rotate-left" /><b>{last.c || "—"}</b><em>{last.c ? (last.n || "Nomi noma’lum") : "Hali kod yo‘q"}</em><span>Oxirgi kod · bosing</span>
        </button>
        <div className="st r"><i className="fa-solid fa-triangle-exclamation" /><b><CountUp value={products.filter(p => p.stock <= LOW).length} /></b><span>Kam qolgan</span></div>
      </div>

      <div className="card">
        <div className="h3"><i className="fa-solid fa-barcode" /> Skaner</div>
        <label>Shtrix-kod</label>
        <div className="scan-container">
          <div className="scan-icon-box" onClick={() => openScanner(c => { setCode(c); checkCode(c); })} title="Kamerani ochish"><i className="fa-solid fa-camera" /></div>
          <div className="scan-inputs">
            <input ref={codeRef} value={code} inputMode="numeric" placeholder="SKANERLANG / YOZING"
              onChange={e => { const v = e.target.value; setCode(v); if (found && v.trim() !== found.barcode) setFound(null); if (notFound) setNotFound(false); }}
              onKeyDown={e => { if (e.key === "Enter" && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); checkCode(code); } }}
              onBlur={() => { const c = code.trim(); if (c && c !== checked.current) checkCode(c); }} />
            <div className="barcode-mini" />
          </div>
        </div>
        {recent.length > 0 && <div className="rc-h" style={{ display: "block" }}>So‘nggi kodlar — bosing</div>}
        <div className="recent">
          {recent.map(x => (
            <button key={x.c} type="button" className="rc" onClick={() => { setCode(x.c); checkCode(x.c); codeRef.current && codeRef.current.focus(); }}>
              <b>{x.c}</b><span>{x.n || "nomi noma’lum"}</span>
            </button>
          ))}
        </div>

        <div className="product-details">
          <div className="small" style={{ margin: 0 }}>MAHSULOT</div>
          <div className="p-title">{live ? live.name : notFound ? "Topilmadi" : "Tanlanmagan"}</div>
          <div className="chips">
            {live ? <>
              <span className="chip"><i className="fa-solid fa-barcode" />{live.barcode}</span>
              <span className="chip"><i className="fa-solid fa-location-dot" />{live.location || "—"}</span>
              <span className="chip"><i className="fa-solid fa-box" />{live.packageQty || 1} dona/qadoq</span>
              {live.weightPerPiece ? <span className="chip"><i className="fa-solid fa-weight-scale" />{live.weightPerPiece} g/dona</span> : null}
              <span className={"chip st " + lv(live.stock)}>{nf(live.stock)} dona</span>
            </> : notFound ? <span className="chip"><i className="fa-solid fa-circle-xmark" />Kod bazada topilmadi</span>
              : <span className="chip"><i className="fa-solid fa-circle-info" />Kodni skanerlang</span>}
          </div>
        </div>

        <label>Miqdor birligi</label>
        <div className="units-grid">
          {[["package", "Qadoq"], ["piece", "Dona"], ["grams", "Gramm"]].map(([u, t]) => (
            <button key={u} type="button" className={"seg" + (unit === u ? " on" : "")} onClick={() => { setUnit(u); qtyRef.current && qtyRef.current.focus(); }}>{t}</button>
          ))}
        </div>
        <input ref={qtyRef} value={qty} onChange={e => setQty(e.target.value)} type="number" step="any" min="0" inputMode="decimal" />
        <Converter p={live} unit={unit} value={qty} onPick={pick} />
        <div className="actions-grid">
          <button className="btn-action btn-kirim" disabled={busy} onClick={() => scan("IN")}><i className="fa-solid fa-arrow-down" />KIRIM<span>omborga qo‘shish</span></button>
          <button className="btn-action btn-chiqim" disabled={busy} onClick={() => scan("OUT")}><i className="fa-solid fa-arrow-up" />CHIQIM<span>ombordan olish</span></button>
        </div>
        <button className="btn ghost" onClick={() => live ? openModal("stock", live) : toast("Avval shtrix-kod orqali tovarni toping!", "err")}><i className="fa-solid fa-clipboard-check" /> Inventarizatsiya</button>
        <div className={"msg" + (msg ? (msg.ok ? " ok" : " err") : "")}>{msg && msg.body}</div>
        <div className="kbd"><kbd>Ctrl</kbd>+<kbd>Enter</kbd> KIRIM · <kbd>Shift</kbd>+<kbd>Enter</kbd> CHIQIM · <kbd>/</kbd> qidiruv</div>
      </div>

      <div className="card">
        <div className="h3"><i className="fa-solid fa-bolt" /> Oxirgi harakatlar</div>
        <div className="today"><b>BUGUN</b><b className="in">▲ {today.i} kirim</b><b className="out">▼ {today.o} chiqim</b></div>
        {moves.length ? moves.slice(0, 10).map(x => <MoveRow key={x.id} x={x} />) : <Empty icon="fa-folder-open" text="Hali harakat yo‘q" />}
      </div>
    </section>
  );
}
