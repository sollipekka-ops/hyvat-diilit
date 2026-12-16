const MODELS = [
  "gemini-3.1-flash-lite-preview",
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash-lite",
  "gemini-3-flash-preview",
];
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const rateMap = new Map();

function parseItems(raw) {
  const txt = String(raw || "").replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  let list = [];
  try {
    const p = JSON.parse(txt);
    list = Array.isArray(p) ? p : (Array.isArray(p?.items) ? p.items : []);
  } catch {
    const a = txt.indexOf("["), b = txt.lastIndexOf("]");
    if (a !== -1 && b > a) { try { list = JSON.parse(txt.slice(a, b + 1)); } catch {} }
    if (!Array.isArray(list) || !list.length) list = txt.split(/\r?\n/);
  }
  const out = [], seen = new Set();
  for (const e of list) {
    const s = String(e || "").replace(/^[-*•☐☑✓✔\[\]\s]+/, "").replace(/^\d+[.)]\s+/, "").replace(/\s+/g, " ").trim();
    const k = s.toLowerCase();
    if (s.length < 2 || s.length > 60 || seen.has(k)) continue;
    seen.add(k); out.push(s);
    if (out.length >= 60) break;
  }
  return out;
}

export async function runScanList(request, env) {
  try {
    const origin = request.headers.get("Origin") || "";
    if (origin) {
      let host = "";
      try { host = new URL(origin).hostname.toLowerCase(); } catch {}
      const ok = host === "hyvat-diilit.pages.dev" || host.endsWith(".hyvat-diilit.pages.dev") || host === "localhost" || host === "127.0.0.1";
      if (!ok) return { status: 403, body: { error: "Alkuperäosoite ei ole sallittu." } };
    }
    if (!env.GEMINI_API_KEY) return { status: 503, body: { error: "GEMINI_API_KEY puuttuu Workerista." } };
    if (Number(request.headers.get("Content-Length") || 0) > 5000000) return { status: 413, body: { error: "Kuva on liian suuri." } };

    const body = await request.json().catch(() => null);
    const mimeRaw = String(body?.mimeType || "image/jpeg").toLowerCase().trim();
    const mimeType = mimeRaw === "image/jpg" ? "image/jpeg" : mimeRaw;
    if (!ALLOWED_MIME.has(mimeType)) return { status: 400, body: { error: "Vain JPEG, PNG ja WebP ovat tuettuja." } };

    let b64 = String(body?.imageBase64 || "").trim();
    const m = b64.match(/^data:image\/[a-zA-Z0-9+.-]+;base64,(.+)$/s);
    if (m) b64 = m[1];
    b64 = b64.replace(/\s+/g, "");
    if (b64.length < 100) return { status: 400, body: { error: "Kuvatieto puuttuu tai on virheellinen." } };
    if (b64.length > 4500000) return { status: 413, body: { error: "Kuva on liian suuri (max ~3,3 MB)." } };
    if (/[^A-Za-z0-9+/=]/.test(b64)) return { status: 400, body: { error: "Virheellinen base64-kuva." } };

    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const now = Date.now();
    const rec = (rateMap.get(ip) || []).filter((t) => now - t < 60000);
    if (rec.length >= 8) return { status: 429, body: { error: "Liian monta pyyntöä hetkessä. Odota minuutti." } };
    rec.push(now); rateMap.set(ip, rec);
    if (rateMap.size > 200) {
      for (const [k, v] of rateMap) {
        const kept = v.filter((t) => now - t < 60000);
        if (kept.length) rateMap.set(k, kept); else rateMap.delete(k);
      }
    }

    const prompt = 'Tunnista kuvasta kaikki kauppalistan tuotteet (myös käsinkirjoitettu suomi). Palauta VAIN JSON-taulukko merkkijonoista, esim. ["maito","kahvi","lohi"]. Poista määrät/yksiköt ja käytä perusmuotoa. Jätä pois otsikot, hinnat ja yliviivatut rivit. Jos tuotteita ei löydy, palauta [].';
    const models = [...new Set([env.GEMINI_MODEL, ...MODELS].filter(Boolean))];
    let lastStatus = 502, lastError = "Yhtään Gemini-mallia ei voitu käyttää.";

    for (const model of models) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data: b64 } }] }],
            generationConfig: { temperature: 0.1, responseMimeType: "application/json" },
          }),
          signal: AbortSignal.timeout(20000),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          lastStatus = res.status === 429 ? 429 : 502;
          lastError = `Gemini (${model}) HTTP ${res.status}: ${data?.error?.message || "virhe"}`.slice(0, 200);
          continue;
        }
        const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p?.text || "").join("\n").trim();
        return { status: 200, body: { ok: true, items: parseItems(text), model } };
      } catch (e) {
        lastStatus = 502;
        lastError = `Gemini (${model}): ${String(e?.message || e)}`.slice(0, 200);
      }
    }
    return { status: lastStatus, body: { error: lastError } };
  } catch (e) {
    return { status: 500, body: { error: `Kuvanluku epäonnistui: ${String(e?.message || e)}`.slice(0, 200) } };
  }
}