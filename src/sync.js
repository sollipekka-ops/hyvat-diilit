const API_URL = process.env.API_URL || "https://hyvat-diilit-api.s-ollipekka.workers.dev";
const SYNC_SECRET = process.env.SYNC_SECRET;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const SOURCES = [
  { chain: "Lidl", url: "https://www.lidl.fi/c/viikon-tarjoukset/a10025313" },
  { chain: "K-Citymarket", url: "https://www.k-ruoka.fi/artikkelit/k-citymarket/k-citymarket-tarjoukset" },
  { chain: "Prisma", url: "https://www.s-kaupat.fi/tarjoukset" },
  { chain: "S-Market", url: "https://www.s-kaupat.fi/tarjoukset" }
];

function scoreDeal(d) {
  let score = 0;
  const reasons = [];
  const pct = Number(d.discount_pct) || 0;
  const price = Number(d.price) || 0;
  const unit = String(d.unit_price || "").toLowerCase();

  if (pct >= 40) { score += 45; reasons.push(`-${pct}% alennus`); }
  else if (pct >= 25) { score += 25; reasons.push(`-${pct}%`); }

  if (price > 0 && price <= 2.5) { score += 25; reasons.push("Edullinen kappalehinta"); }
  if (unit.includes("/kg")) {
    const kgPrice = parseFloat(unit.replace(",", "."));
    if (!Number.isNaN(kgPrice) && kgPrice <= 5.0) {
      score += 30;
      reasons.push(`Halpa kilohinta (${d.unit_price})`);
    }
  }
  if (d.condition_text) score -= 10;

  return {
    score: Math.max(0, Math.min(100, score)),
    is_star_deal: score >= 45,
    star_reason: reasons[0] || (score >= 45 ? "Huipputarjous" : null)
  };
}
async function extractWithGemini(chain, rawText) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date());
  const nextWeek = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  const prompt = `Poimi tekstistä ketjun ${chain} ruokatarjoukset JSON-taulukkona. Tänään on ${today}.
Kentät jokaiselle tuotteelle: title (string), category ("Liha & Kala"|"Maito & Juusto"|"Hedelmät & Vihannekset"|"Juomat"|"Kuiva-aineet"|"Herkut"|"Muut"), price (number), regular_price (number|null), discount_pct (number), unit_price (string|null, esim "3,99 €/kg"), condition_text (string|null), limit_text (string|null), valid_from ("YYYY-MM-DD", oletus "${today}"), valid_until ("YYYY-MM-DD", oletus "${nextWeek}").
Teksti:\n${rawText.slice(0, 28000)}`;

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.1 }
    })
  });
  if (!res.ok) throw new Error(`Gemini virhe ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const txt = data.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
  return JSON.parse(txt);
}

async function syncChain({ chain, url }) {
  console.log(`Haetaan ${chain}: ${url}`);
  const pageRes = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" } });
  const html = await pageRes.text();
  const cleanText = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const items = await extractWithGemini(chain, cleanText);
  if (!Array.isArray(items) || items.length === 0) { console.log(`${chain}: ei poimittavia tarjouksia`); return; }

  const deals = items.filter((d) => d.title && Number(d.price) > 0).map((d, i) => ({
    ...d,
    id: `${chain.toLowerCase().replace(/[^a-z0-9]/g, "")}-${Date.now()}-${i}`,
    ...scoreDeal(d)
  }));

  const pushRes = await fetch(`${API_URL}/api/admin/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SYNC_SECRET}` },
    body: JSON.stringify({ chain, deals })
  });
  console.log(`${chain}:`, await pushRes.json());
}

async function main() {
  if (!SYNC_SECRET || !GEMINI_API_KEY) throw new Error("SYNC_SECRET tai GEMINI_API_KEY puuttuu!");
  for (const src of SOURCES) {
    try { await syncChain(src); } catch (e) { console.error(`${src.chain} epäonnistui:`, e.message); }
  }
}
main();
