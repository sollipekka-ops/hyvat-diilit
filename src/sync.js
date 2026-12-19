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

  return `${jsonChunks.join("\n").slice(0, 20000)}\n${combinedText.slice(0, 18000)}`.trim().slice(0, 48000);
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
  const flyerPaths = [...new Set([...listHtml.matchAll(re)].map((m) => m[1]))].slice(0, 4);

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
      if (!imgUrls.includes(u) && imgUrls.length < 20) imgUrls.push(u);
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

async function fetchSokosHtml(url, state) {
  if (!state.directBlocked) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, "Accept-Language": "fi-FI,fi;q=0.9" },
        signal: AbortSignal.timeout(15000)
      });
      if (res.ok) {
        const html = await res.text();
        if (html.includes("__NEXT_DATA__")) return { html, via: "direct" };
        console.warn("Sokos direct 200 ilman __NEXT_DATA__ (" + url + ", len=" + html.length + ")");
      } else {
        console.warn("Sokos direct HTTP " + res.status + " (" + url + ")");
        if (res.status === 403 || res.status === 429) state.directBlocked = true;
      }
    } catch (e) {
      console.warn("Sokos direct virhe (" + url + "): " + e.message);
      state.directBlocked = true;
    }
  }

  if (state.proxyBlocked) return { html: "", via: "none" };
  const apiBase = (process.env.API_URL || "https://hyvat-diilit-api.s-ollipekka.workers.dev").replace(/\/$/, "");
  const secret = process.env.SYNC_SECRET || "";
  if (!secret) {
    state.proxyBlocked = true;
    return { html: "", via: "none" };
  }

  try {
    const pr = await fetch(apiBase + "/api/admin/proxy", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + secret
      },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(20000)
    });
    const data = await pr.json().catch(() => ({}));
    if (pr.ok && data.status === 200 && typeof data.text === "string" && data.text.includes("__NEXT_DATA__")) {
      return { html: data.text, via: "proxy" };
    }
    console.warn("Sokos proxy HTTP " + pr.status + " / Sokos " + (data.status ?? "?") + " len=" + ((data.text || "").length) + " (" + url + ")");
    if (pr.status === 401 || data.status === 403 || data.status === 429) state.proxyBlocked = true;
  } catch (e) {
    console.warn("Sokos proxy virhe (" + url + "): " + e.message);
    state.proxyBlocked = true;
  }
  return { html: "", via: "none" };
}

function parseSokosProducts(html, sourceLabel) {
  const fmtFiDate = (days) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(
      new Date(Date.now() + days * 86400000)
    );
  const validFrom = fmtFiDate(0);
  const validUntil = fmtFiDate(6);
  const m = html.match(/<script[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return [];
  let nextData;
  try { nextData = JSON.parse(m[1]); } catch { return []; }

  const queries = nextData?.props?.pageProps?.dehydratedState?.queries || [];
  const rawProducts = [];
  for (const q of queries) {
    const list = q?.state?.data?.products;
    if (Array.isArray(list) && list.length > 0) rawProducts.push(...list);
  }

  const parsed = [];
  for (const item of rawProducts) {
    if (!item || typeof item !== "object") continue;
    if (item.stockStatus === "OUT_OF_STOCK") continue;

    const pd = item.priceData || {};
    const regularCents = Number(pd.regular?.priceEuroCents) || 0;
    const discountedCents = Number(pd.discounted?.priceEuroCents) || 0;
    const coopCents = Number(pd.coop?.priceEuroCents) || 0;

    const options = [];
    if (discountedCents > 0 && regularCents > 0 && discountedCents < regularCents) {
      options.push({
        cents: discountedCents,
        pct: Number(pd.discounted?.discountPercent) || Math.round(((regularCents - discountedCents) / regularCents) * 100),
        isCoop: false
      });
    }
    if (coopCents > 0 && regularCents > 0 && coopCents < regularCents) {
      options.push({
        cents: coopCents,
        pct: Number(pd.coop?.discountPercent) || Math.round(((regularCents - coopCents) / regularCents) * 100),
        isCoop: true
      });
    }
    if (options.length === 0) continue;

    options.sort((a, b) => a.cents - b.cents);
    const best = options[0];
    if (best.pct <= 0) continue;

    const fiName = Array.isArray(item.names)
      ? (item.names.find((n) => n?.languageId === "fi")?.value || item.names[0]?.value || "")
      : "";
    const rawTitle = String(fiName || item.name || item.title || "").replace(/\s+/g, " ").trim();
    if (!rawTitle) continue;

    const brandStr = typeof item.brand === "string"
      ? item.brand.trim()
      : (typeof item.brand?.name === "string" ? item.brand.name.trim() : "");
    const title = brandStr && !rawTitle.toLowerCase().startsWith(brandStr.toLowerCase())
      ? brandStr + " " + rawTitle
      : rawTitle;

    const condition_text = best.isCoop
      ? (sourceLabel === "S-Etukorttietu" ? "S-Etukortilla" : "S-Etukortilla · " + sourceLabel)
      : sourceLabel;

    parsed.push({
      sokId: String(item.sokId || item.slug || title),
      title,
      category: "Muut",
      price: Math.round(best.cents) / 100,
      regular_price: Math.round(regularCents) / 100,
      discount_pct: best.pct,
      unit_price: null,
      condition_text,
      limit_text: null,
      valid_from: validFrom,
      valid_until: validUntil,
      _source: sourceLabel
    });
  }
  return parsed;
}

async function fetchSokosDeals() {
  const sources = [
    { url: "https://www.sokos.fi/kategoria/kampanjat/kuvastotarjoukset", label: "Kuvastotarjous", maxPages: 2 },
    { url: "https://www.sokos.fi/kategoria/kampanjat/kampanjaera", label: "Kampanjaerä", maxPages: 2 },
    { url: "https://www.sokos.fi/kategoria/kampanjat/s-etutuotteet", label: "S-Etukorttietu", maxPages: 3 },
    { url: "https://www.sokos.fi/kategoria/kampanjat/outlet", label: "Outlet", maxPages: 3 }
  ];

  const state = { directBlocked: false, proxyBlocked: false };
  const byId = new Map();
  const seenPageIds = new Set();

  for (const src of sources) {
    let addedForSrc = 0;
    for (let page = 1; page <= src.maxPages; page++) {
      if (state.directBlocked && state.proxyBlocked) break;
      const pageUrl = page === 1 ? src.url : src.url + "?sivu=" + page;
      const { html, via } = await fetchSokosHtml(pageUrl, state);
      if (!html) break;

      const items = parseSokosProducts(html, src.label);
      console.log("Sokos [" + src.label + " s." + page + ", " + via + "]: " + items.length + " alennustuotetta");
      if (items.length === 0) break;

      let newOnPage = 0;
      for (const it of items) {
        const pageKey = src.label + ":" + it.sokId;
        if (!seenPageIds.has(pageKey)) {
          seenPageIds.add(pageKey);
          newOnPage++;
        }
        const prev = byId.get(it.sokId);
        if (!prev || it.discount_pct > prev.discount_pct || (it.discount_pct === prev.discount_pct && it.price < prev.price)) {
          byId.set(it.sokId, it);
          if (!prev) addedForSrc++;
        }
      }
      if (newOnPage === 0) break;
    }
    if (addedForSrc > 0) console.log("Sokos " + src.label + ": lisättiin " + addedForSrc + " uniikkia");
    if (state.directBlocked && state.proxyBlocked) break;
  }

  const all = [...byId.values()];
  const isPriority = (d) => d._source === "Kuvastotarjous" || d._source === "Kampanjaerä";
  const priority = all.filter(isPriority).sort((a, b) => b.discount_pct - a.discount_pct || a.price - b.price).slice(0, 75);
  const rest = all.filter((d) => !isPriority(d)).sort((a, b) => b.discount_pct - a.discount_pct || a.price - b.price);
  const selected = [...priority, ...rest.slice(0, Math.max(0, 120 - priority.length))];

  console.log("Sokos yhteensä: " + all.length + " uniikkia alennustuotetta, tallennetaan " + selected.length);
  return selected.map(({ sokId, _source, ...clean }) => clean);
}

async function askGemini(models, label, text, images = []) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date());
  const nextWeek = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  const dealType = "kaikki ruoka- ja päivittäistavaratarjoukset (myös ilman alennusprosenttia, kunhan euromääräinen hinta näkyy) sekä käyttötavara-, koti- ja vaatetarjoukset (käyttötavaroista ja vaatteista vain vähintään 10 % alennukset)";
  const prompt = `Poimi tekstistä, kuvista tai JSON-datasta kaupan (${label}) ${dealType} JSON-taulukkona (max 70 kpl). Ota mukaan vain tuotteet joilla on euromääräinen hinta. Tänään on ${today}. Kentät: title (string), category ("Liha & Kala"|"Maito & Juusto"|"Hedelmät & Vihannekset"|"Juomat"|"Kuiva-aineet"|"Herkut"|"Muut"), price (number), regular_price (number|null), discount_pct (number), unit_price (string|null), condition_text (string|null), limit_text (string|null), valid_from ("${today}"), valid_until ("${nextWeek}").\nData:\n${text}`;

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
  // hdFilterMinDiscount: suodata alle 10% alennukset kayttotavaroista ja vaatteista
  let filteredDeals = deals.filter((d) => {
    const title = (d.title || "").toLowerCase();
    const isNonFood = /(paita|takki|housu|farkut|mekko|neule|huppari|kenkä|kengät|lenkkari|pipo|hanskat|laukku|reppu|lakana|peitto|tyyny|pyyhe|kattila|pannu|imuri|valaisin|lamppu|kynttilä|kynsilakka|huulipuna|meikki|shampoo|hoitoaine|saippua|hammasharja|pesuaine|pusero|toppi|t-paita|colleget|college|shortsit|leggings|hame|liivi|vyö|lompakko|sandaalit|saapas|kumisaapas|urheiluvaate|ulkovaate|sadevaate|haalari|body|potkupuku)/i.test(title) || (d.category || "") === "Käyttötavarat & vaatteet";
    const pct = Number(d.discount_pct || 0);
    const reg = Number(d.regular_price || 0);
    const price = Number(d.price || 0);
    const calcPct = (reg > 0 && price > 0 && reg > price) ? Math.round(((reg - price) / reg) * 100) : pct;
    if (isNonFood && calcPct < 10) return false;
    if (calcPct > 0 && pct === 0) d.discount_pct = calcPct;
    return true;
  });
  filteredDeals.filter((d) => (d.discount_pct || 0) > 0).slice(0, 8).forEach((d) => { d.is_star_deal = true; });
  if (chain === "Sokos") {
    let starCount = 0;
    for (const d of filteredDeals) {
      if (d.is_star_deal && starCount < 15) starCount++;
      else d.is_star_deal = false;
    }
  }
  const push = await fetch(`${API_URL}/api/admin/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${SYNC_SECRET}` },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({ chain, deals: filteredDeals })
  });
  console.log(`${chain} D1 (${push.status}):`, await push.text());
}

function mergeUniqueDeals(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const d of (Array.isArray(list) ? list : [])) {
      if (!d || !d.title || !(Number(d.price) > 0)) continue;
      const key = `${String(d.title).toLowerCase().replace(/[^a-z0-9äöå]+/g, "")}|${Number(d.price).toFixed(2)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(d);
    }
  }
  return out;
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
    // --- LIDL (verkkosivu + Kimbino-tarjouslehti) ---
    try {
      let lidlWeb = [];
      let lidlFlyer = [];
      const lidlText = await scrapeUrls(browser, [
        "https://www.lidl.fi/c/store/alkuviikon-tarjoukset/a10108969",
        "https://www.lidl.fi/c/lidl-plus-tarjoukset/s10036426",
        "https://www.lidl.fi/c/viikon-tarjoukset/s10035940"
      ]);
      if (lidlText.length > 200) lidlWeb = await askGemini(models, "Lidl", lidlText);
      const lidlImgs = await fetchKimbinoImages("lidl", "Lidl");
      if (lidlImgs.length > 0) {
        lidlFlyer = await askGemini(models, "Lidl (tarjouslehti)", "Poimi ENSIN KAIKKI ruoka-, juoma- ja päivittäistavaratarjoukset (liha, kala, juusto, kahvi, maito, hevi, leipä, herkut) euromääräisine hintoineen, myös ilman alennusprosenttia. Ota sen jälkeen mukaan vain vähintään 10% alennuksessa olevat käyttötavarat ja vaatteet.", lidlImgs);
      }
      const lidlAll = mergeUniqueDeals(lidlWeb, lidlFlyer);
      if (lidlAll.length > 0) await pushDeals("Lidl", lidlAll);
    } catch (e) { console.error("Lidl virhe:", e.message); }

    await sleep(2000);

    // --- K-CITYMARKET (K-Ruoka + Kimbino-tarjouslehti) ---
    try {
      let kWeb = [];
      try {
        const kText = await scrapeUrls(browser, ["https://www.k-ruoka.fi/kauppa/tarjoukset"]);
        if (kText.length > 200) kWeb = await askGemini(models, "K-Citymarket (ruoka)", kText);
      } catch (e) { console.warn("K-Ruoka web virhe:", e.message); }
      let kFlyer = [];
      const kImages = await fetchKimbinoImages("k-citymarket", "K-Citymarket");
      if (kImages.length > 0) {
        kFlyer = await askGemini(models, "K-Citymarket", "Poimi ENSIN KAIKKI ruoka-, juoma- ja päivittäistavaratarjoukset (liha, kala, juusto, kahvi, maito, hevi, leipä, herkut) euromääräisine hintoineen, myös ilman alennusprosenttia. Ota sen jälkeen mukaan vain vähintään 10% alennuksessa olevat käyttötavarat ja vaatteet.", kImages);
      }
      const kAll = mergeUniqueDeals(kWeb, kFlyer);
      if (kAll.length > 0) await pushDeals("K-Citymarket", kAll);
    } catch (e) { console.error("K-Citymarket virhe:", e.message); }

    await sleep(2000);

    // --- S-KAUPAT + S-MARKET + PRISMA ---
    let sWebFood = [];
    try {
      const sText = await scrapeUrls(browser, [
        "https://www.s-kaupat.fi/tuotteet/kampanjat",
        "https://www.s-kaupat.fi/kampanjat"
      ]);
      if (sText.length > 200) sWebFood = await askGemini(models, "S-Market ja Prisma", sText);
    } catch (e) { console.error("S-kaupat virhe:", e.message); }

    let sMarketFlyer = [];
    try {
      const smImgs = await fetchKimbinoImages("s-market", "S-Market");
      if (smImgs.length > 0) {
        sMarketFlyer = await askGemini(models, "S-Market (tarjouslehti)", "Poimi ENSIN KAIKKI ruoka-, juoma- ja päivittäistavaratarjoukset (liha, kala, juusto, kahvi, maito, hevi, leipä, herkut) euromääräisine hintoineen, myös ilman alennusprosenttia. Ota sen jälkeen mukaan vain vähintään 10% alennuksessa olevat käyttötavarat ja vaatteet.", smImgs);
      }
    } catch (e) { console.error("S-Market Kimbino virhe:", e.message); }

    const sMarketAll = mergeUniqueDeals(sMarketFlyer, sWebFood);
    if (sMarketAll.length > 0) await pushDeals("S-Market", sMarketAll);

    await sleep(2000);

    let prismaFlyer = [];
    try {
      const prImgs = await fetchKimbinoImages("prisma", "Prisma");
      if (prImgs.length > 0) {
        prismaFlyer = await askGemini(models, "Prisma (tarjouslehti)", "Poimi ENSIN KAIKKI ruoka-, juoma- ja päivittäistavaratarjoukset (liha, kala, juusto, kahvi, maito, hevi, leipä, herkut) euromääräisine hintoineen, myös ilman alennusprosenttia. Ota sen jälkeen mukaan vain vähintään 10% alennuksessa olevat käyttötavarat ja vaatteet.", prImgs);
      }
    } catch (e) { console.error("Prisma Kimbino virhe:", e.message); }

    let prismaNonFoodItems = [];
    try {
      const prismaNonFoodText = await scrapeUrls(browser, [
        "https://www.prisma.fi/kampanjat",
        "https://www.prisma.fi/kategoriat/vaatteet-ja-asusteet"
      ]);
      if (prismaNonFoodText.length > 200) {
        const pItems = await askGemini(models, "Prisma (käyttötavarat & vaatteet)", prismaNonFoodText);
        prismaNonFoodItems = (pItems || []).filter((d) => Number(d.discount_pct || 0) >= 10);
      }
    } catch (e) { console.error("Prisma käyttötavarat virhe:", e.message); }

    const prismaAll = mergeUniqueDeals(prismaFlyer, sWebFood, prismaNonFoodItems);
    if (prismaAll.length > 0) await pushDeals("Prisma", prismaAll);

    await sleep(2000);

    // --- SOKOS ---
    try {
      const sokosItems = await fetchSokosDeals();
      if (sokosItems.length > 0) {
        await pushDeals("Sokos", sokosItems);
      } else {
        console.warn("Sokos: JSON-tarjouksia ei saatu (nykyiset D1-rivien tiedot jätetään ennalleen).");
      }
    } catch (e) { console.error("Sokos virhe:", e.message); }
  } finally {
    await browser.close().catch(() => {});
  }
  process.exit(0);
}
main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });