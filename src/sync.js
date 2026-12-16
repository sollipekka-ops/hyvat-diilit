const API_URL = (process.env.API_URL || "https://hyvat-diilit-api.s-ollipekka.workers.dev").trim();
const SYNC_SECRET = (process.env.SYNC_SECRET || "").trim();
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || "").trim();
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pickGeminiModels() {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`, {
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`Gemini API-avain virheellinen (${res.status})`);
  const { models = [] } = await res.json();
  const valid = models
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => !/2\.5|flash-lite-latest|flash-latest|image|audio|tts|embed|robotics|computer-use|deep-research/i.test(n));

  const ranked = [
    ...valid.filter((n) => /3\.1.*flash-lite/i.test(n)),
    ...valid.filter((n) => /flash-lite/i.test(n)),
    ...valid.filter((n) => /flash/i.test(n) && !/lite/i.test(n)),
    ...valid
  ];
  const chosen = [...new Set(ranked)].slice(0, 4);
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
      if (await btn.isVisible({ timeout: 600 })) {
        await btn.click({ timeout: 900 });
        await page.waitForTimeout(500);
        break;
      }
    } catch {}
  }
}

async function scrapeUrls(browser, urls, followPattern = null) {
  let combinedText = "";
  let jsonChunks = [];
  const queue = [...urls];
  const visited = new Set();

  while (queue.length > 0 && visited.size < 4) {
    const url = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);

    const ctx = await browser.newContext({ locale: "fi-FI", userAgent: UA, viewport: { width: 1366, height: 900 } });
    await ctx.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
      window.chrome = { runtime: {} };
    });
    const page = await ctx.newPage();
    await page.route("**/*", (route) => (["image", "media", "font"].includes(route.request().resourceType()) ? route.abort() : route.continue()));

    page.on("response", async (resp) => {
      try {
        const ct = resp.headers()["content-type"] || "";
        if (ct.includes("json") && /lidl|k-citymarket|k-ruoka|s-kaupat|sokos|kimbino|tarjous|kr-api|_next\/data/i.test(resp.url())) {
          const body = await resp.text();
          if (body.length > 400 && /price|hinta|offer|tarjous|product|tuote|eur|€/i.test(body)) {
            jsonChunks.push(body.slice(0, 14000));
          }
        }
      } catch {}
    });

    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      await page.waitForTimeout(3000);
      await dismissCookies(page);
      await page.evaluate(() => window.scrollBy(0, 1800));
      await page.waitForTimeout(1000);
      await page.evaluate(() => window.scrollBy(0, 2200));
      await page.waitForTimeout(1000);

      if (followPattern) {
        const hrefs = await page.evaluate(() => [...document.querySelectorAll("a[href]")].map((a) => a.href));
        for (const h of hrefs) {
          if (followPattern.test(h) && !visited.has(h) && queue.length < 3) queue.push(h);
        }
      }

      const txt = await page.evaluate(() => document.body?.innerText || "");
      const clean = txt.replace(/\s+/g, " ").trim();
      console.log(`GET ${url} -> teksti ${clean.length} merkkiä, JSON-lohkoja ${jsonChunks.length}`);
      if (clean.length > 250 && !/access denied|forbidden/i.test(clean)) combinedText += "\n" + clean;
    } catch (e) {
      console.warn(`Selainhuomautus (${url}):`, e.message);
    } finally {
      await ctx.close().catch(() => {});
    }
  }

  return `${jsonChunks.join("\n").slice(0, 20000)}\n${combinedText.slice(0, 18000)}`.trim().slice(0, 32000);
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

async function fetchKimbinoImages(slug, label) {
  const listRes = await fetch("https://www.kimbino.fi/" + slug + "/", {
    headers: { "User-Agent": UA, "Accept-Language": "fi-FI,fi;q=0.9" },
    signal: AbortSignal.timeout(15000)
  });
  if (!listRes.ok) return [];
  const listHtml = await listRes.text();
  const re = new RegExp("(?:https?:\\/\\/www\\.kimbino\\.fi)?(\\/" + slug + "\\/" + slug + "-[^\"'#?]+)", "gi");
  const flyerPaths = [...new Set([...listHtml.matchAll(re)].map((m) => m[1]))].slice(0, 2);

  const imgUrls = [];
  for (const fp of flyerPaths) {
    const flyerUrl = "https://www.kimbino.fi" + fp;
    const fRes = await fetch(flyerUrl, {
      headers: { "User-Agent": UA, "Accept-Language": "fi-FI,fi;q=0.9" },
      signal: AbortSignal.timeout(15000)
    });
    if (!fRes.ok) continue;
    const fHtml = await fRes.text();
    const matches = [...fHtml.matchAll(/https?:\/\/eu\.kimbicdn\.com\/thumbor\/[^"'\s>]+\/0x0\/[^"'\s>]+\.(?:jpg|jpeg|webp|png)/gi)]
      .map((m) => m[0]);
    for (const u of [...new Set(matches)]) {
      if (!imgUrls.includes(u) && imgUrls.length < 6) imgUrls.push(u);
    }
  }

  console.log(label + ": ladataan " + imgUrls.length + " tarjouslehden sivukuvaa");
  const images = [];
  for (const u of imgUrls) {
    try {
      const r = await fetch(u, {
        headers: { "User-Agent": UA, "Referer": "https://www.kimbino.fi/" },
        signal: AbortSignal.timeout(15000)
      });
      if (!r.ok) continue;
      const mimeType = (r.headers.get("content-type") || "image/webp").split(";")[0].trim();
      const data = Buffer.from(await r.arrayBuffer()).toString("base64");
      images.push({ mimeType, data });
    } catch {}
  }
  return images;
}

async function fetchSokosText() {
  const urls = [
    "https://www.sokos.fi/kategoria/kampanjat",
    "https://www.sokos.fi/kampanjat/outlet"
  ];
  const jsonParts = [];
  const textParts = [];

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, "Accept-Language": "fi-FI,fi;q=0.9" },
        signal: AbortSignal.timeout(15000)
      });
      if (!res.ok) continue;
      const html = await res.text();

      const ldMatches = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
      for (const m of ldMatches) {
        if (m[1] && m[1].trim().length > 50) jsonParts.push(m[1].trim().slice(0, 12000));
      }

      const nextMatch = html.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
      if (nextMatch && nextMatch[1]) {
        jsonParts.push(nextMatch[1].trim().slice(0, 14000));
      }

      const clean = html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      console.log("GET (fetch) " + url + " -> teksti " + clean.length + " merkkiä, JSON-lohkoja " + jsonParts.length);
      if (clean.length > 250) textParts.push(clean.slice(0, 12000));
    } catch (e) {
      console.warn("Sokos fetch-huomautus (" + url + "):", e.message);
    }
  }

  return (jsonParts.join("\n").slice(0, 18000) + "\n" + textParts.join("\n").slice(0, 18000)).trim().slice(0, 32000);
}

async function askGemini(models, label, text, images = []) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date());
  const nextWeek = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  const dealType = label === "Sokos" ? "kampanja-, kosmetiikka-, koti-, pukeutumis- ja päivittäistavaratarjoukset" : "ruoka- ja päivittäistavaratarjoukset";
  const prompt = `Poimi tekstistä, kuvista tai JSON-datasta kaupan (${label}) ${dealType} JSON-taulukkona (max 25 kpl). Ota mukaan vain tuotteet joilla on euromääräinen hinta. Tänään on ${today}. Kentät: title (string), category ("Liha & Kala"|"Maito & Juusto"|"Hedelmät & Vihannekset"|"Juomat"|"Kuiva-aineet"|"Herkut"|"Muut"), price (number), regular_price (number|null), discount_pct (number), unit_price (string|null), condition_text (string|null), limit_text (string|null), valid_from ("${today}"), valid_until ("${nextWeek}").\nData:\n${text}`;

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(55000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }, ...images.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.data } }))] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.1 }
          })
        });
        if (res.status === 503 || res.status === 429) {
          console.warn(`${label} (${model}) HTTP ${res.status} (yritys ${attempt}/2)`);
          await sleep(4000);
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
  const browser = await chromium.launch({
    headless: !process.env.DISPLAY,
    ignoreDefaultArgs: ["--enable-automation"],
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-blink-features=AutomationControlled"]
  });

  try {
    try {
      const lidlText = await scrapeUrls(browser, [
        "https://www.lidl.fi/c/store/alkuviikon-tarjoukset/a10108969",
        "https://www.lidl.fi/c/lidl-plus-tarjoukset/s10036426"
      ]);
      if (lidlText.length > 200) await pushDeals("Lidl", await askGemini(models, "Lidl", lidlText));
    } catch (e) { console.error("Lidl virhe:", e.message); }

    await sleep(2500);

    try {
      const kImages = await fetchKimbinoImages("k-citymarket", "K-Citymarket");
      if (kImages.length > 0) {
        const kItems = await askGemini(
          models,
          "K-Citymarket",
          "Poimi kaikki elintarvike- ja päivittäistavaratarjoukset sekä euromääräiset hinnat liitteenä olevista K-Citymarketin tarjouslehden sivuista.",
          kImages
        );
        await pushDeals("K-Citymarket", kItems);
      } else {
        console.warn("K-Citymarket: tarjouslehden kuvia ei löytynyt");
      }
    } catch (e) { console.error("K-Citymarket virhe:", e.message); }

    await sleep(2500);

    try {
      const sText = await scrapeUrls(browser, ["https://www.s-kaupat.fi/tuotteet/kampanjat"]);
      if (sText.length > 200) {
        const sItems = await askGemini(models, "Prisma ja S-Market", sText);
        await pushDeals("Prisma", sItems);
        await pushDeals("S-Market", sItems);
      }
    } catch (e) { console.error("S-ryhma virhe:", e.message); }

    await sleep(2500);

    try {
      const sokosText = await fetchSokosText();
      let sokosItems = sokosText.length > 200 ? await askGemini(models, "Sokos", sokosText) : [];
      if (!Array.isArray(sokosItems) || sokosItems.length === 0) {
        const sokosImages = await fetchKimbinoImages("sokos", "Sokos");
        if (sokosImages.length > 0) {
          sokosItems = await askGemini(
            models,
            "Sokos",
            "Poimi kaikki tarjoukset ja euromääräiset hinnat liitteenä olevista Sokoksen tarjouslehden sivuista.",
            sokosImages
          );
        }
      }
      await pushDeals("Sokos", sokosItems);
    } catch (e) { console.error("Sokos virhe:", e.message); }
  } finally {
    await browser.close().catch(() => {});
  }
  process.exit(0);
}
main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });