import { useMemo } from "react";
import { LOW, nf } from "../utils.js";

export const TITLES = {
  scan: ["Ombor Pro", "Skaner va bosh sahifa"], list: ["Ombor", "Barcha tovarlar"], add: ["Yangi tovar", "Ma’lumotlarni kiriting"],
  log: ["Jurnal", "Kirim va chiqimlar tarixi"], profile: ["Hisobot", "Qoldiqlar tahlili"],
};

export function Toast({ t }) {
  return (
    <div id="toast" className={(t.show ? "show " : "") + t.type}>
      <i className={"fa-solid " + (t.type === "err" ? "fa-circle-exclamation" : "fa-circle-check")} /><span>{t.text}</span>
    </div>
  );
}

export function UndoBar({ undo, on, onUndo }) {
  return (
    <div id="undo" className={on ? "show" : ""}>
      <span>{undo ? undo.label : ""}</span>
      <button onClick={onUndo}>↶ Bekor qilish</button>
      {on && undo && <i className="t" key={undo.k} />}
    </div>
  );
}

export function Header({ tab, sound, onSound, onAdd }) {
  const t = TITLES[tab] || TITLES.scan;
  return (
    <header className="hd">
      <div className="hl"><div className="logo"><i className="fa-solid fa-boxes-packing" /></div><div><div className="ttl">{t[0]}</div><div className="sub">{t[1]}</div></div></div>
      <div className="hr">
        <button className="hb" onClick={onSound} title="Ovoz">{sound ? "🔊" : "🔇"}</button>
        <button className="hb" onClick={onAdd} title="Yangi tovar"><i className="fa-solid fa-plus" /></button>
      </div>
    </header>
  );
}

export function Ticker({ products }) {
  const text = useMemo(() => {
    const t = [];
    products.filter(p => p.stock <= 0).slice(0, 6).forEach(p => t.push("✖ " + p.name.toUpperCase() + " — TUGAGAN"));
    products.filter(p => p.stock > 0 && p.stock <= LOW).sort((a, b) => a.stock - b.stock).slice(0, 8)
      .forEach(p => t.push("⚠ " + p.name.toUpperCase() + " — " + nf(p.stock) + " DONA QOLDI"));
    return (t.length ? t : ["★ OMBOR PRO ★ HAMMASI JOYIDA — KAM QOLGAN TOVAR YO‘Q"]).join("   ★   ") + "   ★   ";
  }, [products]);
  return <div className="ticker"><span style={{ animationDuration: Math.max(18, text.length * 0.28) + "s" }}>{text}</span></div>;
}

export function Nav({ tab, onTab, onCam }) {
  const b = (t, icon, label) => <button className={tab === t ? "on" : ""} onClick={() => onTab(t)}><i className={"fa-solid " + icon} /><span>{label}</span></button>;
  return (
    <nav>
      {b("scan", "fa-house", "Bosh")}
      {b("list", "fa-boxes-stacked", "Ombor")}
      <button className="cam-btn" onClick={onCam} aria-label="Skaner"><i className="fa-solid fa-barcode" /><span>Skaner</span></button>
      {b("log", "fa-clock-rotate-left", "Jurnal")}
      {b("profile", "fa-chart-pie", "Hisobot")}
    </nav>
  );
}
