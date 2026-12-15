const API_URL = process.env.API_URL || "https://hyvat-diilit-api.s-ollipekka.workers.dev";
const SYNC_SECRET = process.env.SYNC_SECRET;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function extractPageContent(html) {
  const nextMatch = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  const nextData = nextMatch ? nextMatch[1].replace(/\s+/g, " ").slice(0, 35000) : "";
  const bodyText = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&amp;/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 45000);
  return `${bodyText}\n${nextData}`.trim();
}

async function getLidlUrls() {
  const fallbacks = [
    "https://www.lidl.fi/c/store/alkuviikon-tarjoukset/a10108969",
    "https://www.lidl.fi/c/store/loppuviikon-tarjoukset/a10108976",
    "https://www.lidl.fi/c/lidl-plus-tarjoukset/s10036426"
  ];
  try {
    const res = await fetch("https://www.lidl.fi/", { headers: { "User-Agent": UA } });
    const html = await res.text();
    const matches = [...html.matchAll(/href="(\/c\/[^"]*tarjoukset[^"]*)"/gi)].map((m) => `https://www.lidl.fi${m[1]}`);
    const unique = [...new Set(matches)].slice(0, 3);
    return unique.length > 0 ? unique : fallbacks;
  } catch {
    return fallbacks;
  }
}

function scoreDeal(d) {
  let score = 15;
  const reasons = [];
  const pct = Number(d.discount_pct) || 0;
  const price = Number(d.price) || 0;
  const unit = String(d.unit_price || "").toLowerCase();

  if (pct >= 35) { score += 45; reasons.push(`-${pct}% alennus`); }
  else if (pct >= 20) { score += 30; reasons.push(`-${pct}%`); }
  else if (pct > 0) { score += 15; reasons.push(`-${pct}%`); }

  if (price > 0 && price <= 3.0) { score += 25; reasons.push("Edullinen hinta"); }
  if (unit.includes("/kg")) {
    const kgPrice = parseFloat(unit.replace(",", "."));
    if (!Number.isNaN(kgPrice) && kgPrice <= 6.0) {
      score += 25;
      reasons.push(`Halpa kilohinta (${d.unit_price})`);
    }
  }
  if (d.condition_text) score -= 5;

  return {
    score: Math.max(0, Math.min(100, score)),
    is_star_deal: score >= 40,
    star_reason: reasons[0] || "Viikon poiminta"
  };
}
async function extractWithGemini(chain, rawText) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date());
  const nextWeek = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  const prompt = `Poimi tekstistä tai JSON-datasta ketjun ${chain} ruoka- ja päivittäistavaratarjoukset JSON-taulukkona. Tänään on ${today}.
Palauta enintään 25 parasta tarjousta. Kentät jokaiselle tuotteelle:
- title (string, tuotteen nimi ja pakkauskoko)
- category ("Liha & Kala"|"Maito & Juusto"|"Hedelmät & Vihannekset"|"Juomat"|"Kuiva-aineet"|"Herkut"|"Muut")
- price (number, tarjoushinta euroina)
- regular_price (number|null, normaalihinta jos mainittu)
- discount_pct (number, alennusprosentti tai 0)
- unit_price (string|null, esim "3,99 €/kg")
- condition_text (string|null, esim "Plussa-kortilla" tai "2 kpl")
- limit_text (string|null, esim "Enint. 2 kpl/talous")
- valid_from ("YYYY-MM-DD", oletus "${today}")
- valid_until ("YYYY-MM-DD", oletus "${nextWeek}")
Data:\n${rawText.slice(0, 65000)}`;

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
  return JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text || "[]");
}

async function syncChain(chain, urls) {
  let combined = "";
  for (const url of urls) {
    console.log(`Haetaan ${chain}: ${url}`);
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "fi-FI,fi;q=0.9" } });
      if (r.ok) combined += "\n" + extractPageContent(await r.text());
    } catch (e) {
      console.error(`URL-virhe (${url}):`, e.message);
    }
  }
  if (combined.trim().length < 200) { console.log(`${chain}: sivu ei palauttanut sisältöä`); return; }

  const items = await extractWithGemini(chain, combined);
  const valid = (Array.isArray(items) ? items : []).filter((d) => d.title && Number(d.price) > 0);
  if (valid.length === 0) { console.log(`${chain}: 0 tarjousta poimittu`); return; }

  const scored = valid.map((d, i) => ({
    ...d,
    id: `${chain.toLowerCase().replace(/[^a-z0-9]/g, "")}-${Date.now()}-${i}`,
    ...scoreDeal(d)
  })).sort((a, b) => b.score - a.score);

  scored.slice(0, 6).forEach((d) => { d.is_star_deal = true; });

  const pushRes = await fetch(`${API_URL}/api/admin/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SYNC_SECRET}` },
    body: JSON.stringify({ chain, deals: scored })
  });
  console.log(`${chain}:`, await pushRes.json());
}

async function main() {
  if (!SYNC_SECRET || !GEMINI_API_KEY) throw new Error("SYNC_SECRET tai GEMINI_API_KEY puuttuu!");
  const lidlUrls = await getLidlUrls();
  await syncChain("Lidl", lidlUrls);
  await syncChain("K-Citymarket", ["https://www.k-ruoka.fi/kauppa/tarjoushaku"]);
  await syncChain("Prisma", ["https://www.s-kaupat.fi/tuotteet/kampanjat", "https://www.s-kaupat.fi/tuotteet/tarjoukset"]);
  await syncChain("S-Market", ["https://www.s-kaupat.fi/tuotteet/kampanjat", "https://www.s-kaupat.fi/tuotteet/tarjoukset"]);
}
main();
