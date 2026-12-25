import { handlePulse, handleStats, handlePushSub, recordFallbackHit, resolveCityByCoords } from "./stats.js";
import { runScanList } from "./scan-list.js";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS },
  });
const getHelsinkiDate = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(new Date());

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS });
    const url = new URL(request.url);
    if (url.pathname === "/api/pulse") return handlePulse(request, env);
    if (url.pathname === "/api/stats") return handleStats(request, env, url);
    if (url.pathname === "/api/push-sub") return handlePushSub(request, env);
    if (request.method === "GET" && url.pathname === "/api/deals") {
      try {
        const fp = recordFallbackHit(request, env, url);
        if (fp && typeof fp.catch === "function") {
          if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(fp.catch(() => {}));
          else fp.catch(() => {});
        }
      } catch (_) {}
    }
    if (request.method === "GET" && url.pathname === "/") return json({ status: "ok", service: "hyvat-diilit-api" });
    if (request.method === "GET" && url.pathname === "/api/deals") return handleGetDeals(request, url, env);
    if (request.method === "POST" && url.pathname === "/api/report") return handleReport(request, env);
    if (request.method === "POST" && url.pathname === "/api/scan-list") { const o = await runScanList(request, env); return json(o.body, o.status); }
        if (request.method === "POST" && url.pathname === "/api/admin/proxy") {
      if (request.headers.get("Authorization") !== `Bearer ${env.SYNC_SECRET}`) return json({ error: "Unauthorized" }, 401);
      const { url: targetUrl } = await request.json();
      const r = await fetch(targetUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept-Language": "fi-FI,fi;q=0.9"
        }
      });
      return json({ status: r.status, text: await r.text() });
    }
    if (request.method === "POST" && url.pathname === "/api/admin/sync") return handleAdminSync(request, env);
    return json({ error: "Not found" }, 404);
  },
};

let _storesCache = { at: 0, rows: [] };
async function getAllStores(env) {
  if (_storesCache.rows.length && Date.now() - _storesCache.at < 300000) return _storesCache.rows;
  const { results } = await env.DB.prepare("SELECT chain, name, city, lat, lon FROM stores").all();
  const rows = Array.isArray(results) ? results : [];
  if (rows.length) _storesCache = { at: Date.now(), rows };
  return rows;
}
const FI_CITY_COORDS = {
  helsinki:[60.1699,24.9384], espoo:[60.2055,24.6559], vantaa:[60.2934,25.0378],
  tampere:[61.4978,23.7610], turku:[60.4518,22.2666], oulu:[65.0121,25.4651],
  "jyväskylä":[62.2426,25.7473], kuopio:[62.8924,27.6770], lahti:[60.9827,25.6612],
  pori:[61.4851,21.7974], kouvola:[60.8679,26.7042], joensuu:[62.6010,29.7636],
  lappeenranta:[61.0587,28.1887], "hämeenlinna":[60.9960,24.4643], vaasa:[63.0951,21.6165],
  "seinäjoki":[62.7903,22.8403], rovaniemi:[66.5039,25.7294], mikkeli:[61.6887,27.2721],
  porvoo:[60.3932,25.6651], salo:[60.3831,23.1338], kotka:[60.4664,26.9458],
  kokkola:[63.8385,23.1307], "hyvinkää":[60.6310,24.8617], lohja:[60.2486,24.0653],
  "järvenpää":[60.4737,25.0899], rauma:[61.1272,21.5113], kajaani:[64.2222,27.7278],
  savonlinna:[61.8688,28.8800], tornio:[65.8481,24.1466], kemi:[65.7364,24.5637],
  imatra:[61.1719,28.7717], "riihimäki":[60.7377,24.7773], kerava:[60.4034,25.1050],
  iisalmi:[63.5592,27.1907], ylivieska:[64.0725,24.5333], raahe:[64.6846,24.4793], maarianhamina:[60.0973,19.9348],
  "sodankylä":[67.4150,26.5880], inari:[68.9060,27.0275], ivalo:[68.6599,27.5389],
  "kittilä":[67.6547,24.9114], kuusamo:[65.9667,29.1833], utsjoki:[69.9089,27.0281]
};
async function handleGetDeals(request, url, env) {
  const today = getHelsinkiDate();
  const mode = url.searchParams.get("mode") || "simppeli";
  const chainFilter = url.searchParams.get("chain");
  const categoryFilter = url.searchParams.get("category");
  const rawRadius = Number(url.searchParams.get("radius"));
  const radiusKm = rawRadius > 0 ? Math.min(rawRadius, 500) : 15;
  const rawCity = (url.searchParams.get("city") || "").trim();
  const qCity = rawCity && !/^(automaattinen|suomi)$/i.test(rawCity) ? rawCity.toLowerCase() : "";
  const allStores = await getAllStores(env);

  const laS = url.searchParams.get("lat"), loS = url.searchParams.get("lon");
  const qLat = Number(laS), qLon = Number(loS);
  const hasGps = laS !== null && loS !== null && laS !== "" && loS !== "" &&
    Number.isFinite(qLat) && Number.isFinite(qLon) && Math.abs(qLat) <= 90 && Math.abs(qLon) <= 180 && (qLat !== 0 || qLon !== 0);

  let lat = null, lon = null, locationSource = "none";
  if (hasGps) { lat = qLat; lon = qLon; locationSource = "gps"; }
  else if (qCity && FI_CITY_COORDS[qCity]) { [lat, lon] = FI_CITY_COORDS[qCity]; locationSource = "city"; }
  else if (qCity) {
    const hits = allStores.filter((st) => String(st.city || "").trim().toLowerCase() === qCity);
    if (hits.length) {
      lat = hits.reduce((a, st) => a + Number(st.lat), 0) / hits.length;
      lon = hits.reduce((a, st) => a + Number(st.lon), 0) / hits.length;
      locationSource = "city";
    }
  }
  if (lat === null || lon === null) {
    const cfLa = Number(request.cf?.latitude), cfLo = Number(request.cf?.longitude);
    if (Number.isFinite(cfLa) && Number.isFinite(cfLo) && (cfLa !== 0 || cfLo !== 0)) {
      lat = cfLa; lon = cfLo; locationSource = "ip";
    }
  }
  const gpsCity = hasGps && !qCity ? await resolveCityByCoords(env.DB, lat, lon, allStores) : "";
  const city = hasGps ? (qCity ? rawCity : (gpsCity || "GPS-sijainti")) : (qCity ? rawCity : (request.cf?.city || "Suomi"));
  const nearest = Object.create(null), best = Object.create(null);
  if (lat !== null && lon !== null) {
    for (const st of allStores) {
      const sLa = Number(st.lat), sLo = Number(st.lon);
      if (!Number.isFinite(sLa) || !Number.isFinite(sLo)) continue;
      const dist = haversineKm(lat, lon, sLa, sLo), key = String(st.chain || "").toLowerCase();
      if (best[key] === undefined || dist < best[key]) {
        best[key] = dist;
        nearest[st.chain] = nearest[key] = { name: st.name, city: st.city, lat: sLa, lon: sLo, distance_km: Math.round(dist * 10) / 10, within_radius: dist <= radiusKm, distance_type: "linnuntie" };
      }
    }
  }
  let q = "SELECT * FROM deals WHERE valid_from <= ? AND valid_until >= ?";
  const params = [today, today];
  if (mode === "simppeli") q += " AND is_star_deal = 1";
  if (chainFilter && chainFilter !== "Kaikki") { q += " AND chain = ?"; params.push(chainFilter); }
  if (categoryFilter && categoryFilter !== "Kaikki") { q += " AND category = ?"; params.push(categoryFilter); }
  q += " ORDER BY is_star_deal DESC, score DESC, discount_pct DESC";
  const { results: rawDeals } = await env.DB.prepare(q).bind(...params).all();
  const deals = (rawDeals || []).map((d) => ({
    ...d, is_star_deal: Boolean(d.is_star_deal), is_last_day: d.valid_until === today,
    nearest_store: nearest[d.chain] || nearest[String(d.chain || "").toLowerCase()] || null,
  }));
  const metaRow = await env.DB.prepare("SELECT MAX(last_success_at) AS last_updated FROM sync_meta").first();
  return json({ meta: { date: today, city, lat, lon, location_source: locationSource, distance_type: "linnuntie", stores_count: allStores.length, radius_km: radiusKm, last_updated: metaRow?.last_updated || null, total_deals: deals.length }, deals });
}
async function handleReport(request, env) {
  const body = await request.json().catch(() => null);
  if (!body?.deal_id || !body?.reason) return json({ error: "deal_id ja reason vaaditaan" }, 400);
  await env.DB.prepare(`INSERT INTO deal_reports (deal_id, reason, created_at) VALUES (?, ?, ?)`)
    .bind(String(body.deal_id), String(body.reason).slice(0, 200), new Date().toISOString()).run();
  return json({ ok: true });
}

async function handleAdminSync(request, env) {
  try {
    if (!env.SYNC_SECRET || request.headers.get("Authorization") !== `Bearer ${env.SYNC_SECRET}`) {
      return json({ error: "Unauthorized" }, 401);
    }
    const { chain, deals } = (await request.json().catch(() => null)) || {};
    if (!chain || !Array.isArray(deals) || deals.length === 0) return json({ error: "Tyhjä data" }, 400);

    const now = new Date().toISOString();
    const today = getHelsinkiDate();
    const cleanDeals = deals.slice(0, 200).map((d, i) => ({
      id: String(d.id || `${chain.toLowerCase()}-${Date.now()}-${i}`),
      title: String(d.title || "Tarjous").slice(0, 200),
      category: String(d.category || "Muut"),
      price: Number.isFinite(Number(d.price)) ? Number(d.price) : 0,
      regular_price: d.regular_price !== null && d.regular_price !== undefined && Number.isFinite(Number(d.regular_price))
        ? Number(d.regular_price)
        : null,
      discount_pct: Number.isFinite(Number(d.discount_pct)) ? Math.round(Number(d.discount_pct)) : 0,
      unit_price: d.unit_price ? String(d.unit_price) : null,
      condition_text: d.condition_text ? String(d.condition_text) : null,
      limit_text: d.limit_text ? String(d.limit_text) : null,
      valid_from: String(d.valid_from || today),
      valid_until: String(d.valid_until || today),
      score: Number.isFinite(Number(d.score)) ? Math.round(Number(d.score)) : 0,
      is_star_deal: d.is_star_deal ? 1 : 0,
      star_reason: d.star_reason ? String(d.star_reason) : null,
    }));

    const stmts = [env.DB.prepare(`DELETE FROM deals WHERE chain = ?`).bind(chain)];
    const ROW_CHUNK = 5;
    const rowPlaceholders = "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";

    for (let i = 0; i < cleanDeals.length; i += ROW_CHUNK) {
      const chunk = cleanDeals.slice(i, i + ROW_CHUNK);
      const valuesSql = chunk.map(() => rowPlaceholders).join(", ");
      const binds = [];
      for (const d of chunk) {
        binds.push(
          d.id, chain, d.title, d.category, d.price, d.regular_price,
          d.discount_pct, d.unit_price, d.condition_text, d.limit_text,
          d.valid_from, d.valid_until, d.score, d.is_star_deal, d.star_reason, now
        );
      }
      stmts.push(
        env.DB.prepare(
          `INSERT INTO deals (id, chain, title, category, price, regular_price, discount_pct, unit_price, condition_text, limit_text, valid_from, valid_until, score, is_star_deal, star_reason, updated_at)
           VALUES ${valuesSql}`
        ).bind(...binds)
      );
    }

    stmts.push(
      env.DB.prepare(
        `INSERT INTO sync_meta (chain, last_success_at, deal_count) VALUES (?, ?, ?)
         ON CONFLICT(chain) DO UPDATE SET last_success_at = excluded.last_success_at, deal_count = excluded.deal_count`
      ).bind(chain, now, cleanDeals.length)
    );

    await env.DB.batch(stmts);
    return json({ ok: true, chain, inserted: cleanDeals.length, updated_at: now });
  } catch (err) {
    return json({ error: String(err?.message || err), stack: String(err?.stack || "").slice(0, 400) }, 500);
  }
}
