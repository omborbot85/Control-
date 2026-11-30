import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { useApp } from "../context.js";
import { post, del } from "../api.js";
import { nf, lv, LOW, playBeep, burst } from "../utils.js";
import { Empty } from "../components/bits.jsx";

const PAGE = 60;
const SORTS = {
  name: (a, b) => a.name.localeCompare(b.name, "uz"),
  stock_asc: (a, b) => a.stock - b.stock,
  stock_desc: (a, b) => b.stock - a.stock,
  loc: (a, b) => (a.location || "~").localeCompare(b.location || "~", "uz", { numeric: true }),
};

const Card = memo(function Card({ p, i, checked, onPick, onQuick, onStock, onEdit, onDelete }) {
  const L = lv(p.stock), pc = Math.min(100, Math.max(3, p.stock / (LOW * 5) * 100));
  return (
    <div className="card p-item" style={{ animationDelay: Math.min(i, 10) * 0.04 + "s" }}>
      <div className="p-header">
        <input type="checkbox" className="pk" checked={checked} onChange={e => onPick(p.id, e.target.checked)} />
        <div className="p-info">
          <div className="p-name">{p.name}</div>
          <div className="small"><i className="fa-solid fa-barcode" /> {p.barcode}{p.location ? <> · <i className="fa-solid fa-location-dot" /> {p.location}</> : null} · {p.packageQty || 1} dona/qadoq</div>
        </div>
        <div className={"sb " + L}><b>{nf(p.stock)}</b><span>dona</span></div>
      </div>
      <div className="pbar"><i className={L} style={{ width: pc + "%" }} /></div>
      <div className="p-actions">
        <button className="quick-in" onClick={() => onQuick(p, "IN")}><i className="fa-solid fa-plus" /> Kirim</button>
        <button className="quick-out" onClick={() => onQuick(p, "OUT")}><i className="fa-solid fa-minus" /> Chiqim</button>
        <button className="inventar" title="Inventarizatsiya" onClick={() => onStock(p)}><i className="fa-solid fa-clipboard-check" /></button>
        <button className="edit" title="Tahrirlash" onClick={() => onEdit(p)}><i className="fa-solid fa-pen" /></button>
        <button className="del" title="O‘chirish" onClick={() => onDelete(p)}><i className="fa-solid fa-trash" /></button>
      </div>
      <img className="bcimg" loading="lazy" src={"/api/products/" + p.id + "/barcode.svg"} alt="" onError={e => { e.currentTarget.style.display = "none"; }} />
    </div>
  );
});

export default function ListTab({ active }) {
  const { products, refresh, toast, offerUndo, openModal } = useApp();
  const [q, setQ] = useState("");
  const [f, setF] = useState("all");
  const [sort, setSort] = useState("srv");
  const [cols, setCols] = useState("5");
  const [limit, setLimit] = useState(PAGE);
  const [picked, setPicked] = useState(() => new Set());

  const base = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? products.filter(p => p.name.toLowerCase().includes(s) || p.barcode.includes(s) || (p.location || "").toLowerCase().includes(s)) : products;
  }, [products, q]);
  const counts = useMemo(() => ({
    all: base.length, low: base.filter(p => p.stock > 0 && p.stock <= LOW).length, zero: base.filter(p => p.stock <= 0).length,
  }), [base]);
  const view = useMemo(() => {
    const l = base.filter(p => f === "all" || (f === "low" ? p.stock > 0 && p.stock <= LOW : p.stock <= 0));
    return SORTS[sort] ? [...l].sort(SORTS[sort]) : l;
  }, [base, f, sort]);

  useEffect(() => setLimit(PAGE), [q, f, sort]);
  useEffect(() => {      // o'chirilgan tovar tanlovda qolib ketmasin
    setPicked(prev => { const ids = new Set(products.map(p => p.id)), n = new Set([...prev].filter(id => ids.has(id))); return n.size === prev.size ? prev : n; });
  }, [products]);

  const onPick = useCallback((id, on) => setPicked(s => { const n = new Set(s); on ? n.add(id) : n.delete(id); return n; }), []);
  const onQuick = useCallback(async (p, action) => {
    try {
      const r = await post("/api/scan", { barcode: p.barcode, action, pieces: 1 }), inn = action === "IN";
      playBeep(true); toast(`${inn ? "▲ Kirim" : "▼ Chiqim"}: ${r.product.name} (${inn ? "+" : "−"}1 dona). Qoldiq: ${nf(r.after)}`);
      burst(action); offerUndo(r, action); refresh();
    } catch (e) { playBeep(false); toast(e.message, "err"); }
  }, [toast, offerUndo, refresh]);
  const onStock = useCallback(p => openModal("stock", p), [openModal]);
  const onEdit = useCallback(p => openModal("edit", p), [openModal]);
  const onDelete = useCallback(async p => {
    if (!confirm(`"${p.name}" tovarini o‘chirishni xohlaysizmi?`)) return;
    try { await del("/api/products/" + p.id); toast("Tovar o‘chirildi!"); refresh(); } catch (e) { toast(e.message, "err"); }
  }, [toast, refresh]);

  function pickAll(on) {
    setPicked(s => { const n = new Set(s); view.forEach(p => on ? n.add(p.id) : n.delete(p.id)); return n; });
  }
  function openPdf() {
    const params = new URLSearchParams({ cols });
    if (picked.size) params.set("ids", [...picked].join(","));
    else if (q.trim()) params.set("q", q.trim());
    window.open("/api/labels.pdf?" + params.toString(), "_blank");
  }
  const pdfText = picked.size ? `🖨 Pechat (${picked.size})` : q.trim() ? "🖨 Qidiruvni pechat" : "🖨 Hammasini pechat";

  return (
    <section id="list" className={active ? "on" : ""}>
      <div className="card">
        <div className="h3"><i className="fa-solid fa-magnifying-glass" /> Qidiruv</div>
        <div className="search"><i className="fa-solid fa-magnifying-glass" /><input id="q" value={q} onChange={e => setQ(e.target.value)} placeholder="Nom, kod yoki joy" /></div>
        <div className="fbar">
          {[["all", "Hammasi"], ["low", "Kam"], ["zero", "Tugagan"]].map(([k, t]) => (
            <button key={k} className={"fc" + (f === k ? " on" : "")} onClick={() => setF(k)}>{t}<em>{counts[k]}</em></button>
          ))}
          <select value={sort} onChange={e => setSort(e.target.value)}>
            <option value="srv">Tartib: standart</option><option value="name">A → Z</option>
            <option value="stock_asc">Qoldiq: kamdan ko‘pga</option><option value="stock_desc">Qoldiq: ko‘pdan kamga</option><option value="loc">Joy bo‘yicha</option>
          </select>
        </div>
        <div className="row" style={{ marginTop: 12, alignItems: "center" }}>
          <select value={cols} onChange={e => setCols(e.target.value)}>
            <option value="3">3 ustunli</option><option value="4">4 ustunli</option><option value="5">5 ustunli (Tavsiya)</option><option value="6">6 ustunli</option>
          </select>
          <button className="btn" style={{ flex: 1.4 }} onClick={openPdf}>{pdfText}</button>
        </div>
        <div className="small" style={{ marginTop: 12 }}>
          <a className="lnk" href="#" onClick={e => { e.preventDefault(); pickAll(true); }}>Hammasini tanlash</a> &nbsp;
          <a className="lnk" href="#" onClick={e => { e.preventDefault(); pickAll(false); }}>Bekor qilish</a>
        </div>
      </div>
      {active && (
        <div id="plist">
          {view.slice(0, limit).map((p, i) => <Card key={p.id} p={p} i={i} checked={picked.has(p.id)} onPick={onPick} onQuick={onQuick} onStock={onStock} onEdit={onEdit} onDelete={onDelete} />)}
          {!view.length && <Empty card text="Tovar topilmadi" />}
        </div>
      )}
      {active && view.length > limit && (
        <button className="btn ghost more" onClick={() => setLimit(l => l + PAGE)}>Yana {Math.min(PAGE, view.length - limit)} ta ko‘rsatish ({nf(view.length - limit)} ta qoldi)</button>
      )}
    </section>
  );
}
