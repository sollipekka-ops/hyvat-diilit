const API_URL = (process.env.API_URL || "https://hyvat-diilit-api.s-ollipekka.workers.dev").trim();
const SYNC_SECRET = (process.env.SYNC_SECRET || "").trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pickGeminiModels() {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`, {
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`Gemini API-avain virheellinen (${res.status}): ${(await res.text()).slice(0, 180)}`);
  const { models = [] } = await res.json();
  const valid = models
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => !/image|audio|tts|embed|robotics|computer-use|deep-research/i.test(n));

  const ranked = [
    ...valid.filter((n) => /flash-lite/i.test(n)),
    ...valid.filter((n) => /flash/i.test(n) && !/flash-lite/i.test(n)),
    ...valid.filter((n) => !/flash/i.test(n))
  ];
  const chosen = [...new Set(ranked)].slice(0, 3);
  if (!chosen.length) throw new Error("Ei sopivaa Gemini-mallia");
  console.log("Valitut Gemini-mallit:", chosen.join(", "));
  return chosen;
}

async function dismissCookies(page) {
  const selectors = [
    "#onetrust-accept-btn-handler",
    '[data-testid="uc-accept-all-button"]',
    'button:has-text("Hyväksy kaikki")',
    'button:has-text("Hyväksy evästeet")',
    'button:has-text("Salli kaikki")',
    'button:has-text("Hyväksy")'
  ];
  for (const sel of selectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 800 })) {
        await btn.click({ timeout: 1000 });
        await page.waitForTimeout(600);
        break;
      }
    } catch {}
  }
}

async function fetchPageText(browser, urls) {
  let combined = "";
  for (const url of urls) {
    let text = "";
    if (browser) {
      const ctx = await browser.newContext({ locale: "fi-FI", userAgent: UA, viewport: { width: 1280, height: 900 } });
      const page = await ctx.newPage();
      await page.route("**/*", (route) => (["image", "media", "font"].includes(route.request().resourceType()) ? route.abort() : route.continue()));
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
        await page.waitForTimeout(2500);
        await dismissCookies(page);
        await page.evaluate(() => window.scrollBy(0, 1800));
        await page.waitForTimeout(1200);
        await page.evaluate(() => window.scrollBy(0, 2200));
        await page.waitForTimeout(1200);
        text = await page.evaluate(() => (document.querySelector("main") || document.body)?.innerText || "");
      } catch (e) {
        console.warn(`Selainhuomautus (${url}):`, e.message);
      } finally {
        await ctx.close().catch(() => {});
      }
    }
    const clean = text.replace(/\s+/g, " ").trim();
    console.log(`GET ${url} -> ${clean.length} merkkiä`);
    combined += "\n" + clean;
  }
  return combined.slice(0, 24000);
}
function scoreDeal(d) {
  const pct = Number(d.discount_pct) || 0;
  const price = Number(d.price) || 0;
  let score = 20 + Math.min(pct, 50) + (price > 0 && price <= 3.5 ? 25 : 0);
  if (String(d.unit_price || "").includes("/kg")) {
    const kg = parseFloat(String(d.unit_price).replace(",", "."));
    if (!Number.isNaN(kg) && kg <= 6.5) score += 20;
  }
  return { score: Math.min(100, score), is_star_deal: score >= 45, star_reason: pct > 0 ? `-${pct}% alennus` : "Viikon poiminta" };
}

async function askGemini(models, label, text) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date());
  const nextWeek = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  const prompt = `Poimi tekstistä kaupan (${label}) ruoka- ja päivittäistavaratarjoukset JSON-taulukkona (max 25 kpl). Ohita navigaatiotekstit ja ota mukaan vain tuotteet joilla on euromääräinen hinta. Tänään on ${today}. Kentät: title (string), category ("Liha & Kala"|"Maito & Juusto"|"Hedelmät & Vihannekset"|"Juomat"|"Kuiva-aineet"|"Herkut"|"Muut"), price (number), regular_price (number|null), discount_pct (number), unit_price (string|null), condition_text (string|null), limit_text (string|null), valid_from ("${today}"), valid_until ("${nextWeek}").\nTeksti:\n${text}`;

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(55000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.1 }
          })
        });
        if (res.status === 429) {
          console.warn(`${label} (${model}) 429 rate limit, odotetaan 12s...`);
          await sleep(12000);
          continue;
        }
        if (!res.ok) {
          console.warn(`${label} (${model}) HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
          break;
        }
        const data = await res.json();
        const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || "[]";
        const match = raw.match(/\[[\s\S]*\]/);
        return JSON.parse(match ? match[0] : raw);
      } catch (e) {
        console.warn(`${label} (${model}) virhe: ${e.message}`);
        break;
      }
    }
  }
  return [];
}

async function pushDeals(chain, items) {
  const valid = (Array.isArray(items) ? items : []).filter((d) => d.title && Number(d.price) > 0);
  console.log(`${chain}: tallennetaan ${valid.length} tarjousta`);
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
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ chain, deals })
  });
  console.log(`${chain} D1 (${push.status}):`, await push.text());
}

async function main() {
  if (!SYNC_SECRET || !GEMINI_API_KEY) throw new Error("SYNC_SECRET tai GEMINI_API_KEY puuttuu!");
  const models = await pickGeminiModels();
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });

  try {
    try {
      const lidlText = await fetchPageText(browser, [
        "https://www.lidl.fi/c/store/alkuviikon-tarjoukset/a10108969",
        "https://www.lidl.fi/c/lidl-plus-tarjoukset/s10036426"
      ]);
      if (lidlText.length > 100) await pushDeals("Lidl", await askGemini(models, "Lidl", lidlText));
    } catch (e) { console.error("Lidl virhe:", e.message); }

    await sleep(4000);

    try {
      const kText = await fetchPageText(browser, [
        "https://www.k-ruoka.fi/k-citymarket/tarjouslehti",
        "https://www.k-ruoka.fi/kauppa/tarjoushaku"
      ]);
      if (kText.length > 100) await pushDeals("K-Citymarket", await askGemini(models, "K-Citymarket", kText));
    } catch (e) { console.error("K-Citymarket virhe:", e.message); }

    await sleep(4000);

    try {
      const sText = await fetchPageText(browser, ["https://www.s-kaupat.fi/tuotteet/kampanjat"]);
      if (sText.length > 100) {
        const sItems = await askGemini(models, "Prisma ja S-Market", sText);
        await pushDeals("Prisma", sItems);
        await pushDeals("S-Market", sItems);
      }
    } catch (e) { console.error("S-ryhma virhe:", e.message); }
  } finally {
    await browser.close().catch(() => {});
  }
  process.exit(0);
}
main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });