import { useEffect, useRef, useState } from "react";
import { nf, fmtN, fmtTime } from "../utils.js";

export const Empty = ({ icon = "fa-box-open", text, card }) => (
  <div className={"empty" + (card ? " card" : "")}><i className={"fa-solid " + icon} />{text}</div>
);

export function CountUp({ value }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const a = from.current, b = value, t0 = performance.now();
    let raf;
    const step = n => {
      const k = Math.min(1, (n - t0) / 700), v = Math.round(a + (b - a) * (1 - Math.pow(1 - k, 3)));
      from.current = v; setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return nf(shown);
}

export function MoveRow({ x }) {
  const inn = x.action === "IN";
  return (
    <div className={"mv " + (inn ? "in" : "out")}>
      <div className="arr"><i className={"fa-solid " + (inn ? "fa-arrow-down" : "fa-arrow-up")} /></div>
      <div className="mb"><b>{x.productName}</b><div className="small">{x.note || (inn ? "Kirim" : "Chiqim")} · {fmtTime(x.date)}</div></div>
      <div className="mq"><b>{inn ? "+" : "−"}{nf(x.quantity)}</b><span>{nf(x.before)} → {nf(x.after)}</span></div>
    </div>
  );
}

/* Gramm ⇄ dona ⇄ qadoq konvertori (tanlangan tovar og'irligi bo'yicha) */
export function Converter({ p, unit, value, onPick }) {
  if (!p) return null;
  const v = parseFloat(String(value).replace(",", "."));
  const w = Number(p.weightPerPiece) || 0, q = Number(p.packageQty) || 1;
  const head = (
    <>
      <div className="cl">Konverter · {p.name}</div>
      <div className="ci">1 dona = {w ? fmtN(w) + " g" : "og‘irligi kiritilmagan"}  ·  1 qadoq = {fmtN(q, 0)} dona{w ? " = " + fmtN(q * w) + " g" : ""}</div>
    </>
  );
  const box = body => <div className="conv" style={{ display: "block" }}>{head}{body}</div>;
  if (!(v > 0)) return box(null);

  let pcs, g = null, exact = null;
  if (unit === "package") { pcs = Math.floor(v) * q; g = w ? pcs * w : null; }
  else if (unit === "piece") { pcs = Math.floor(v); g = w ? pcs * w : null; }
  else {
    if (!w) return box(<div className="cw">Gramm → dona uchun 1 dona og‘irligi kerak: tovarni ✏️ orqali tahrirlab og‘irligini kiriting</div>);
    exact = v / w; pcs = Math.round(exact);
  }
  const chips = [];
  if (unit !== "piece") chips.push([(unit === "grams" ? "≈ " : "= ") + fmtN(pcs, 0) + " dona", "piece", pcs]);
  if (unit !== "grams" && g !== null) chips.push(["= " + fmtN(g) + " g", "grams", +g.toFixed(2)]);
  if (unit !== "package" && pcs >= q && pcs % q === 0) chips.push(["= " + fmtN(pcs / q, 0) + " qadoq", "package", pcs / q]);
  return box(
    <>
      <div className="cvs">{chips.map(([t, u, val]) => <button key={u} type="button" className="cvb" onClick={() => onPick(u, val)}>{t}</button>)}</div>
      {exact !== null && Math.abs(exact - pcs) > 0.2 && <div className="cw">⚠ Aniq {fmtN(exact, 2)} dona chiqdi, {fmtN(pcs, 0)} ga yaxlitlanadi — og‘irlikni tekshiring</div>}
      {unit === "package" && v !== Math.floor(v) && <div className="cw">Qadoq butun son bo‘lishi kerak — {fmtN(Math.floor(v), 0)} qadoq hisoblanadi</div>}
    </>
  );
}
