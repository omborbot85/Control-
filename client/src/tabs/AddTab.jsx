import { useState } from "react";
import { useApp } from "../context.js";
import { post } from "../api.js";
import { nf, playBeep, calcEval, calcVal } from "../utils.js";

function Preview({ code }) {
  const [bad, setBad] = useState(false);
  if (!/^\d{12,13}$/.test(code) || bad) return null;
  return <img src={"/api/barcode.svg?code=" + code} alt="" style={{ display: "block" }} onError={() => setBad(true)} />;
}

function stockHint(src, q, focused) {
  if (!/[+*/×÷xX:()−–qQ-]/.test(src.trim().replace(/^[-−]/, ""))) {
    return focused ? { cls: "tip", text: `💡 Hisoblash mumkin: 12*50+30 yoki 5q  (q = qadoq = ${q} dona)` } : null;
  }
  try {
    const v = calcEval(src, q); if (v === null) return null;
    if (v < 0) return { cls: "er", text: "Manfiy bo‘lmaydi" };
    const f = Math.floor(v + 1e-9);
    return { cls: "ok", text: "= " + nf(f) + (f !== v ? "  (butun qismi)" : "") };
  } catch (e) { return { cls: "er", text: e.message }; }
}

const EMPTY = { name: "", code: "", pk: "1", stock: "0", weight: "", loc: "" };

export default function AddTab({ active }) {
  const { refresh, toast, goTab, openScanner } = useApp();
  const [f, setF] = useState(EMPTY);
  const [focus, setFocus] = useState(false);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = k => e => setF(s => ({ ...s, [k]: e.target.value }));
  const q = parseInt(f.pk, 10) || 1;
  const hint = stockHint(f.stock, q, focus);

  function applyCalc() {
    if (!f.stock.trim()) return;
    try { setF(s => ({ ...s, stock: String(calcVal(s.stock, q)) })); } catch (e) { toast(e.message, "err"); }
  }
  async function genCode() {
    try { const d = await post("/api/barcode/generate"); setF(s => ({ ...s, code: d.barcode })); playBeep(true); toast("Shtrix-kod yaratildi"); }
    catch (e) { setMsg({ ok: false, text: e.message }); }
  }
  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      const p = await post("/api/products", { name: f.name, barcode: f.code, packageQty: f.pk, stock: calcVal(f.stock, q), location: f.loc, weightPerPiece: f.weight });
      playBeep(true);
      setMsg({ ok: true, text: "Tovar muvaffaqiyatli saqlandi! ✅  Kod: " + p.barcode });
      toast("Tovar qo‘shildi!");
      setF(EMPTY); refresh();
      setTimeout(() => goTab("scan"), 1200);
    } catch (e) { playBeep(false); setMsg({ ok: false, text: e.message }); toast(e.message, "err"); }
    finally { setBusy(false); }
  }

  return (
    <section id="add" className={active ? "on" : ""}>
      <div className="card">
        <div className="h3"><i className="fa-solid fa-box-open" /> Yangi tovar</div>
        <label>Tovar nomi</label>
        <input value={f.name} onChange={set("name")} placeholder="Masalan: Kalit 5mm" />
        <label>Shtrix-kod</label>
        <div className="row" style={{ alignItems: "center" }}>
          <input value={f.code} onChange={set("code")} inputMode="numeric" placeholder="Bo‘sh = auto" style={{ flex: 2 }} />
          <button className="btn cam" onClick={() => openScanner(c => { setF(s => ({ ...s, code: c })); playBeep(true); })}><i className="fa-solid fa-camera" /></button>
          <button className="btn gen" onClick={genCode}><i className="fa-solid fa-wand-magic-sparkles" /> Kod</button>
        </div>
        <div className="bc"><Preview key={f.code.trim()} code={f.code.trim()} /></div>
        <div className="row">
          <div><label>Qadoqda necha dona</label><input value={f.pk} onChange={set("pk")} type="number" min="1" /></div>
          <div>
            <label>Boshlang‘ich qoldiq</label>
            <input value={f.stock} onChange={set("stock")} type="text" inputMode="text" enterKeyHint="done" autoCapitalize="off" autoCorrect="off" spellCheck="false" autoComplete="off" placeholder="12*50+30 yoki 5q"
              onFocus={e => { setFocus(true); e.target.select(); }} onBlur={() => { applyCalc(); setFocus(false); }}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); applyCalc(); } }} />
            <div className={"calc-hint " + (hint ? hint.cls : "")}>{hint ? hint.text : ""}</div>
          </div>
        </div>
        <label>1 dona og‘irligi (gramm)</label>
        <input value={f.weight} onChange={set("weight")} type="number" step="any" min="0" placeholder="12.5" />
        <label>Joyi (ixtiyoriy)</label>
        <input value={f.loc} onChange={set("loc")} placeholder="A-03-B" />
        <button className="btn" disabled={busy} onClick={save}><i className="fa-solid fa-floppy-disk" /> Saqlash</button>
        <div className={"msg" + (msg ? (msg.ok ? " ok" : " err") : "")}>{msg && msg.text}</div>
      </div>
    </section>
  );
}
