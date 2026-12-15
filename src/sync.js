const API_URL = (process.env.API_URL || "https://hyvat-diilit-api.s-ollipekka.workers.dev").trim();
const SYNC_SECRET = (process.env.SYNC_SECRET || "").trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pickGeminiModel() {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`, {
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`Gemini mallilista HTTP ${res.status}: ${await res.text()}`);
  const { models = [] } = await res.json();
  const valid = models
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""));
  const preferred = valid.find((n) => n.includes("flash") && !n.includes("image") && !n.includes("audio")) || valid[0];
  if (!preferred) throw new Error("Ei sopivaa Gemini-mallia saatavilla");
  console.log("Valittu Gemini-malli:", preferred);
  return preferred;
}

async function fetchFastText(browser, urls) {
  let combined = "";
  for (const url of urls) {
    const context = await browser.newContext({
      locale: "fi-FI",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
    });
    const page = await context.newPage();
    await page.route("**/*", (route) => {
      const type = route.request().resourceType();
      if (["image", "media", "font", "stylesheet"].includes(type)) return route.abort();
      return route.continue();
    });
    try {
      await Promise.race([
        (async () => {
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15000 });
          await page.waitForTimeout(3000);
          await page.evaluate(() => window.scrollBy(0, 1500));
          await page.waitForTimeout(1000);
        })(),
        new Promise((_, rej) => setTimeout(() => rej(new Error("Sivun aikakatkaisu 20s")), 20000))
      ]);
      const text = await page.evaluate(() => document.body?.innerText || "");
      console.log(`GET ${url} -> ${text.length} merkkiä`);
      combined += "\n" + text.replace(/\s+/g, " ").trim();
    } catch (e) {
      console.warn(`Sivuvirhe (${url}):`, e.message);
    } finally {
      await context.close().catch(() => {});
    }
  }
  return combined.slice(0, 32000);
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

async function askGemini(model, chain, text) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date());
  const nextWeek = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  const prompt = `Poimi tekstistä ketjun ${chain} ruoka- ja päivittäistavaratarjoukset JSON-taulukkona (max 25 kpl). Tänään on ${today}. Kentät: title (string), category ("Liha & Kala"|"Maito & Juusto"|"Hedelmät & Vihannekset"|"Juomat"|"Kuiva-aineet"|"Herkut"|"Muut"), price (number), regular_price (number|null), discount_pct (number), unit_price (string|null), condition_text (string|null), limit_text (string|null), valid_from ("${today}"), valid_until ("${nextWeek}").\nTeksti:\n${text}`;

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(25000),
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0.1 }
    })
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
  const match = raw.match(/\[[\s\S]*\]/);
  try { return JSON.parse(match ? match[0] : raw); } catch { return []; }
}

async function pushDeals(chain, items) {
  const valid = (Array.isArray(items) ? items : []).filter((d) => d.title && Number(d.price) > 0);
  console.log(`${chain}: poimittu ${valid.length} tarjousta`);
  if (!valid.length) return;
  const deals = valid.map((d, i) => ({
    ...d,
    id: `${chain.toLowerCase().replace(/[^a-z0-9]/g, "")}-${Date.now()}-${i}`,
    ...scoreDeal(d)
  })).sort((a, b) => b.score - a.score);
  deals.slice(0, 8).forEach((d) => { d.is_star_deal = true; });

  const push = await fetch(`${API_URL}/api/admin/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SYNC_SECRET}` },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ chain, deals })
  });
  console.log(`${chain} D1 (${push.status}):`, await push.text());
}

async function main() {
  if (!SYNC_SECRET || !GEMINI_API_KEY) throw new Error("SYNC_SECRET tai GEMINI_API_KEY puuttuu!");
  const model = await pickGeminiModel();
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
  });

  try {
    const lidlText = await fetchFastText(browser, ["https://www.lidl.fi/c/store/alkuviikon-tarjoukset/a10108969", "https://www.lidl.fi/c/lidl-plus-tarjoukset/s10036426"]);
    if (lidlText.length > 100) await pushDeals("Lidl", await askGemini(model, "Lidl", lidlText));

    const kText = await fetchFastText(browser, ["https://www.k-ruoka.fi/kauppa/tarjoushaku"]);
    if (kText.length > 100) await pushDeals("K-Citymarket", await askGemini(model, "K-Citymarket", kText));

    const sText = await fetchFastText(browser, ["https://www.s-kaupat.fi/tuotteet/kampanjat", "https://www.s-kaupat.fi/tuotteet/tarjoukset"]);
    if (sText.length > 100) {
      await pushDeals("Prisma", await askGemini(model, "Prisma", sText));
      await sleep(2000);
      await pushDeals("S-Market", await askGemini(model, "S-Market", sText));
    }
  } finally {
    await browser.close().catch(() => {});
  }
  process.exit(0);
}
main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });
