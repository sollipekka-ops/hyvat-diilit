const API_URL = (process.env.API_URL || "https://hyvat-diilit-api.s-ollipekka.workers.dev").trim();
const SYNC_SECRET = (process.env.SYNC_SECRET || "").trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CHAINS = [
  { chain: "Lidl", urls: ["https://etarjouslehdet.fi/Lidl", "https://www.lidl.fi/"] },
  { chain: "K-Citymarket", urls: ["https://etarjouslehdet.fi/K-Citymarket", "https://etarjouslehdet.fi/"] },
  { chain: "Prisma", urls: ["https://etarjouslehdet.fi/Prisma", "https://etarjouslehdet.fi/"] },
  { chain: "S-Market", urls: ["https://etarjouslehdet.fi/S-market", "https://etarjouslehdet.fi/"] }
];

function cleanHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&amp;/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 26000);
}

function scoreDeal(d) {
  const pct = Number(d.discount_pct) || 0;
  const price = Number(d.price) || 0;
  let score = 20 + Math.min(pct, 50) + (price > 0 && price <= 3.5 ? 25 : 0);
  if (String(d.unit_price || "").includes("/kg")) {
    const kg = parseFloat(String(d.unit_price).replace(",", "."));
    if (!Number.isNaN(kg) && kg <= 6.5) score += 20;
  }
  return {
    score: Math.min(100, score),
    is_star_deal: score >= 45,
    star_reason: pct > 0 ? `-${pct}% alennus` : "Viikon poiminta"
  };
}
async function askGemini(chain, text) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date());
  const nextWeek = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  const prompt = `Poimi tekstistä VAIN ketjun ${chain} ruoka- ja päivittäistavaratarjoukset JSON-taulukkona (max 25 kpl). Tänään on ${today}. Kentät: title (string), category ("Liha & Kala"|"Maito & Juusto"|"Hedelmät & Vihannekset"|"Juomat"|"Kuiva-aineet"|"Herkut"|"Muut"), price (number), regular_price (number|null), discount_pct (number), unit_price (string|null), condition_text (string|null), limit_text (string|null), valid_from ("${today}"), valid_until ("${nextWeek}").\nTeksti:\n${text}`;

  for (const model of ["gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-4-hydrogen"]) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.1 } })
    });
    if (res.ok) {
      const data = await res.json();
      const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
      const match = raw.match(/\[[\s\S]*\]/);
      try { return JSON.parse(match ? match[0] : raw); } catch { return []; }
    }
    console.warn(`${chain} (${model}) HTTP ${res.status}:`, (await res.text()).slice(0, 180));
    await sleep(3000);
  }
  return [];
}

async function runChain({ chain, urls }) {
  let combined = "";
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { "User-Agent": UA, "Accept-Language": "fi-FI,fi;q=0.9" } });
      console.log(`${chain} GET ${u} -> ${r.status}`);
      if (r.ok) combined += "\n" + cleanHtml(await r.text());
    } catch (e) { console.warn(`${chain} fetch-virhe:`, e.message); }
  }
  if (combined.length < 150) return;
  const items = await askGemini(chain, combined.slice(0, 32000));
  const valid = (Array.isArray(items) ? items : []).filter((d) => d.title && Number(d.price) > 0);
  console.log(`${chain}: Gemini poimi ${valid.length} tarjousta`);
  if (!valid.length) return;

  const deals = valid.map((d, i) => ({
    ...d,
    id: `${chain.toLowerCase().replace(/[^a-z0-9]/g, "")}-${Date.now()}-${i}`,
    ...scoreDeal(d)
  })).sort((a, b) => b.score - a.score);
  deals.slice(0, 6).forEach((d) => { d.is_star_deal = true; });

  const push = await fetch(`${API_URL}/api/admin/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SYNC_SECRET}` },
    body: JSON.stringify({ chain, deals })
  });
  console.log(`${chain} D1-vastaus (${push.status}):`, await push.text());
}

async function main() {
  if (!SYNC_SECRET || !GEMINI_API_KEY) throw new Error("SYNC_SECRET tai GEMINI_API_KEY puuttuu!");
  for (const c of CHAINS) {
    try { await runChain(c); } catch (e) { console.error(`${c.chain} virhe:`, e.message); }
    await sleep(3000);
  }
}
main();
