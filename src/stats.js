const BOT_RE = /bot|spider|crawl|slurp|curl|wget|python|node|undici|lighthouse|pingdom|uptime|monitor|headless|facebookexternalhit|twitterbot|slackbot|discordbot|telegrambot|whatsapp|bingpreview|applebot|semrush|ahrefs|bytespider|gptbot|claudebot|go-http-client|axios|scrapy|playwright|puppeteer/i;
const VALID_EVENTS = new Set([
  "open", "mode_switch", "city_change", "list_check", "scan_list",
  "cart_add", "report", "push_subscribe", "push_unsubscribe", "session_end"
]);
const EVENT_LABELS = {
  open: "Sovelluksen avaus",
  mode_switch: "Näkymän vaihto",
  city_change: "Kaupungin vaihto",
  list_check: "Kauppalistahaku",
  scan_list: "Kuvanluku",
  cart_add: "Lisäys ostoslistalle",
  report: "Virheraportti",
  push_subscribe: "Push-tilaus",
  push_unsubscribe: "Push-poisto",
  session_end: "Istunnon kesto"
};

const SCHEMA_STMTS = [
  "CREATE TABLE IF NOT EXISTS stats_visitors (canon_id TEXT PRIMARY KEY, first_seen_day TEXT NOT NULL, first_seen_at TEXT NOT NULL, last_seen_day TEXT NOT NULL, last_seen_at TEXT NOT NULL, last_city TEXT, last_mode TEXT, last_env TEXT, last_device TEXT, total_opens INTEGER NOT NULL DEFAULT 0, total_duration_sec INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS stats_aliases (alias_hash TEXT PRIMARY KEY, canon_id TEXT NOT NULL, env TEXT, updated_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS stats_events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, day TEXT NOT NULL, canon_id TEXT NOT NULL, event_type TEXT NOT NULL, city TEXT, env TEXT, device TEXT, mode TEXT, duration_sec INTEGER NOT NULL DEFAULT 0, meta TEXT)",
  "CREATE TABLE IF NOT EXISTS stats_push_subs (endpoint_hash TEXT PRIMARY KEY, canon_id TEXT, city TEXT, env TEXT, device TEXT, active INTEGER NOT NULL DEFAULT 1, subscribed_at TEXT NOT NULL, unsubscribed_at TEXT, updated_at TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS idx_se_day ON stats_events(day)",
  "CREATE INDEX IF NOT EXISTS idx_se_type_day ON stats_events(event_type, day)",
  "CREATE INDEX IF NOT EXISTS idx_se_canon_day ON stats_events(canon_id, day)",
  "CREATE INDEX IF NOT EXISTS idx_sv_first_day ON stats_visitors(first_seen_day)"
];

let schemaReady = false;
const pulseRate = new Map();

async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch(SCHEMA_STMTS.map((s) => db.prepare(s)));
  schemaReady = true;
}

export function statsCors(request) {
  const origin = request.headers.get("Origin") || "";
  let allow = "https://hyvat-diilit.pages.dev";
  if (origin) {
    try {
      const h = new URL(origin).hostname.toLowerCase();
      if (h === "hyvat-diilit.pages.dev" || h.endsWith(".hyvat-diilit.pages.dev") || h === "localhost" || h === "127.0.0.1") {
        allow = origin;
      }
    } catch {}
  }
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Stats-Secret",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function statsJson(request, body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...statsCors(request) }
  });
}

async function sha256Hex(str, len = 24) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(str)));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, len);
}

async function verifySecret(provided, expected) {
  if (!provided || !expected) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(provided))),
    crypto.subtle.digest("SHA-256", enc.encode(String(expected)))
  ]);
  const ua = new Uint8Array(a), ub = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

function getHelsinkiDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Helsinki" }).format(date);
}

function shiftDay(isoDay, delta) {
  const [y, m, d] = isoDay.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

function dayLabel(isoDay) {
  const [, m, d] = isoDay.split("-");
  return `${Number(d)}.${Number(m)}.`;
}

function parseDevice(ua = "") {
  if (/iPad/i.test(ua)) return "iPad";
  if (/iPhone|iPod/i.test(ua)) return "iPhone";
  if (/Android/i.test(ua)) return "Android";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Macintosh|Mac OS X/i.test(ua)) return "macOS";
  if (/Linux|CrOS/i.test(ua)) return "Linux";
  return "Muu";
}

const STATS_FI_CITIES = [
  ["Helsinki", 60.1699, 24.9384], ["Espoo", 60.2055, 24.6559], ["Vantaa", 60.2934, 25.0378],
  ["Tampere", 61.4978, 23.7610], ["Turku", 60.4518, 22.2666], ["Oulu", 65.0121, 25.4651],
  ["Jyväskylä", 62.2426, 25.7473], ["Kuopio", 62.8924, 27.6770], ["Lahti", 60.9827, 25.6612],
  ["Pori", 61.4851, 21.7974], ["Kouvola", 60.8679, 26.7042], ["Joensuu", 62.6010, 29.7636],
  ["Lappeenranta", 61.0587, 28.1887], ["Hämeenlinna", 60.9960, 24.4643], ["Vaasa", 63.0951, 21.6165],
  ["Seinäjoki", 62.7903, 22.8403], ["Rovaniemi", 66.5039, 25.7294], ["Mikkeli", 61.6887, 27.2721],
  ["Porvoo", 60.3932, 25.6651], ["Salo", 60.3831, 23.1338], ["Kotka", 60.4664, 26.9458],
  ["Kokkola", 63.8385, 23.1307], ["Hyvinkää", 60.6310, 24.8617], ["Lohja", 60.2486, 24.0653],
  ["Järvenpää", 60.4737, 25.0899], ["Rauma", 61.1272, 21.5113], ["Kajaani", 64.2222, 27.7278],
  ["Savonlinna", 61.8688, 28.8800], ["Tornio", 65.8481, 24.1466], ["Kemi", 65.7364, 24.5637],
  ["Imatra", 61.1719, 28.7717], ["Riihimäki", 60.7377, 24.7773], ["Kerava", 60.4034, 25.1050],
  ["Iisalmi", 63.5592, 27.1907], ["Ylivieska", 64.0725, 24.5333], ["Raahe", 64.6846, 24.4793],
  ["Maarianhamina", 60.0973, 19.9348], ["Sodankylä", 67.4150, 26.5880], ["Inari", 68.9060, 27.0275],
  ["Ivalo", 68.6599, 27.5389], ["Kittilä", 67.6547, 24.9114], ["Kuusamo", 65.9667, 29.1833],
  ["Utsjoki", 69.9089, 27.0281]
];
let _statsStoresCache = { at: 0, rows: [] };

function statsHaversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseValidCoords(latRaw, lonRaw) {
  if (latRaw === null || latRaw === undefined || latRaw === "" || lonRaw === null || lonRaw === undefined || lonRaw === "") return null;
  const lat = Number(latRaw), lon = Number(lonRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return null;
  return { lat, lon };
}

function sanitizeCityName(raw) {
  return String(raw || "").replace(/[\r\n\t<>]/g, "").trim().slice(0, 40);
}

function isConfirmedCityValue(c) {
  const s = sanitizeCityName(c);
  if (!s) return false;
  if (/^(automaattinen|suomi|tuntematon|ulkomaat|gps-sijainti)$/i.test(s)) return false;
  if (/\(IP\)$/i.test(s)) return false;
  return true;
}

export async function resolveCityByCoords(db, lat, lon, storesOpt = null) {
  const coords = parseValidCoords(lat, lon);
  if (!coords) return "";
  let stores = Array.isArray(storesOpt) ? storesOpt : null;
  if (!stores && db) {
    if (_statsStoresCache.rows.length && Date.now() - _statsStoresCache.at < 300000) {
      stores = _statsStoresCache.rows;
    } else {
      try {
        const { results } = await db.prepare("SELECT city, lat, lon FROM stores WHERE city IS NOT NULL AND city != ''").all();
        stores = Array.isArray(results) ? results : [];
        if (stores.length) _statsStoresCache = { at: Date.now(), rows: stores };
      } catch {
        stores = [];
      }
    }
  }
  let bestCity = "", bestDist = Infinity;
  if (Array.isArray(stores)) {
    for (const st of stores) {
      const c = sanitizeCityName(st?.city);
      const sLa = Number(st?.lat), sLo = Number(st?.lon);
      if (!c || !Number.isFinite(sLa) || !Number.isFinite(sLo)) continue;
      const d = statsHaversineKm(coords.lat, coords.lon, sLa, sLo);
      if (d < bestDist) { bestDist = d; bestCity = c; }
    }
  }
  if (bestCity && bestDist <= 45) return bestCity;

  bestCity = ""; bestDist = Infinity;
  for (const [name, cLa, cLo] of STATS_FI_CITIES) {
    const d = statsHaversineKm(coords.lat, coords.lon, cLa, cLo);
    if (d < bestDist) { bestDist = d; bestCity = name; }
  }
  if (bestCity && bestDist <= 65) return bestCity;
  return "";
}

async function resolveStatsCity(db, rawCity, latRaw, lonRaw, cf) {
  const manual = sanitizeCityName(rawCity);
  if (isConfirmedCityValue(manual)) {
    return { city: manual, isConfirmed: true };
  }
  const coords = parseValidCoords(latRaw, lonRaw);
  if (coords) {
    const gpsCity = await resolveCityByCoords(db, coords.lat, coords.lon);
    if (gpsCity) return { city: gpsCity, isConfirmed: true };
    return { city: "GPS-sijainti", isConfirmed: false };
  }
  const country = String(cf?.country || "").toUpperCase();
  if (country && country !== "FI") {
    return { city: "Ulkomaat", isConfirmed: false };
  }
  const cfCity = sanitizeCityName(cf?.city);
  if (cfCity) {
    return { city: (cfCity + " (IP)").slice(0, 40), isConfirmed: false };
  }
  return { city: "Tuntematon", isConfirmed: false };
}

async function backfillRecentCity(db, canon, city, now) {
  if (!isConfirmedCityValue(city)) return;
  const cutoffIso = new Date(now.getTime() - 5 * 60000).toISOString();
  await db.prepare(
    "UPDATE stats_events SET city = ? WHERE canon_id = ? AND ts >= ? AND (city IS NULL OR city = '' OR city IN ('Tuntematon', 'Ulkomaat', 'GPS-sijainti') OR city LIKE '% (IP)')"
  ).bind(city, canon, cutoffIso).run();
}

function cleanMode(raw) {
  const m = String(raw || "").toLowerCase();
  if (m === "taysi" || m === "täysi" || m === "kaikki") return "taysi";
  if (m === "simppeli") return "simppeli";
  return "";
}

function cleanEnv(raw) {
  return String(raw || "").toLowerCase() === "pwa" ? "pwa" : "selain";
}

async function resolveCanonical(db, env, cid, ip, ua, envKind, nowIso, day, city, isConfirmedCity, mode, device) {
  const salt = env.STATS_SALT || "hyvat-diilit-anon-v1";
  const validCid = /^[a-zA-Z0-9_-]{8,80}$/.test(String(cid || ""));
  const cidHash = validCid ? "c:" + (await sha256Hex(`${salt}|c|${cid}`, 24)) : null;
  const uaMajor = ua.replace(/[\d._]+/g, "").slice(0, 60);
  const fpHash = "f:" + (await sha256Hex(`${salt}|f|${ip}|${device}|${uaMajor}`, 24));

  let canon = null;
  if (cidHash) {
    const row = await db.prepare("SELECT canon_id FROM stats_aliases WHERE alias_hash = ?").bind(cidHash).first();
    if (row?.canon_id) canon = row.canon_id;
  }
  if (!canon) {
    const fpRow = await db.prepare("SELECT canon_id, env, updated_at FROM stats_aliases WHERE alias_hash = ?").bind(fpHash).first();
    if (fpRow?.canon_id) {
      const ageMs = Date.now() - Date.parse(fpRow.updated_at || "1970-01-01");
      if (!cidHash || (fpRow.env && fpRow.env !== envKind && ageMs < 48 * 3600000)) {
        canon = fpRow.canon_id;
      }
    }
  }
  if (!canon) canon = cidHash || fpHash;

  if (cidHash) {
    await db.prepare("INSERT INTO stats_aliases (alias_hash, canon_id, env, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(alias_hash) DO UPDATE SET canon_id = excluded.canon_id, env = excluded.env, updated_at = excluded.updated_at").bind(cidHash, canon, envKind, nowIso).run();
  }
  await db.prepare("INSERT INTO stats_aliases (alias_hash, canon_id, env, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(alias_hash) DO UPDATE SET env = excluded.env, updated_at = excluded.updated_at").bind(fpHash, canon, envKind, nowIso).run();

  let effectiveCity = city;
  if (!isConfirmedCity) {
    const existing = await db.prepare("SELECT last_city FROM stats_visitors WHERE canon_id = ?").bind(canon).first();
    if (existing?.last_city && isConfirmedCityValue(existing.last_city)) {
      effectiveCity = existing.last_city;
    }
  }

  await db.prepare(
    "INSERT INTO stats_visitors (canon_id, first_seen_day, first_seen_at, last_seen_day, last_seen_at, last_city, last_mode, last_env, last_device, total_opens, total_duration_sec) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0) ON CONFLICT(canon_id) DO UPDATE SET last_seen_day = excluded.last_seen_day, last_seen_at = excluded.last_seen_at, last_city = CASE WHEN excluded.last_city IS NOT NULL AND excluded.last_city != '' AND excluded.last_city NOT IN ('Tuntematon', 'Ulkomaat', 'GPS-sijainti') AND excluded.last_city NOT LIKE '% (IP)' THEN excluded.last_city WHEN stats_visitors.last_city IS NOT NULL AND stats_visitors.last_city != '' AND stats_visitors.last_city NOT IN ('Tuntematon', 'Ulkomaat', 'GPS-sijainti') AND stats_visitors.last_city NOT LIKE '% (IP)' THEN stats_visitors.last_city ELSE COALESCE(NULLIF(excluded.last_city, 'Tuntematon'), stats_visitors.last_city) END, last_mode = COALESCE(NULLIF(excluded.last_mode, ''), stats_visitors.last_mode), last_env = excluded.last_env, last_device = excluded.last_device"
  ).bind(canon, day, nowIso, day, nowIso, effectiveCity, mode, envKind, device).run();

  return { canon, effectiveCity };
}

function allowRate(ip) {
  const now = Date.now();
  const list = (pulseRate.get(ip) || []).filter((t) => now - t < 60000);
  if (list.length >= 60) return false;
  list.push(now);
  pulseRate.set(ip, list);
  if (pulseRate.size > 400) {
    for (const [k, v] of pulseRate) {
      const kept = v.filter((t) => now - t < 60000);
      if (kept.length) pulseRate.set(k, kept); else pulseRate.delete(k);
    }
  }
  return true;
}

async function readBodyJson(request) {
  const txt = await request.text().catch(() => "");
  if (!txt || txt.length > 8192) return {};
  try { return JSON.parse(txt) || {}; } catch { return {}; }
}
export async function handlePulse(request, env) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: statsCors(request) });
  if (request.method !== "POST") return statsJson(request, { error: "Metodi ei sallittu" }, 405);
  try {
    const ua = request.headers.get("User-Agent") || "";
    if (!ua || BOT_RE.test(ua)) return statsJson(request, { ok: true, skipped: "bot" });
    const ip = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
    if (!allowRate(ip)) return statsJson(request, { error: "Liian monta pyyntöä" }, 429);

    const body = await readBodyJson(request);
    const eventType = VALID_EVENTS.has(body.type) ? body.type : "open";
    const mode = cleanMode(body.mode);
    const envKind = cleanEnv(body.env);
    const device = parseDevice(ua);
    const meta = String(body.meta || "").replace(/[\r\n\t<>]/g, "").slice(0, 60);
    const dur = Math.max(0, Math.min(3600, Math.round(Number(body.duration_sec) || 0)));
    const now = new Date();
    const nowIso = now.toISOString();
    const day = getHelsinkiDay(now);

    await ensureSchema(env.DB);
    const { city, isConfirmed } = await resolveStatsCity(env.DB, body.city, body.lat, body.lon, request.cf);
    const { canon, effectiveCity } = await resolveCanonical(env.DB, env, body.cid, ip, ua, envKind, nowIso, day, city, isConfirmed, mode, device);

    if (isConfirmed) {
      await backfillRecentCity(env.DB, canon, effectiveCity, now);
    }

    if (eventType === "open") {
      const fbCutoff = new Date(now.getTime() - 30000).toISOString();
      const fb = await env.DB.prepare(
        "SELECT id FROM stats_events WHERE canon_id = ? AND event_type = 'open' AND meta = 'api-fallback' AND ts >= ? ORDER BY id DESC LIMIT 1"
      ).bind(canon, fbCutoff).first();
      if (fb?.id) {
        await env.DB.prepare(
          "UPDATE stats_events SET city = ?, env = ?, device = ?, mode = ?, meta = ? WHERE id = ?"
        ).bind(effectiveCity, envKind, device, mode, meta, fb.id).run();
      } else {
        await env.DB.prepare("INSERT INTO stats_events (ts, day, canon_id, event_type, city, env, device, mode, duration_sec, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(nowIso, day, canon, eventType, effectiveCity, envKind, device, mode, dur, meta).run();
        await env.DB.prepare("UPDATE stats_visitors SET total_opens = total_opens + 1 WHERE canon_id = ?").bind(canon).run();
      }
    } else {
      await env.DB.prepare("INSERT INTO stats_events (ts, day, canon_id, event_type, city, env, device, mode, duration_sec, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(nowIso, day, canon, eventType, effectiveCity, envKind, device, mode, dur, meta).run();
      if (eventType === "session_end" && dur > 0) {
        await env.DB.prepare("UPDATE stats_visitors SET total_duration_sec = total_duration_sec + ? WHERE canon_id = ?").bind(dur, canon).run();
      }
    }

    return statsJson(request, { ok: true });
  } catch (e) {
    return statsJson(request, { error: "Seurantavirhe" }, 500);
  }
}

export async function recordFallbackHit(request, env, url) {
  try {
    const ua = request.headers.get("User-Agent") || "";
    if (!ua || BOT_RE.test(ua) || !env.DB) return;
    const ip = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
    const mode = cleanMode(url.searchParams.get("mode"));
    const device = parseDevice(ua);
    const now = new Date();
    const nowIso = now.toISOString();
    const day = getHelsinkiDay(now);
    const cutoffIso = new Date(now.getTime() - 30 * 60000).toISOString();

    await ensureSchema(env.DB);
    const { city, isConfirmed } = await resolveStatsCity(
      env.DB,
      url.searchParams.get("city"),
      url.searchParams.get("lat"),
      url.searchParams.get("lon"),
      request.cf
    );
    const { canon, effectiveCity } = await resolveCanonical(env.DB, env, url.searchParams.get("cid"), ip, ua, "selain", nowIso, day, city, isConfirmed, mode, device);
    if (isConfirmed) {
      await backfillRecentCity(env.DB, canon, effectiveCity, now);
    }

    const recent = await env.DB.prepare("SELECT id FROM stats_events WHERE canon_id = ? AND event_type = 'open' AND ts >= ? LIMIT 1").bind(canon, cutoffIso).first();
    if (recent) return;

    await env.DB.prepare("INSERT INTO stats_events (ts, day, canon_id, event_type, city, env, device, mode, duration_sec, meta) VALUES (?, ?, ?, 'open', ?, 'selain', ?, ?, 0, 'api-fallback')").bind(nowIso, day, canon, effectiveCity, device, mode).run();
    await env.DB.prepare("UPDATE stats_visitors SET total_opens = total_opens + 1 WHERE canon_id = ?").bind(canon).run();
  } catch {}
}

export async function handlePushSub(request, env) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: statsCors(request) });
  if (request.method !== "POST") return statsJson(request, { error: "Metodi ei sallittu" }, 405);
  try {
    const body = await readBodyJson(request);
    const action = body.action === "unsubscribe" ? "unsubscribe" : "subscribe";
    const endpoint = String(body.endpoint || "").trim();
    if (endpoint.length < 10 || endpoint.length > 1000) return statsJson(request, { error: "Virheellinen endpoint" }, 400);

    const ua = request.headers.get("User-Agent") || "";
    const ip = request.headers.get("CF-Connecting-IP") || "0.0.0.0";
    const mode = cleanMode(body.mode);
    const envKind = cleanEnv(body.env);
    const device = parseDevice(ua);
    const now = new Date();
    const nowIso = now.toISOString();
    const day = getHelsinkiDay(now);
    const epHash = await sha256Hex("push|" + endpoint, 32);

    await ensureSchema(env.DB);
    const { city, isConfirmed } = await resolveStatsCity(env.DB, body.city, body.lat, body.lon, request.cf);
    const { canon, effectiveCity } = await resolveCanonical(env.DB, env, body.cid, ip, ua, envKind, nowIso, day, city, isConfirmed, mode, device);
    if (isConfirmed) {
      await backfillRecentCity(env.DB, canon, effectiveCity, now);
    }

    if (action === "subscribe") {
      await env.DB.prepare("INSERT INTO stats_push_subs (endpoint_hash, canon_id, city, env, device, active, subscribed_at, unsubscribed_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, NULL, ?) ON CONFLICT(endpoint_hash) DO UPDATE SET active = 1, canon_id = excluded.canon_id, city = excluded.city, env = excluded.env, device = excluded.device, unsubscribed_at = NULL, updated_at = excluded.updated_at").bind(epHash, canon, effectiveCity, envKind, device, nowIso, nowIso).run();
    } else {
      await env.DB.prepare("UPDATE stats_push_subs SET active = 0, unsubscribed_at = ?, updated_at = ? WHERE endpoint_hash = ?").bind(nowIso, nowIso, epHash).run();
    }

    const evType = action === "subscribe" ? "push_subscribe" : "push_unsubscribe";
    await env.DB.prepare("INSERT INTO stats_events (ts, day, canon_id, event_type, city, env, device, mode, duration_sec, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '')").bind(nowIso, day, canon, evType, effectiveCity, envKind, device, mode).run();
    return statsJson(request, { ok: true, action });
  } catch {
    return statsJson(request, { error: "Push-seuranta epäonnistui" }, 500);
  }
}

export async function handleStats(request, env, url) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: statsCors(request) });
  if (request.method !== "GET") return statsJson(request, { error: "Metodi ei sallittu" }, 405);
  if (!env.STATS_SECRET) {
    return statsJson(request, { error: "STATS_SECRET puuttuu Workerin asetuksista. Aja: npx wrangler secret put STATS_SECRET" }, 503);
  }
  const auth = request.headers.get("Authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const provided = bearer || request.headers.get("X-Stats-Secret") || url.searchParams.get("key") || "";
  if (!(await verifySecret(provided, env.STATS_SECRET))) {
    return statsJson(request, { error: "Väärä salasana" }, 401);
  }

  try {
    await ensureSchema(env.DB);
    const today = getHelsinkiDay(new Date());
    const rangeParam = (url.searchParams.get("range") || "7d").toLowerCase();
    let range = "7d", fromDay = shiftDay(today, -6), toDay = today;
    if (rangeParam === "today") { range = "today"; fromDay = today; toDay = today; }
    else if (rangeParam === "yesterday") { range = "yesterday"; fromDay = shiftDay(today, -1); toDay = fromDay; }
    else if (rangeParam === "30d") { range = "30d"; fromDay = shiftDay(today, -29); toDay = today; }

    const db = env.DB;
    const [totRow, newRow, durRow, pushActRow, dailyRes, cityRes, envRes, devRes, modeRes, evRes, recRes] = await Promise.all([
      db.prepare("SELECT COUNT(DISTINCT CASE WHEN event_type != 'session_end' THEN canon_id END) AS unique_visitors, SUM(CASE WHEN event_type = 'open' THEN 1 ELSE 0 END) AS total_opens, SUM(CASE WHEN event_type != 'session_end' THEN 1 ELSE 0 END) AS total_events, SUM(CASE WHEN event_type = 'push_subscribe' THEN 1 ELSE 0 END) AS subscribes, SUM(CASE WHEN event_type = 'push_unsubscribe' THEN 1 ELSE 0 END) AS unsubscribes FROM stats_events WHERE day >= ? AND day <= ?").bind(fromDay, toDay).first(),
      db.prepare("SELECT COUNT(DISTINCT e.canon_id) AS c FROM stats_events e JOIN stats_visitors v ON v.canon_id = e.canon_id WHERE e.day >= ? AND e.day <= ? AND e.event_type != 'session_end' AND v.first_seen_day >= ? AND v.first_seen_day <= ?").bind(fromDay, toDay, fromDay, toDay).first(),
      db.prepare("SELECT AVG(duration_sec) AS avg_sec FROM stats_events WHERE day >= ? AND day <= ? AND duration_sec > 0").bind(fromDay, toDay).first(),
      db.prepare("SELECT COUNT(*) AS c FROM stats_push_subs WHERE active = 1").first(),
      db.prepare("SELECT day, COUNT(DISTINCT CASE WHEN event_type != 'session_end' THEN canon_id END) AS unique_visitors, SUM(CASE WHEN event_type = 'open' THEN 1 ELSE 0 END) AS opens, SUM(CASE WHEN event_type = 'open' AND env = 'pwa' THEN 1 ELSE 0 END) AS pwa_opens, SUM(CASE WHEN event_type = 'open' AND env != 'pwa' THEN 1 ELSE 0 END) AS browser_opens, SUM(CASE WHEN event_type = 'push_subscribe' THEN 1 ELSE 0 END) AS subscribes, SUM(CASE WHEN event_type = 'push_unsubscribe' THEN 1 ELSE 0 END) AS unsubscribes, SUM(CASE WHEN event_type != 'session_end' THEN 1 ELSE 0 END) AS events FROM stats_events WHERE day >= ? AND day <= ? GROUP BY day ORDER BY day ASC").bind(fromDay, toDay).all(),
      db.prepare("SELECT city AS name, COUNT(DISTINCT canon_id) AS unique_visitors, SUM(CASE WHEN event_type = 'open' THEN 1 ELSE 0 END) AS opens FROM stats_events WHERE day >= ? AND day <= ? AND city IS NOT NULL AND city != '' GROUP BY city ORDER BY unique_visitors DESC, opens DESC LIMIT 15").bind(fromDay, toDay).all(),
      db.prepare("SELECT env AS key, COUNT(DISTINCT canon_id) AS unique_visitors, SUM(CASE WHEN event_type = 'open' THEN 1 ELSE 0 END) AS opens FROM stats_events WHERE day >= ? AND day <= ? AND event_type != 'session_end' GROUP BY env ORDER BY unique_visitors DESC").bind(fromDay, toDay).all(),
      db.prepare("SELECT device AS name, COUNT(DISTINCT canon_id) AS unique_visitors, SUM(CASE WHEN event_type = 'open' THEN 1 ELSE 0 END) AS opens FROM stats_events WHERE day >= ? AND day <= ? AND event_type != 'session_end' GROUP BY device ORDER BY unique_visitors DESC").bind(fromDay, toDay).all(),
      db.prepare("SELECT mode AS key, COUNT(DISTINCT canon_id) AS unique_visitors, SUM(CASE WHEN event_type = 'open' THEN 1 ELSE 0 END) AS opens FROM stats_events WHERE day >= ? AND day <= ? AND mode IS NOT NULL AND mode != '' AND event_type != 'session_end' GROUP BY mode ORDER BY unique_visitors DESC").bind(fromDay, toDay).all(),
      db.prepare("SELECT event_type, COUNT(*) AS count FROM stats_events WHERE day >= ? AND day <= ? AND event_type != 'session_end' GROUP BY event_type ORDER BY count DESC").bind(fromDay, toDay).all(),
      db.prepare("SELECT ts, day, substr(canon_id, 1, 8) AS short_id, event_type, city, env, device, mode, duration_sec, meta FROM stats_events WHERE day >= ? AND day <= ? ORDER BY id DESC LIMIT 30").bind(fromDay, toDay).all()
    ]);

    const dailyMap = new Map((dailyRes.results || []).map((r) => [r.day, r]));
    const newByDayRes = await db.prepare("SELECT first_seen_day AS day, COUNT(*) AS c FROM stats_visitors WHERE first_seen_day >= ? AND first_seen_day <= ? GROUP BY first_seen_day").bind(fromDay, toDay).all();
    const newByDay = new Map((newByDayRes.results || []).map((r) => [r.day, Number(r.c) || 0]));

    const daily = [];
    for (let d = fromDay; d <= toDay; d = shiftDay(d, 1)) {
      const r = dailyMap.get(d) || {};
      daily.push({
        day: d, label: dayLabel(d),
        unique_visitors: Number(r.unique_visitors) || 0,
        new_visitors: newByDay.get(d) || 0,
        opens: Number(r.opens) || 0,
        pwa_opens: Number(r.pwa_opens) || 0,
        browser_opens: Number(r.browser_opens) || 0,
        subscribes: Number(r.subscribes) || 0,
        unsubscribes: Number(r.unsubscribes) || 0,
        events: Number(r.events) || 0
      });
    }

    const uniq = Number(totRow?.unique_visitors) || 0;
    const nw = Math.min(uniq, Number(newRow?.c) || 0);
    const opens = Number(totRow?.total_opens) || 0;
    return statsJson(request, {
      ok: true, range, from_day: fromDay, to_day: toDay,
      timezone: "Europe/Helsinki", generated_at: new Date().toISOString(),
      totals: {
        unique_visitors: uniq, new_visitors: nw, returning_visitors: Math.max(0, uniq - nw),
        total_opens: opens, total_events: Number(totRow?.total_events) || 0,
        avg_duration_sec: Math.round(Number(durRow?.avg_sec) || 0),
        avg_opens_per_visitor: uniq > 0 ? Number((opens / uniq).toFixed(2)) : 0
      },
      push: {
        active_subscribers: Number(pushActRow?.c) || 0,
        subscribes: Number(totRow?.subscribes) || 0,
        unsubscribes: Number(totRow?.unsubscribes) || 0
      },
      daily,
      cities: (cityRes.results || []).map((r) => ({ name: r.name, unique_visitors: Number(r.unique_visitors) || 0, opens: Number(r.opens) || 0 })),
      environments: (envRes.results || []).map((r) => ({ key: r.key, name: r.key === "pwa" ? "PWA" : "Selain", unique_visitors: Number(r.unique_visitors) || 0, opens: Number(r.opens) || 0 })),
      devices: (devRes.results || []).map((r) => ({ name: r.name || "Muu", unique_visitors: Number(r.unique_visitors) || 0, opens: Number(r.opens) || 0 })),
      modes: (modeRes.results || []).map((r) => ({ key: r.key, name: r.key === "taysi" ? "Täysi" : "Simppeli", unique_visitors: Number(r.unique_visitors) || 0, opens: Number(r.opens) || 0 })),
      events_breakdown: (evRes.results || []).map((r) => ({ event_type: r.event_type, label: EVENT_LABELS[r.event_type] || r.event_type, count: Number(r.count) || 0 })),
      recent_events: (recRes.results || []).map((r) => ({ ...r, label: EVENT_LABELS[r.event_type] || r.event_type }))
    });
  } catch (e) {
    return statsJson(request, { error: "Tilastohaku epäonnistui: " + String(e?.message || e).slice(0, 140) }, 500);
  }
}
