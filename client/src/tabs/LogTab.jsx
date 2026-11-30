import { useApp } from "../context.js";
import { del } from "../api.js";
import { MoveRow, Empty } from "../components/bits.jsx";

export default function LogTab({ active }) {
  const { moves, refresh, toast } = useApp();
  async function clearLog() {
    if (!confirm("Jurnal tozalansinmi? (tovar qoldiqlariga tegilmaydi)")) return;
    try { await del("/api/movements"); toast("Jurnal tozalandi"); refresh(); } catch (e) { toast(e.message, "err"); }
  }
  return (
    <section id="log" className={active ? "on" : ""}>
      {active && <div className="card" id="logbox">{moves.length ? moves.map(x => <MoveRow key={x.id} x={x} />) : <Empty icon="fa-folder-open" text="Hali harakat yo‘q" />}</div>}
      <button className="btn out" onClick={clearLog}><i className="fa-solid fa-broom" /> Jurnalni tozalash</button>
    </section>
  );
}
