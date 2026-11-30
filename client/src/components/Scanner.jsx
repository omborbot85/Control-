import { useEffect, useRef, useState } from "react";

// Kamera orqali shtrix-kod o'qish. Kod topilsa onResult(kod) chaqiriladi.
export default function Scanner({ onResult, onClose }) {
  const video = useRef(null), cb = useRef(onResult), st = useRef({ alive: true, stream: null, track: null, torch: false });
  const [msg, setMsg] = useState("Kamerani shtrix-kodga qarating");
  const [man, setMan] = useState("");
  cb.current = onResult;

  useEffect(() => {
    const s = st.current; s.alive = true; let timer;
    (async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setMsg("Kamera faqat HTTPS (yoki localhost) da ishlaydi. Pastdan kodni yozib OK bosing."); return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!s.alive) { stream.getTracks().forEach(t => t.stop()); return; }
        s.stream = stream; s.track = stream.getVideoTracks()[0];
        video.current.srcObject = stream; await video.current.play();
        if ("BarcodeDetector" in window) {
          const det = new window.BarcodeDetector({ formats: ["ean_13", "code_128", "code_39", "ean_8"] });
          const loop = async () => {
            if (!s.alive) return;
            try { const r = await det.detect(video.current); if (r.length) { cb.current(String(r[0].rawValue).trim()); return; } } catch { /* keyingi kadr */ }
            timer = setTimeout(loop, 200);
          };
          loop();
        } else setMsg("Brauzer kodni o‘qiy olmaydi (Chrome kerak). Pastdan kodni yozib OK bosing.");
      } catch { if (s.alive) setMsg("Kamera ochilmadi yoki ruxsat berilmadi. Pastdan kodni yozib OK bosing."); }
    })();
    return () => {
      s.alive = false; clearTimeout(timer);
      if (s.track) s.track.applyConstraints({ advanced: [{ torch: false }] }).catch(() => {});
      if (s.stream) s.stream.getTracks().forEach(t => t.stop());
    };
  }, []);

  async function torch() {
    const s = st.current; if (!s.track) return;
    try { s.torch = !s.torch; await s.track.applyConstraints({ advanced: [{ torch: s.torch }] }); }
    catch { s.torch = false; setMsg("Chiroq yoqilmadi."); }
  }
  const manual = () => { const c = man.trim(); if (c) cb.current(c); };

  return (
    <div id="cam" style={{ display: "flex" }}>
      <div id="cam_msg">{msg}</div>
      <div className="cframe"><video ref={video} playsInline muted /><div className="reticle"><i /></div></div>
      <div className="row">
        <button className="btn" style={{ flex: "0 0 118px" }} onClick={torch}>🔦 Chiroq</button>
        <input value={man} onChange={e => setMan(e.target.value)} onKeyDown={e => e.key === "Enter" && manual()} inputMode="numeric" placeholder="Kodni yozing" />
        <button className="btn" style={{ flex: "0 0 76px" }} onClick={manual}>OK</button>
      </div>
      <button className="btn out" onClick={onClose}><i className="fa-solid fa-xmark" /> Yopish</button>
    </div>
  );
}
