import fs from "fs";
import path from "path";
import vm from "vm";
import { execFileSync } from "child_process";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const PBF_URL = "https://download.geofabrik.de/europe/finland-latest.osm.pbf";
const PBF_FILE = "finland-latest.osm.pbf";
const PARSER_FILE = "parse-osm-pbf.cjs";
const OUT_SQL = "stores-fi.sql";
const APPLY_D1 = process.argv.includes("--apply") || process.argv.includes("--d1");
const KEEP_PBF = process.argv.includes("--keep-pbf");
const KEEP_FOR_MEN = process.argv.includes("--keep-for-men");

const sq = (v) => "'" + String(v ?? "").replace(/\s+/g, " ").trim().replace(/'/g, "''") + "'";
function distKm(a, b, c, d) {
  const R = 6371, dLa = ((c - a) * Math.PI) / 180, dLo = ((d - b) * Math.PI) / 180;
  const x = Math.sin(dLa / 2) ** 2 + Math.cos((a * Math.PI) / 180) * Math.cos((c * Math.PI) / 180) * Math.sin(dLo / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

function ensurePbf() {
  if (fs.existsSync(PBF_FILE) && fs.statSync(PBF_FILE).size > 100 * 1024 * 1024) {
    console.log("Kaytetaan olemassa olevaa PBF-tiedostoa:", PBF_FILE);
    return;
  }
  console.log("Ladataan Geofabrik PBF:", PBF_URL);
  execFileSync("curl.exe", ["-L", "--fail", "--retry", "3", "--connect-timeout", "15", "-o", PBF_FILE, PBF_URL], { stdio: "inherit" });
}

function loadParserFunctions() {
  if (!fs.existsSync(PARSER_FILE)) {
    throw new Error("Puuttuu " + path.resolve(PARSER_FILE) + " — pida parse-osm-pbf.cjs tyohakemistossa.");
  }
  const raw = fs.readFileSync(PARSER_FILE, "utf8");
  const cut = raw.indexOf("const t0 = Date.now()");
  const code = (cut === -1 ? raw : raw.slice(0, cut)) + "\n;globalThis.__PBF_API__ = { forEachBlob, parseBlock, decodeStrings, parseGroup, readNode, readDense, readWay, readRel, cls, inFi, cityOf, MATCH_STR };";
  vm.runInThisContext(code, { filename: PARSER_FILE });
  return globalThis.__PBF_API__;
}
function parseOsmStores(api) {
  const { forEachBlob, parseBlock, decodeStrings, parseGroup, readNode, readDense, readWay, readRel, cls, inFi, cityOf, MATCH_STR } = api;
  const fd = fs.openSync(PBF_FILE, "r");
  const size = fs.statSync(PBF_FILE).size;
  const cands = [], rawWays = [], rawRels = [], needNodes = new Set(), needWays = new Set();

  forEachBlob(fd, size, (raw) => {
    const blk = parseBlock(raw);
    if (!blk.stB) return;
    const st = decodeStrings(blk.stB);
    let hit = false;
    for (let i = 1; i < st.length; i++) if (MATCH_STR.test(st[i])) { hit = true; break; }
    if (!hit) return;

    for (const gb of blk.groups) {
      const g = parseGroup(gb);
      for (const nb of g.nodes) {
        const n = readNode(nb, st, blk.gran, blk.latOff, blk.lonOff);
        const ch = cls(n.tags);
        if (ch && inFi(n.lat, n.lon, n.tags)) {
          cands.push({ id: "osm_n" + n.id, chain: ch, name: String(n.tags.name || ch).trim(), city: cityOf(n.tags), isDept: n.tags.shop === "department_store", lat: n.lat, lon: n.lon });
        }
      }
      for (const db of g.denses) {
        readDense(db, st, blk.gran, blk.latOff, blk.lonOff, (id, lat, lon, tags) => {
          if (!tags) return;
          const ch = cls(tags);
          if (ch && inFi(lat, lon, tags)) {
            cands.push({ id: "osm_n" + id, chain: ch, name: String(tags.name || ch).trim(), city: cityOf(tags), isDept: tags.shop === "department_store", lat, lon });
          }
        });
      }
      for (const wb of g.ways) {
        const w = readWay(wb, st);
        const ch = cls(w.tags);
        if (ch && w.refs.length) {
          rawWays.push({ id: "osm_w" + w.id, chain: ch, name: String(w.tags.name || ch).trim(), city: cityOf(w.tags), isDept: w.tags.shop === "department_store", tags: w.tags, refs: w.refs });
          for (const r of w.refs) needNodes.add(r);
        }
      }
      for (const rb of g.rels) {
        const r = readRel(rb, st);
        const ch = cls(r.tags);
        if (!ch || !r.mids.length) continue;
        const nids = [], wids = [];
        for (let i = 0; i < r.mids.length; i++) {
          if (r.types[i] === 0) { nids.push(r.mids[i]); needNodes.add(r.mids[i]); }
          else if (r.types[i] === 1) { wids.push(r.mids[i]); needWays.add(r.mids[i]); }
        }
        if (nids.length || wids.length) {
          rawRels.push({ id: "osm_r" + r.id, chain: ch, name: String(r.tags.name || ch).trim(), city: cityOf(r.tags), isDept: r.tags.shop === "department_store", tags: r.tags, nids, wids });
        }
      }
    }
  });

  const wayRefs = new Map();
  if (needWays.size) {
    forEachBlob(fd, size, (raw) => {
      const blk = parseBlock(raw);
      for (const gb of blk.groups) for (const wb of parseGroup(gb).ways) {
        const w = readWay(wb, null);
        if (needWays.has(w.id)) { wayRefs.set(w.id, w.refs); for (const r of w.refs) needNodes.add(r); }
      }
      if (wayRefs.size >= needWays.size) return false;
    });
  }
  const nc = new Map();
  if (needNodes.size) {
    forEachBlob(fd, size, (raw) => {
      const blk = parseBlock(raw);
      for (const gb of blk.groups) {
        const g = parseGroup(gb);
        for (const nb of g.nodes) { const n = readNode(nb, null, blk.gran, blk.latOff, blk.lonOff); if (needNodes.has(n.id)) nc.set(n.id, [n.lat, n.lon]); }
        for (const db of g.denses) readDense(db, null, blk.gran, blk.latOff, blk.lonOff, (id, lat, lon) => { if (needNodes.has(id)) nc.set(id, [lat, lon]); });
      }
      if (nc.size >= needNodes.size) return false;
    });
  }
  fs.closeSync(fd);

  const avg = (ids) => {
    let sl = 0, so = 0, c = 0;
    for (const id of ids) { const xy = nc.get(id); if (xy) { sl += xy[0]; so += xy[1]; c++; } }
    return c ? [sl / c, so / c] : null;
  };
  for (const w of rawWays) { const xy = avg(w.refs); if (xy && inFi(xy[0], xy[1], w.tags)) cands.push({ ...w, lat: xy[0], lon: xy[1] }); }
  for (const r of rawRels) {
    const ids = [...r.nids];
    for (const wid of r.wids) if (wayRefs.has(wid)) ids.push(...wayRefs.get(wid));
    const xy = avg(ids);
    if (xy && inFi(xy[0], xy[1], r.tags)) cands.push({ ...r, lat: xy[0], lon: xy[1] });
  }

  cands.sort((a, b) => (b.isDept ? 1 : 0) - (a.isDept ? 1 : 0) || (b.city ? 1 : 0) - (a.city ? 1 : 0) || b.name.length - a.name.length);
  const kept = [];
  for (const c of cands) {
    const lat = Math.round(c.lat * 1e6) / 1e6;
    const lon = Math.round(c.lon * 1e6) / 1e6;
    const city = c.city === "Naanali" ? "Naantali" : (c.name === "Sokos Lappeenranta" && !c.city ? "Lappeenranta" : c.city);
    const d = kept.find((k) => k.chain === c.chain && distKm(k.lat, k.lon, lat, lon) < 0.25);
    if (d) { if (!d.city && city) d.city = city; }
    else kept.push({ id: c.id, chain: c.chain, name: c.name, city, lat, lon });
  }
  return kept;
}

function readCustomStoresFromD1() {
  try {
    const raw = execFileSync("npx", ["wrangler", "d1", "execute", "hyvat-diilit-db", "--remote", "--json", "--command", "SELECT id, chain, name, city, lat, lon FROM stores WHERE id LIKE 'manual_%' OR id LIKE 'legacy_%';"], { encoding: "utf8", shell: true });
    const start = raw.indexOf("[");
    if (start === -1) return [];
    const parsed = JSON.parse(raw.slice(start));
    const rows = parsed?.[0]?.results;
    return Array.isArray(rows) ? rows : [];
  } catch (e) {
    console.warn("Varoitus: manual_/legacy-rivien haku D1:sta ei onnistunut:", e.message);
    return [];
  }
}
(() => {
  ensurePbf();
  const api = loadParserFunctions();
  let kept = parseOsmStores(api);

  const custom = readCustomStoresFromD1();
  let preserved = 0;
  for (const row of custom) {
    const id = String(row.id || "").trim();
    const chain = String(row.chain || "").trim();
    const name = String(row.name || "").trim();
    const city = String(row.city || "").trim();
    const lat = Number(row.lat), lon = Number(row.lon);
    if (!id || !chain || !name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const idx = kept.findIndex((k) => k.id === id || (k.chain === chain && distKm(k.lat, k.lon, lat, lon) < 0.15));
    if (idx >= 0) {
      kept[idx] = { id, chain, name, city: city || kept[idx].city, lat: kept[idx].lat, lon: kept[idx].lon };
    } else {
      kept.push({ id, chain, name, city, lat, lon });
    }
    preserved++;
  }

  if (!KEEP_FOR_MEN) {
    kept = kept.filter((s) => !(s.chain === "Sokos" && /for men/i.test(s.name)));
  }

  const seenIds = new Set();
  kept = kept.map((s, idx) => {
    let id = String(s.id || "").trim();
    if (!id || id === "null" || id === "undefined" || seenIds.has(id)) {
      id = "store_" + (idx + 1);
    }
    seenIds.add(id);
    return { ...s, id };
  });

  const byChain = {};
  for (const s of kept) byChain[s.chain] = (byChain[s.chain] || 0) + 1;
  console.log("Myymaloita yhteensa:", kept.length, "| Sailytetty manual/legacy:", preserved, "| Ketjuttain:", JSON.stringify(byChain));

  const sql = ["DELETE FROM stores;"];
  for (let i = 0; i < kept.length; i += 25) {
    sql.push("INSERT OR REPLACE INTO stores (id, chain, name, city, lat, lon) VALUES " + kept.slice(i, i + 25).map((s) => `(${sq(s.id)}, ${sq(s.chain)}, ${sq(s.name)}, ${sq(s.city)}, ${s.lat}, ${s.lon})`).join(", ") + ";");
  }
  fs.writeFileSync(OUT_SQL, sql.join("\n") + "\n", "utf8");
  console.log("Kirjoitettu:", OUT_SQL);

  if (APPLY_D1) {
    execFileSync("npx", ["wrangler", "d1", "execute", "hyvat-diilit-db", "--remote", "--file=" + OUT_SQL], { stdio: "inherit", shell: true });
    if (!KEEP_PBF && fs.existsSync(PBF_FILE)) {
      fs.unlinkSync(PBF_FILE);
      console.log("Poistettu valiaikainen:", PBF_FILE);
    }
  }
})();
