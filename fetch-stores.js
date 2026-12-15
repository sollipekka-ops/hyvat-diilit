import fs from "node:fs";

const OVERPASS_ENDPOINTS = [
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass-api.de/api/interpreter"
];

// 6 pientä aluetta koko Suomen kattamiseksi (sulkee Pietarin ja Tallinnan pois)
const SLICES = [
  { name: "Uusimaa & PKS", bbox: "59.75,22.5,60.75,26.8" },
  { name: "Varsinais-Suomi & Ahvenanmaa", bbox: "59.9,19.5,62.2,23.5" },
  { name: "Häme, Pirkanmaa & Kaakko", bbox: "60.5,23.5,62.3,29.5" },
  { name: "Keski-Suomi, Savo & Pohjanmaa", bbox: "62.2,21.0,64.2,31.0" },
  { name: "Pohjois-Pohjanmaa & Kainuu", bbox: "64.2,23.5,66.2,30.5" },
  { name: "Lappi", bbox: "66.2,23.0,70.1,30.0" }
];

const HUBS = [
  [60.29, 25.04], [60.21, 24.40], [60.45, 22.27], [61.50, 23.76],
  [61.00, 25.00], [60.95, 27.40], [61.48, 21.80], [62.24, 25.75],
  [62.60, 27.50], [62.60, 29.76], [62.95, 22.20], [65.01, 25.47],
  [64.22, 27.73], [66.50, 25.72]
];

function normalizeChain(name = "", brand = "") {
  const t = `${brand} ${name}`.toLowerCase();
  if (t.includes("k-citymarket")) return "K-Citymarket";
  if (t.includes("prisma")) return "Prisma";
  if (t.includes("s-market")) return "S-Market";
  if (t.includes("lidl")) return "Lidl";
  return null;
}

const esc = (s) => String(s || "").replace(/'/g, "''").trim();

async function fetchSlice(bbox) {
  const ql = `[out:json][timeout:12];(nw["shop"~"^(supermarket|department_store)$"](${bbox}););out center tags;`;
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "HyvatDiilit/1.0" },
        body: `data=${encodeURIComponent(ql)}`,
        signal: AbortSignal.timeout(12000)
      });
      const text = (await res.text()).replace(/^\uFEFF/, "").trim();
      if (res.ok && text.startsWith("{")) {
        const json = JSON.parse(text);
        if (Array.isArray(json.elements)) return json.elements;
      }
    } catch {}
  }
  return null;
}

async function fetchViaPhoton(seen, rows, counts) {
  console.log("Käytetään nopeaa OSM Photon -varahakua...");
  const chains = ["Lidl", "Prisma", "S-Market", "K-Citymarket"];
  for (const [lat, lon] of HUBS) {
    await Promise.all(chains.map(async (q) => {
      try {
        const res = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${lat}&lon=${lon}&limit=50`, {
          headers: { "User-Agent": "HyvatDiilit/1.0" },
          signal: AbortSignal.timeout(10000)
        });
        if (!res.ok) return;
        const data = await res.json();
        for (const f of data.features || []) {
          const p = f.properties || {};
          if (p.countrycode !== "FI" || p.osm_key !== "shop") continue;
          const key = `${p.osm_type || "N"}-${p.osm_id}`;
          if (seen.has(key)) continue;
          const chain = normalizeChain(p.name, q);
          const [flon, flat] = f.geometry?.coordinates || [];
          if (!chain || !flat || !flon) continue;
          seen.add(key);
          rows.push(`INSERT OR REPLACE INTO stores (id, chain, name, city, lat, lon) VALUES ('${esc(`osm-${key}`)}', '${esc(chain)}', '${esc(p.name || chain)}', '${esc(p.city || "Suomi")}', ${flat.toFixed(6)}, ${flon.toFixed(6)});`);
          counts[chain] = (counts[chain] || 0) + 1;
        }
      } catch {}
    }));
  }
}

async function main() {
  const seen = new Set();
  const rows = ["DELETE FROM stores;"];
  const counts = {};
  let overpassOk = 0;

  for (const s of SLICES) {
    process.stdout.write(`Haetaan ${s.name}... `);
    const els = await fetchSlice(s.bbox);
    if (!els) {
      console.log("ruuhkainen");
      continue;
    }
    overpassOk++;
    let added = 0;
    for (const el of els) {
      const key = `${el.type}-${el.id}`;
      if (seen.has(key)) continue;
      const tags = el.tags || {};
      if (tags["addr:country"] && tags["addr:country"] !== "FI") continue;
      const chain = normalizeChain(tags.name, tags.brand);
      const lat = el.lat ?? el.center?.lat;
      const lon = el.lon ?? el.center?.lon;
      if (!chain || !lat || !lon) continue;
      seen.add(key);
      rows.push(`INSERT OR REPLACE INTO stores (id, chain, name, city, lat, lon) VALUES ('${esc(`osm-${key}`)}', '${esc(chain)}', '${esc(tags.name || chain)}', '${esc(tags["addr:city"] || "Suomi")}', ${lat.toFixed(6)}, ${lon.toFixed(6)});`);
      counts[chain] = (counts[chain] || 0) + 1;
      added++;
    }
    console.log(`${added} kauppaa`);
  }

  if (overpassOk < 4) {
    await fetchViaPhoton(seen, rows, counts);
  }

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) throw new Error("Yhtään myymälää ei saatu haettua.");

  fs.writeFileSync("stores.sql", rows.join("\n"), "utf8");
  console.log(`\nValmis! Tallennettu ${total} myymälää tiedostoon stores.sql:`);
  console.table(counts);
}

main().catch((e) => { console.error("Virhe:", e.message); process.exit(1); });
