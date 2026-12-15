const API_URL = (process.env.API_URL || "https://hyvat-diilit-api.s-ollipekka.workers.dev").trim();
const SYNC_SECRET = (process.env.SYNC_SECRET || "").trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchRenderedText(browser, urls) {
  let combined = "";
  for (const url of urls) {
    const page = await browser.newPage({ locale: "fi-FI" });
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      await page.waitForTimeout(4500);
      await page.evaluate(() => window.scrollBy(0, 1800));
      await page.waitForTimeout(1500);
      const text = await page.evaluate(() => document.body?.innerText || "");
      console.log(`GET ${url} -> ${text.length} merkkiä`);
      combined += "\n" + text.replace(/\s+/g, " ").trim();
    } catch (e) {
      console.warn(`Sivuvirhe (${url}):`, e.message);
    } finally {
      await page.close();
    }
  }
  return combined.slice(0, 38000);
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
  const prompt = `Poimi tekstistä ketjun ${chain} ruoka- ja päivittäistavaratarjoukset JSON-taulukkona (max 25 kpl). Tänään on ${today}. Kentät: title (string), category ("Liha & Kala"|"Maito & Juusto"|"Hedelmät & Vihannekset"|"Juomat"|"Kuiva-aineet"|"Herkut"|"Muut"), price (number), regular_price (number|null), discount_pct (number), unit_price (string|null), condition_text (string|null), limit_text (string|null), valid_from ("${today}"), valid_until ("${nextWeek}").\nTeksti:\n${text}`;

  for (const model of ["gemini-3.5-flash-lite", "gemini-3.7-flash"]) {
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

async function main() {
  if (!SYNC_SECRET || !GEMINI_API_KEY) throw new Error("SYNC_SECRET tai GEMINI_API_KEY puuttuu!");
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });

  const targets = [
    { chain: "Lidl", urls: ["https://www.lidl.fi/c/store/alkuviikon-tarjoukset/a10108969", "https://www.lidl.fi/c/lidl-plus-tarjoukset/s10036426"] },
    { chain: "K-Citymarket", urls: ["https://www.k-ruoka.fi/kauppa/tarjoushaku"] },
    { chain: "Prisma", urls: ["https://www.s-kaupat.fi/tuotteet/kampanjat", "https://www.s-kaupat.fi/tuotteet/tarjoukset"] },
    { chain: "S-Market", urls: ["https://www.s-kaupat.fi/tuotteet/kampanjat", "https://www.s-kaupat.fi/tuotteet/tarjoukset"] }
  ];

  for (const { chain, urls } of targets) {
    try {
      const text = await fetchRenderedText(browser, urls);
      const items = await askGemini(chain, text);
      const valid = (Array.isArray(items) ? items : []).filter((d) => d.title && Number(d.price) > 0);
      console.log(`${chain}: poimittu ${valid.length} tarjousta`);
      if (!valid.length) continue;

      const deals = valid.map((d, i) => ({
        ...d,
        id: `${chain.toLowerCase().replace(/[^a-z0-9]/g, "")}-${Date.now()}-${i}`,
        ...scoreDeal(d)
      })).sort((a, b) => b.score - a.score);
      deals.slice(0, 8).forEach((d) => { d.is_star_deal = true; });

      const push = await fetch(`${API_URL}/api/admin/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SYNC_SECRET}` },
        body: JSON.stringify({ chain, deals })
      });
      console.log(`${chain} D1 (${push.status}):`, await push.text());
    } catch (e) {
      console.error(`${chain} virhe:`, e.message);
    }
    await sleep(2500);
  }
  await browser.close();
}
main();
