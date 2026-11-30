async function api(url, opt) {
  let r;
  try { r = await fetch(url, opt); } catch { throw new Error("Server bilan aloqa yo‘q"); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "Xatolik yuz berdi (" + r.status + ")");
  return d;
}
const withBody = (method, b) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(b || {}) });
export const get = url => api(url);
export const post = (url, b) => api(url, withBody("POST", b));
export const put = (url, b) => api(url, withBody("PUT", b));
export const del = url => api(url, { method: "DELETE" });
