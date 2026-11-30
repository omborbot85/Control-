import { useRef } from "react";
import { useApp } from "../context.js";
import { post } from "../api.js";
import { nf, lv, LOW } from "../utils.js";
import { Empty } from "../components/bits.jsx";

function Week({ moves }) {
  const D = ["Ya", "Du", "Se", "Ch", "Pa", "Ju", "Sh"], days = [];
  for (let k = 6; k >= 0; k--) { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - k); days.push({ d, i: 0, o: 0 }); }
  moves.forEach(m => {
    const t = new Date(m.date); t.setHours(0, 0, 0, 0);
    const x = days.find(z => z.d.getTime() === t.getTime()); if (x) m.action === "IN" ? x.i++ : x.o++;
  });
  const mx = Math.max(1, ...days.map(z => Math.max(z.i, z.o))), ti = days.reduce((a, z) => a + z.i, 0), to = days.reduce((a, z) => a + z.o, 0);
  return (
    <div className="card">
      <div className="h3"><i className="fa-solid fa-chart-pie" /> Oxirgi 7 kun</div>
      <div className="week">
        {days.map((z, n) => (
          <div key={n} className={"wd" + (n === 6 ? " now" : "")}>
            <div className="wb">
              <i className={"in" + (z.i ? "" : " z")} style={{ height: Math.round(z.i / mx * 100) + "%", animationDelay: n * 0.05 + "s" }} title={z.i + " kirim"} />
              <i className={"out" + (z.o ? "" : " z")} style={{ height: Math.round(z.o / mx * 100) + "%", animationDelay: n * 0.05 + 0.03 + "s" }} title={z.o + " chiqim"} />
            </div>
            <small>{D[z.d.getDay()]}</small>
          </div>
        ))}
      </div>
      <div className="legend"><span className="in">Kirim: {ti} ta amal</span><span className="out">Chiqim: {to} ta amal</span></div>
    </div>
  );
}

export default function ReportTab({ active }) {
  const { products: ps, moves, store, bot, refresh, loadStorage, toast } = useApp();
  const file = useRef(null);

  async function restore(e) {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!d || !Array.isArray(d.products) || !Array.isArray(d.movements)) throw new Error("Bu zaxira fayli emas (products va movements kerak)");
      if (!confirm(`Hozirgi baza fayldagi ${d.products.length} ta tovar bilan ALMASHTIRILADI. Davom etamizmi?`)) return;
      let key = ""; if (store && store.restoreLocked) { key = prompt("Admin kalitini kiriting:"); if (key === null) return; }
      const r = await post("/api/restore", { confirm: "TIKLASH", key, data: d });
      toast("Tiklandi: " + r.products + " ta tovar"); refresh(); loadStorage();
    } catch (err) { toast(err.message || "Xato", "err"); }
  }

  const low = ps.filter(p => p.stock <= LOW).sort((a, b) => a.stock - b.stock);
  const mx = Math.max(1, ...ps.map(p => p.stock)), top = [...ps].sort((a, b) => b.stock - a.stock).slice(0, 12);
  const botOk = bot && bot.enabled && bot.lastOkAgo !== null && bot.lastOkAgo < 90;
  const stInfo = !store ? "Tekshirilmoqda..." :
    (store.mode === "postgres" ? "Saqlash: Postgres (doimiy)" : store.ephemeral ? "Saqlash: vaqtinchalik fayl — XAVFLI" : "Saqlash: fayl") +
    " · " + nf(store.products) + " ta tovar, " + nf(store.movements) + " ta harakat" +
    (store.lastBackupAt ? " · Telegram zaxirasi: " + new Date(store.lastBackupAt).toLocaleString("ru-RU") : "");
  const botInfo = !bot ? "" : botOk ? "Telegram bot: ✔ ishlayapti (@" + bot.user + ")" :
    bot.enabled ? "Telegram bot: ⚠ javob bermayapti" + (bot.lastError ? " — " + bot.lastError : "") : "Telegram bot: ✖ o‘chiq — " + (bot.reason || "noma’lum sabab");

  return (
    <section id="profile" className={active ? "on" : ""}>
      {active && <>
        <div className="kpis">
          <div className="kpi"><i className="fa-solid fa-cubes" /><b>{nf(ps.length)}</b><span>Tovar turi</span></div>
          <div className="kpi z"><i className="fa-solid fa-ban" /><b>{ps.filter(p => p.stock <= 0).length}</b><span>Tugagan</span></div>
          <div className="kpi r"><i className="fa-solid fa-triangle-exclamation" /><b>{low.length}</b><span>Kam qolgan</span></div>
        </div>
        <Week moves={moves} />
        <div className="card">
          <div className="h3"><i className="fa-solid fa-ranking-star" /> Eng ko‘p qoldiq</div>
          {top.length ? top.map(p => (
            <div key={p.id} className="bar-row"><div className="bn">{p.name}</div><div className="bt"><i className={lv(p.stock)} style={{ width: Math.max(3, p.stock / mx * 100) + "%" }} /></div><div className="bv">{nf(p.stock)}</div></div>
          )) : <Empty text="Tovar yo‘q" />}
        </div>
        <div className="card">
          <div className="h3"><i className="fa-solid fa-bell" /> Kam qolganlar</div>
          {low.length ? low.map(p => (
            <div key={p.id} className="mv out">
              <div className="arr"><i className="fa-solid fa-triangle-exclamation" /></div>
              <div className="mb"><b>{p.name}</b><div className="small">{p.location || "Joy ko‘rsatilmagan"}</div></div>
              <div className="mq"><b>{nf(p.stock)}</b><span>dona</span></div>
            </div>
          )) : <Empty icon="fa-circle-check" text="Hammasi yetarli" />}
        </div>
        <div className="card">
          <div className="h3"><i className="fa-solid fa-shield-halved" /> Zaxira</div>
          <div className="small" style={{ margin: "0 0 6px" }}>{stInfo}</div>
          <div className="small" style={{ margin: "0 0 10px", fontWeight: 800, color: botOk ? "#0a7f43" : "#c2271b" }}>{botInfo}</div>
          <button className="btn" onClick={() => { window.location.href = "/api/backup"; }}><i className="fa-solid fa-download" /> Zaxira nusxani yuklab olish</button>
          <button className="btn ghost" onClick={() => file.current.click()}><i className="fa-solid fa-upload" /> Zaxiradan tiklash</button>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={restore} />
        </div>
      </>}
    </section>
  );
}
