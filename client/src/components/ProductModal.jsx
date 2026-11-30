import { useEffect, useRef, useState } from "react";
import { put } from "../api.js";
import { useApp } from "../context.js";
import { nf } from "../utils.js";

// mode="edit" — nom, kod, joy, og'irlik, qadoq; mode="stock" — inventarizatsiya (haqiqiy qoldiq)
export default function ProductModal({ mode, product: p, onClose }) {
  const { toast, refresh } = useApp();
  const [f, setF] = useState({
    name: p.name, barcode: p.barcode, location: p.location || "",
    weight: p.weightPerPiece > 0 ? String(p.weightPerPiece) : "", pkg: String(p.packageQty || 1), stock: String(p.stock),
  });
  const [busy, setBusy] = useState(false);
  const first = useRef(null);
  useEffect(() => { first.current && first.current.focus(); first.current && first.current.select && first.current.select(); }, []);
  const set = k => e => setF(s => ({ ...s, [k]: e.target.value }));

  async function save(e) {
    e.preventDefault();
    if (busy) return;
    try {
      setBusy(true);
      if (mode === "edit") {
        if (!f.name.trim()) throw new Error("Tovar nomini kiriting!");
        const w = parseFloat(String(f.weight).replace(",", ".")) || 0;
        await put("/api/products/" + p.id, { name: f.name.trim(), barcode: f.barcode.trim(), location: f.location.trim(), weightPerPiece: w, packageQty: parseInt(f.pkg, 10) || 1 });
        toast("Tovar yangilandi!");
      } else {
        const n = parseInt(f.stock, 10);
        if (isNaN(n) || n < 0) throw new Error("To‘g‘ri miqdor kiriting!");
        await put("/api/products/" + p.id, { stock: n });
        toast("Inventarizatsiya saqlandi. Qoldiq: " + nf(n) + " dona");
      }
      await refresh(); onClose();
    } catch (err) { toast(err.message, "err"); setBusy(false); }
  }

  const diff = mode === "stock" && f.stock !== "" ? parseInt(f.stock, 10) - p.stock : 0;
  return (
    <div id="modal_bg" style={{ display: "grid" }} onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <form id="modal_box" onSubmit={save}>
        <h3 id="m_title">{mode === "edit" ? "✏️ Tovarni tahrirlash" : "📋 Inventarizatsiya: " + p.name}</h3>
        {mode === "edit" ? (
          <>
            <label>Tovar nomi</label><input ref={first} value={f.name} onChange={set("name")} placeholder="Tovar nomi" />
            <label>Shtrix-kod</label><input value={f.barcode} onChange={set("barcode")} inputMode="numeric" />
            <label>Joyi (javon / qator)</label><input value={f.location} onChange={set("location")} placeholder="A-03-B" />
            <div className="row">
              <div><label>1 dona og‘irligi (g)</label><input value={f.weight} onChange={set("weight")} type="number" step="any" min="0" placeholder="12.5" /></div>
              <div><label>Qadoqda nechta</label><input value={f.pkg} onChange={set("pkg")} type="number" min="1" placeholder="1" /></div>
            </div>
          </>
        ) : (
          <>
            <label>Haqiqiy miqdori</label>
            <input ref={first} value={f.stock} onChange={set("stock")} type="number" min="0" placeholder="Yangi qoldiq" />
            <div className="small">Hozir tizimda: {nf(p.stock)} dona. Ombordagi haqiqiy sonni yozing — jurnalga tuzatish sifatida saqlanadi.</div>
            {diff !== 0 && !isNaN(diff) && <div className={"diff " + (diff > 0 ? "in" : "out")}>Farq: {diff > 0 ? "+" : "−"}{nf(Math.abs(diff))} dona</div>}
          </>
        )}
        <div className="row" style={{ marginTop: 16 }}>
          <button type="button" className="btn ghost" style={{ margin: 0 }} onClick={onClose}>Bekor</button>
          <button type="submit" className="btn" style={{ margin: 0 }} disabled={busy}><i className="fa-solid fa-floppy-disk" /> Saqlash</button>
        </div>
      </form>
    </div>
  );
}
