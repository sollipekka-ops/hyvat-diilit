(function () {
  var STORAGE_KEY = "hd_shopping_list_v1";
  var API_FALLBACK = "https://hyvat-diilit-api.s-ollipekka.workers.dev";
  var COLORS = { "K-Citymarket": "#FF6600", Prisma: "#00A651", "S-Market": "#00A651", Lidl: "#0050AA", Sokos: "#E30613" };
  var SYN = [
    [["kana","kanan","kanaa","broileri","broileria","broiler","kanafilee","kananpoika"], ["kana","broiler","kananpo"], ["kananmuna","muna"]],
    [["muna","munat","munia","kananmuna","kananmunat","kananmunia"], ["kananmun","\\bmun[ai]"]],
    [["lohi","lohta","lohen","kirjolohi","kirjolohta","savulohi","graavilohi"], ["lohi","kirjoloh","savuloh","graaviloh"]],
    [["jauheliha","jauhelihaa","jauhelihan"], ["jauhelih"]],
    [["kahvi","kahvia","kahvin","juhla mokka","presidentti","kulta katriina","paulig"], ["kahvi","juhla mokka","presidentti","kulta katriina","paulig"], ["kahvikuppi","kahvimuki","kahvinkeitin"]],
    [["maito","maitoa","maidon","kevytmaito","rasvaton maito","täysmaito"], ["maito"], ["maitosuklaa","kookosmaito","mantelimaito"]],
    [["kauramaito","kaurajuoma","oatly","ikaffe"], ["kauramaito","kaurajuoma","oatly","ikaffe"]],
    [["voi","voita","voin","oivariini","margariini","levite","levitettä"], ["\\bvoi\\b","meijerivoi","voita","oivariini","margariini","levite","ingmariini"], ["voide","voima","voitelu"]],
    [["juusto","juustoa","oltermanni","edam","emmental","arkijuusto","kermajuusto"], ["juusto","oltermanni","edam","emmental","mozzarella","cheddar","feta","halloumi"]],
    [["leipä","leipää","ruisleipä","paahtoleipä","sämpylä","reissumies","ruispalat"], ["leipä","ruispal","reissumies","paahtolei","sämpyl","rieska","patonki"]],
    [["wc","wc-paperi","wc paperi","vessapaperi","vessapaperia","toalettipaperi"], ["wc-paper","wc paper","vessapaper","toalettipaper","lambi","serla","embo"]],
    [["talouspaperi","talouspaperia"], ["talouspaper","talous-paper"]],
    [["rahka","rahkaa","maitorahka","proteiinirahka","skyr"], ["rahka","skyr"]],
    [["jogurtti","jugurtti","jogurttia","jugurttia"], ["jogurt","jugurt"]],
    [["pasta","pastaa","makaroni","makaronia","spagetti","spagettia","penne"], ["pasta","makaron","spaget","penne","fusilli","lasagne"]],
    [["riisi","riisiä","jasmiiniriisi","basmatiriisi"], ["riisi"]],
    [["makkara","makkaraa","lenkki","nakki","nakit","nakkeja","grillimakkara"], ["makkara","lenkki","nakki","nakit","nakkej","kabanossi","wilhelm","hiillos","poprilli"]],
    [["kurkku","kurkkua"], ["kurkku"]],
    [["tomaatti","tomaattia","tomaatit","tomaatteja","kirsikkatomaatti"], ["tomaat"]],
    [["peruna","perunaa","perunoita","perunat","pottu","pottuja"], ["perun"]],
    [["banaani","banaania","banaanit","banaaneja","bansku"], ["banaan"]],
    [["omena","omenaa","omenat","omenoita","omppu"], ["omen"]],
    [["porkkana","porkkanaa","porkkanoita","porkkanat"], ["porkkan"]],
    [["pesuaine","pyykinpesu","pyykinpesuaine","konetiski","tiskiaine","fairy"], ["pyykinpesu","konetiski","tiskiaine","pesuaine","pesuneste","fairy","ariel","serto","finish"]],
    [["limu","limsa","pepsi","coca-cola","cocacola","cola","fanta","sprite","jaffa"], ["pepsi","coca-cola","coca cola","cola","fanta","sprite","jaffa","virvoitusjuoma"]],
    [["vaippa","vaipat","vaippoja","pampers","libero"], ["vaip","pampers","libero"]],
    [["suklaa","suklaata","fazerin sininen","karl fazer"], ["suklaa","fazer"]],
    [["oliiviöljy","rypsiöljy","ruokaöljy","öljy"], ["oliiviöljy","rypsiöljy","ruokaöljy","öljy"], ["hiusöljy","kasvoöljy","vartaloöljy","partaöljy","moottoriöljy"]],
    [["kinkku","kinkkua","leikkele","leikkeleet","meetvursti","metukka"], ["kinkku","leikkel","meetvurst","metuk","kalkkunaleike","broilerileike"]]
  ];
  var fbDeals = null, chainFilter = "Kaikki", lastRaw = "";
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]; }); }
  function clean(raw) {
    return String(raw || "").trim()
      .replace(/^[-*•☐☑✓✔\[\]\s]+/, "").replace(/^\d+[.)]\s+/, "")
      .replace(/^\d+(?:[.,]\d+)?\s*(?:x|kpl|pkt|prk|tlk|rs|ps|plo|l|dl|kg|g|ml|cl|rll)\b\s*/i, "")
      .replace(/^\d+\s+/, "")
      .replace(/\s+\d+(?:[.,]\d+)?\s*(?:x|kpl|pkt|prk|tlk|rs|ps|plo|l|dl|kg|g|ml|cl|rll)\b$/i, "")
      .replace(/\s+/g, " ").trim();
  }
  function parseList(t) {
    var out = [], seen = {}, parts = String(t || "").split(/[\n,;]+/);
    for (var i = 0; i < parts.length; i++) { var it = clean(parts[i]), k = it.toLowerCase(); if (it.length >= 2 && !seen[k]) { seen[k] = 1; out.push(it); } }
    return out;
  }
  function stem(w) {
    w = String(w || "").toLowerCase().trim(); if (w.length < 5) return w;
    var s = w.replace(/(?:hinen|sta|stä|lla|llä|lle|ssa|ssä|tta|ttä|ksi|jen|ien|eja|ejä|oja|öjä|ita|itä|ta|tä|a|ä|n|t)$/i, "");
    return s.length >= 4 ? s : w;
  }
  function hitPat(h, p) { return p.indexOf("\\b") !== -1 || p.indexOf("[") !== -1 ? new RegExp(p, "i").test(h) : h.indexOf(p) !== -1; }
  function cleanOcrQuery(raw) {
    return String(raw || "")
      .toLowerCase()
      .replace(/[‐‑–—−]/g, "-")
      .replace(/\b\d+[.,]?\d*\s*(x|kpl|g|gr|kg|ml|dl|cl|l)\b/gi, " ")
      .replace(/\b\d+\s*x\b/gi, " ")
      .replace(/[^a-zäöå0-9\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  function wordHit(hay, term) {
    if (!term) return false;
    var escT = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp("(^|[^a-zäöå0-9])" + escT, "i").test(hay);
  }
  function matchDeals(item, deals) {
    var q = cleanOcrQuery(item);
    if (!q) return [];
    var syn = null;
    for (var i = 0; i < SYN.length; i++) {
      var key = String(SYN[i][0] || "").toLowerCase();
      if (key.indexOf(q) !== -1 || q.indexOf(key) !== -1 || wordHit(q, key)) { syn = SYN[i]; break; }
    }
    var words = q.split(/[\s-]+/).filter(function (w) { return w.length >= 3 || (syn && syn[0].toLowerCase().indexOf(w) !== -1); });
    var hits = [];
    for (var d = 0; d < deals.length; d++) {
      var deal = deals[d];
      var titleLow = String(deal.title || "").toLowerCase();
      var hay = (titleLow + " " + String(deal.category || "")).toLowerCase();
      var ok = false, titleRank = 0;
      if (syn) {
        var blk = syn[2] && syn[2].some(function (x) { return hay.indexOf(String(x).toLowerCase()) !== -1; });
        if (!blk) {
          ok = syn[1].some(function (p) { return hitPat(hay, p); });
          if (ok && syn[1].some(function (p) { return hitPat(titleLow, p); })) titleRank = 2;
          else if (ok) titleRank = 1;
        }
      } else if (q.length >= 3 && wordHit(hay, q)) {
        ok = true;
        titleRank = wordHit(titleLow, q) ? 2 : 1;
      } else if (words.length) {
        ok = words.every(function (w) {
          var st = stem(w);
          return wordHit(hay, w) || (st.length >= 4 && wordHit(hay, st));
        });
        if (ok) {
          var inTitle = words.every(function (w) {
            var st = stem(w);
            return wordHit(titleLow, w) || (st.length >= 4 && wordHit(titleLow, st));
          });
          titleRank = inTitle ? 2 : 1;
        }
      }
      if (ok) hits.push({ deal: deal, titleRank: titleRank });
    }
    return hits
      .sort(function (a, b) {
        return b.titleRank - a.titleRank
          || (Number(b.deal.discount_pct) || 0) - (Number(a.deal.discount_pct) || 0)
          || (Number(a.deal.price) || 999) - (Number(b.deal.price) || 999);
      })
      .map(function (x) { return x.deal; });
  }
  function apiBase() { return typeof state !== "undefined" && state && state.apiBaseUrl ? String(state.apiBaseUrl).replace(/\/$/, "") : API_FALLBACK; }
  function dealsSync() { return typeof state !== "undefined" && state && Array.isArray(state.deals) && state.deals.length ? state.deals : (fbDeals || []); }
  async function ensureDeals() {
    var c = dealsSync(); if (c.length) return c;
    try { var d = await (await fetch(apiBase() + "/api/deals?mode=kaikki&radius=15" + (typeof state !== "undefined" && state && state.userCoords ? ("&lat=" + encodeURIComponent(state.userCoords.lat) + "&lon=" + encodeURIComponent(state.userCoords.lon)) : (typeof state !== "undefined" && state && state.city && !/^(automaattinen|suomi)$/i.test(state.city) ? ("&city=" + encodeURIComponent(state.city)) : "")))).json(); fbDeals = Array.isArray(d.deals) ? d.deals : []; return fbDeals; } catch (e) { return []; }
  }
  function fmtP(p) { return typeof formatPrice === "function" ? formatPrice(p) : (Number.isFinite(Number(p)) ? Number(p).toFixed(2).replace(".", ",") + " €" : ""); }
  function fmtV(d) {
    if (typeof formatValidityText === "function") return formatValidityText(d);
    if (!d || !d.valid_until) return "";
    var a = String(d.valid_until).slice(0, 10).split("-");
    return a.length === 3 ? "Voimassa " + Number(a[2]) + "." + Number(a[1]) + ". asti" : String(d.valid_until);
  }
  function fmtD(d) { var km = d && d.nearest_store && d.nearest_store.distance_km; return km == null ? "" : (typeof formatDistance === "function" ? formatDistance(km) : String(km).replace(".", ",") + " km"); }
  function inCart(id) { return typeof state !== "undefined" && state && Array.isArray(state.cart) && state.cart.some(function (i) { return i.id === id; }); }
  function toast(m) { if (typeof showToast === "function") showToast(m); }
  function readSaved() { try { return localStorage.getItem(STORAGE_KEY) || ""; } catch (e) { return ""; } }
  function writeSaved(v) { try { localStorage.setItem(STORAGE_KEY, v); } catch (e) {} }
  function summary(text, deals) {
    var items = parseList(text), groups = [], missed = [], cs = {}, cd = {};
    items.forEach(function (it) {
      var m = matchDeals(it, deals);
      if (m.length) {
        groups.push({ item: it, matches: m });
        m.forEach(function (x) {
          if (!cs[x.chain]) cs[x.chain] = {};
          cs[x.chain][it] = 1;
          var km = x.nearest_store && x.nearest_store.distance_km;
          if (km != null && (cd[x.chain] == null || km < cd[x.chain])) cd[x.chain] = km;
        });
      } else missed.push(it);
    });
    var chains = Object.keys(cs).map(function (c) { return { chain: c, count: Object.keys(cs[c]).length, dist: cd[c] }; })
      .sort(function (a, b) { return b.count - a.count || (a.dist != null ? a.dist : 999) - (b.dist != null ? b.dist : 999); });
    return { items: items, groups: groups, missed: missed, chains: chains };
  }
  function setScanStatus(msg, kind) {
    var el = document.getElementById("hdListScanStatus"); if (!el) return;
    el.style.display = msg ? "block" : "none"; el.textContent = msg || "";
    el.className = "hd-scan-status " + (kind === "ok" ? "hd-scan-ok" : kind === "err" ? "hd-scan-err" : "hd-scan-info");
  }
  function setBusy(b) {
    var b1 = document.getElementById("hdListCameraBtn"), b2 = document.getElementById("hdListQuickCam");
    if (b1) { b1.disabled = b; b1.textContent = b ? "Luetaan…" : "📷 Lue kuvasta"; }
    if (b2) { b2.disabled = b; b2.textContent = b ? "Luetaan…" : "📷 Kuva"; }
  }
  function toB64(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { var u = String(r.result || ""), i = u.indexOf(","); res({ base64: i !== -1 ? u.slice(i + 1) : u, mimeType: file.type === "image/jpg" ? "image/jpeg" : (file.type || "image/jpeg") }); };
      r.onerror = function () { rej(new Error("Kuvan luku epäonnistui.")); };
      r.readAsDataURL(file);
    });
  }
  function compress(file) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, sc = Math.min(1, 1400 / Math.max(w, h));
          var c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w * sc)); c.height = Math.max(1, Math.round(h * sc));
          var ctx = c.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height);
          var d = c.toDataURL("image/jpeg", 0.8), i = d.indexOf(","); URL.revokeObjectURL(u);
          res({ base64: d.slice(i + 1), mimeType: "image/jpeg" });
        } catch (e) { URL.revokeObjectURL(u); toB64(file).then(res, rej); }
      };
      img.onerror = function () {
        URL.revokeObjectURL(u);
        if (file.size <= 3300000 && /^image\/(jpeg|jpg|png|webp)$/i.test(file.type || "")) toB64(file).then(res, rej);
        else rej(new Error("Kuvamuotoa ei voitu lukea. Kokeile JPEG- tai PNG-kuvaa."));
      };
      img.src = u;
    });
  }
  function mergeItems(list) {
    var inp = document.getElementById("hdListInput"); if (!inp) return 0;
    var ex = parseList(inp.value || readSaved()), seen = {}, added = 0;
    ex.forEach(function (x) { seen[x.toLowerCase()] = 1; });
    list.forEach(function (x) { var c = clean(x), k = c.toLowerCase(); if (c.length >= 2 && !seen[k]) { seen[k] = 1; ex.push(c); added++; } });
    inp.value = ex.join("\n"); return added;
  }
  function updateBanner() {
    var sub = document.getElementById("hdListBannerSub"), badge = document.getElementById("hdListBannerBadge");
    if (!sub || !badge) return;
    var saved = readSaved(), items = parseList(saved), deals = dealsSync();
    if (!items.length) { sub.textContent = "Kirjoita tuotteet tai ota kuva listasta"; badge.textContent = "Lista"; badge.className = "hd-badge-blue"; return; }
    if (!deals.length) { sub.textContent = items.length + " tuotetta listassa – haetaan tarjouksia…"; badge.textContent = items.length + " kpl"; badge.className = "hd-badge-muted"; return; }
    var r = summary(saved, deals), best = r.chains[0];
    sub.textContent = r.groups.length && best ? "Paras kauppa: " + best.chain + " (" + best.count + "/" + items.length + " osumaa) · napauta" : items.length + " tuotetta listassa · ei osumia nyt";
    badge.textContent = r.groups.length + " / " + items.length; badge.className = r.groups.length ? "hd-badge-green" : "hd-badge-muted";
  }
  function collectMatchIds(r) {
    var ids = [], seen = {};
    (r.groups || []).forEach(function (g) {
      (g.matches || []).forEach(function (d) {
        if (d && d.id != null && !seen[d.id]) { seen[d.id] = 1; ids.push(d.id); }
      });
    });
    return ids;
  }
  function renderResults() {
    var out = document.getElementById("hdListResults"), inp = document.getElementById("hdListInput"); if (!out || !inp) return;
    lastRaw = inp.value; writeSaved(lastRaw); updateBanner();
    var r = summary(lastRaw, dealsSync());
    if (!r.items.length) { out.innerHTML = '<div class="hd-lm-card" style="padding:20px;text-align:center;font-size:14px;opacity:.75">Kirjoita ylle tuotteita tai paina <b>📷 Lue kuvasta</b>.</div>'; return; }
    var h = "";
    if (r.chains.length) {
      if (chainFilter !== "Kaikki" && !r.chains.some(function (c) { return c.chain === chainFilter; })) chainFilter = "Kaikki";
      h += '<div style="margin-bottom:14px"><div style="font-size:13px;font-weight:700;opacity:.7;margin-bottom:8px">Paras kauppa listallesi</div><div style="display:flex;gap:7px;overflow-x:auto;padding-bottom:4px" class="no-scrollbar">';
      h += '<button type="button" class="hd-lm-chip ' + (chainFilter === "Kaikki" ? "is-active" : "") + '" data-hd-chain="Kaikki">Kaikki (' + r.groups.length + "/" + r.items.length + ")</button>";
      r.chains.forEach(function (ch) { h += '<button type="button" class="hd-lm-chip ' + (chainFilter === ch.chain ? "is-active" : "") + '" data-hd-chain="' + esc(ch.chain) + '"><span class="hd-lm-dot" style="background:' + (COLORS[ch.chain] || "#8e8e93") + '"></span>' + esc(ch.chain) + " " + ch.count + "/" + r.items.length + "</button>"; });
      h += "</div></div>";
    }
    var shown = 0;
    r.groups.forEach(function (g) {
      var list = chainFilter === "Kaikki" ? g.matches : g.matches.filter(function (m) { return m.chain === chainFilter; });
      if (!list.length) return; shown++;
      h += '<div class="hd-lm-card" style="padding:13px 14px;margin-bottom:10px"><div style="display:flex;justify-content:space-between;margin-bottom:9px"><span style="font-size:15px;font-weight:700">' + esc(g.item) + '</span><span style="font-size:12.5px;font-weight:600;color:#1d7f37;background:rgba(52,199,89,.14);padding:2px 9px;border-radius:999px">' + list.length + " tarjousta</span></div>";
      list.slice(0, 4).forEach(function (d, j) {
        var added = inCart(d.id), dist = fmtD(d);
        h += '<div style="display:flex;justify-content:space-between;gap:10px;' + (j ? "border-top:1px solid rgba(128,128,128,.18);padding-top:10px;margin-top:10px" : "") + '"><div style="min-width:0;flex:1"><div style="display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;opacity:.78"><span class="hd-lm-dot" style="background:' + (COLORS[d.chain] || "#8e8e93") + '"></span><span>' + esc(d.chain) + (dist ? " · " + esc(dist) : "") + "</span>" + (d.discount_pct > 0 ? '<span style="color:#1d7f37">-' + d.discount_pct + " %</span>" : "") + '</div><div style="font-size:15px;font-weight:600;line-height:1.3">' + esc(d.title) + '</div><div style="font-size:12.5px;opacity:.72;margin-top:3px">' + esc(fmtV(d)) + '</div></div><div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px"><div style="font-size:17px;font-weight:700;font-variant-numeric:tabular-nums">' + esc(fmtP(d.price)) + "</div>" + (typeof toggleCartItem === "function" ? '<button type="button" data-hd-add="' + esc(d.id) + '" style="width:34px;height:34px;border-radius:10px;border:0;font-size:17px;font-weight:700;cursor:pointer;background:' + (added ? "#34c759;color:#fff" : "rgba(128,128,128,.16);color:inherit") + '">' + (added ? "✓" : "+") + "</button>" : "") + "</div></div>";
      });
      if (list.length > 4) h += '<div style="font-size:12.5px;opacity:.65;margin-top:8px">+ ' + (list.length - 4) + " muuta tarjousta</div>";
      h += "</div>";
    });
    if (!r.groups.length) h += '<div class="hd-lm-card" style="padding:18px;text-align:center;font-size:14.5px;opacity:.8;margin-bottom:12px">Ei osumia tämänhetkisissä tarjouksissa.</div>';
    else if (!shown) h += '<div class="hd-lm-card" style="padding:16px;text-align:center;font-size:14px;opacity:.8;margin-bottom:12px">Ei osumia valitussa kaupassa.</div>';
    if (r.missed.length) h += '<div style="margin-top:12px"><div style="font-size:13px;font-weight:700;opacity:.65;margin-bottom:7px">Ei tarjouksessa juuri nyt (' + r.missed.length + ')</div><div style="display:flex;flex-wrap:wrap;gap:6px">' + r.missed.map(function (x) { return '<span style="font-size:13px;padding:5px 11px;border-radius:999px;background:rgba(128,128,128,.13);opacity:.82">' + esc(x) + "</span>"; }).join("") + "</div></div>";
    var allMatchIds = collectMatchIds(r);
    var activeFilter = Array.isArray(window.__hdMatchedDealIds) && window.__hdMatchedDealIds.length > 0;
    if (allMatchIds.length > 0) {
      h += '<div class="hd-lm-card" style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;margin-bottom:10px;border-radius:14px;background:rgba(0,122,255,.09);border:1px solid rgba(0,122,255,.22)"><div style="font-size:13.5px;font-weight:600">Löytyi ' + allMatchIds.length + ' osumaa listaukseen</div><button type="button" data-hd-apply-matches="1" style="padding:7px 13px;border-radius:999px;border:0;font-size:13px;font-weight:700;cursor:pointer;background:' + (activeFilter ? "#34c759;color:#fff" : "#007aff;color:#fff") + '">' + (activeFilter ? "Suodatin päällä · Näytä kaikki" : "Näytä vain osumat (" + allMatchIds.length + ")") + "</button></div>";
    }
    out.innerHTML = h;
  }
  async function openModal() {
    var m = document.getElementById("hdListModal"), inp = document.getElementById("hdListInput"); if (!m || !inp) return;
    if (!inp.value) inp.value = readSaved();
    m.classList.add("is-open"); document.body.style.overflow = "hidden"; await ensureDeals(); renderResults();
  }
  function closeModal() {
    var m = document.getElementById("hdListModal"); if (!m) return;
    m.classList.remove("is-open"); document.body.style.overflow = ""; updateBanner();
  }
  async function submitQuick() {
    var q = document.getElementById("hdListQuickInput");
    if (q && q.value.trim()) { mergeItems(parseList(q.value)); writeSaved(document.getElementById("hdListInput").value); q.value = ""; }
    await openModal();
  }
  async function scanFile(file) {
    if (!file) return;
    await openModal(); setBusy(true); setScanStatus("Pienennetään kuvaa…", "info");
    try {
      var img = await compress(file);
      if (img.base64.length > 4500000) throw new Error("Kuva jäi liian suureksi. Rajaa kuvaa ja yritä uudelleen.");
      setScanStatus("Tunnistetaan tuotteita tekoälyllä…", "info");
      var res = await fetch(apiBase() + "/api/scan-list", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imageBase64: img.base64, mimeType: img.mimeType }) });
      var data = await res.json().catch(function () { return {}; });
      if (!res.ok || !data.ok) throw new Error(data.error || "Kuvanluku epäonnistui (HTTP " + res.status + ").");
      var found = Array.isArray(data.items) ? data.items : [];
      if (!found.length) { setScanStatus("Kuvasta ei tunnistettu tuotteita. Kokeile parempaa valoa.", "err"); return; }
      var added = mergeItems(found); await ensureDeals(); renderResults();
      if (added) { setScanStatus("Lisättiin " + added + " tuotetta kuvasta.", "ok"); toast("Lisättiin " + added + " tuotetta kuvasta!"); }
      else setScanStatus("Kuvan tuotteet olivat jo listassasi.", "info");
    } catch (e) { setScanStatus(String(e && e.message ? e.message : e), "err"); }
    finally { setBusy(false); }
  }
  function pickCam() { var fi = document.getElementById("hdListCameraInput"); if (fi) { fi.value = ""; fi.click(); } }
  function build() {
    var main = document.querySelector("main"); if (!main || document.getElementById("hdListBanner")) return;
    var b = document.createElement("div"); b.id = "hdListBanner";
    b.innerHTML = '<button id="hdListBannerHeader" type="button"><div style="display:flex;align-items:center;gap:10px;min-width:0"><div style="width:36px;height:36px;border-radius:11px;background:rgba(0,122,255,.12);color:#007aff;display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0">📝</div><div style="min-width:0"><div style="font-size:16px;font-weight:700;line-height:1.2">Kauppalistan tarjoushaku</div><div id="hdListBannerSub" style="font-size:13px;opacity:.72;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Kirjoita tuotteet tai ota kuva listasta</div></div></div><span id="hdListBannerBadge" class="hd-badge-blue" style="font-size:12.5px;font-weight:700;padding:4px 10px;border-radius:999px;flex-shrink:0">Lista</span></button><div id="hdListQuickRow"><input id="hdListQuickInput" type="text" enterkeyhint="search" placeholder="Esim. maito, kahvi, lohi…" /><button id="hdListQuickCheck" type="button" class="hd-lm-btn hd-lm-btn-primary">Tarkista</button><button id="hdListQuickCam" type="button" class="hd-lm-btn hd-lm-btn-cam">📷 Kuva</button></div>';
    var sk = document.getElementById("loadingSkeleton");
    if (sk && sk.parentNode === main) sk.insertAdjacentElement("afterend", b); else main.prepend(b);
    var m = document.createElement("div"); m.id = "hdListModal"; m.setAttribute("role", "dialog"); m.setAttribute("aria-modal", "true");
    m.innerHTML = '<div id="hdListBackdrop"></div><div id="hdListSheet"><div style="padding:16px 18px 12px;border-bottom:1px solid rgba(128,128,128,.18);display:flex;align-items:center;justify-content:space-between;gap:10px"><div><div style="font-size:19px;font-weight:700">Kauppalistan tarjoustarkistus</div><div style="font-size:13px;opacity:.7">Yhdistää listasi kaikkiin 5 ketjuun</div></div><button id="hdListCloseBtn" type="button" aria-label="Sulje" style="width:34px;height:34px;border-radius:999px;border:0;background:rgba(128,128,128,.18);color:inherit;font-size:16px;font-weight:700;cursor:pointer">✕</button></div><div style="padding:14px 16px 24px;overflow-y:auto;flex:1"><textarea id="hdListInput" rows="4" class="hd-lm-input" placeholder="Kirjoita tai liitä listasi, esim.:&#10;maito&#10;kahvi&#10;lohta&#10;wc-paperi"></textarea><div style="display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 14px"><button id="hdListCheckBtn" type="button" class="hd-lm-btn hd-lm-btn-primary" style="flex:1;min-width:130px">Tarkista tarjoukset</button><button id="hdListCameraBtn" type="button" class="hd-lm-btn hd-lm-btn-cam">📷 Lue kuvasta</button><button id="hdListShareBtn" type="button" class="hd-lm-btn hd-lm-btn-soft">Jaa linkki</button><button id="hdListClearBtn" type="button" class="hd-lm-btn hd-lm-btn-soft">Tyhjennä</button></div><input id="hdListCameraInput" type="file" accept="image/*" style="display:none" /><div id="hdListScanStatus" class="hd-scan-status"></div><div id="hdListResults"></div></div></div>';
    document.body.appendChild(m);
    document.getElementById("hdListBannerHeader").addEventListener("click", openModal);
    document.getElementById("hdListQuickCheck").addEventListener("click", submitQuick);
    document.getElementById("hdListQuickInput").addEventListener("keydown", function (e) { if (e.key === "Enter") { e.preventDefault(); submitQuick(); } });
    document.getElementById("hdListQuickCam").addEventListener("click", pickCam);
    document.getElementById("hdListCameraBtn").addEventListener("click", pickCam);
    document.getElementById("hdListCameraInput").addEventListener("change", function (e) { var f = e.target && e.target.files && e.target.files[0]; if (f) scanFile(f); });
    document.getElementById("hdListBackdrop").addEventListener("click", closeModal);
    document.getElementById("hdListCloseBtn").addEventListener("click", closeModal);
    document.getElementById("hdListCheckBtn").addEventListener("click", async function () { await ensureDeals(); renderResults(); });
    document.getElementById("hdListInput").addEventListener("input", renderResults);
    document.getElementById("hdListClearBtn").addEventListener("click", function () { document.getElementById("hdListInput").value = ""; chainFilter = "Kaikki"; setScanStatus("", "info"); renderResults(); });
    document.getElementById("hdListShareBtn").addEventListener("click", function () {
      var items = parseList(document.getElementById("hdListInput").value); if (!items.length) { toast("Lisää ensin tuotteita listaan."); return; }
      var url = location.origin + location.pathname + "?lista=" + encodeURIComponent(items.join(","));
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(function () { toast("Jaettava linkki kopioitu!"); }).catch(function () { prompt("Kopioi linkki:", url); });
      else prompt("Kopioi linkki:", url);
    });
    document.getElementById("hdListResults").addEventListener("click", function (e) {
      var c = e.target.closest("[data-hd-chain]"); if (c) { chainFilter = c.getAttribute("data-hd-chain") || "Kaikki"; renderResults(); return; }
var mBtn = e.target.closest("[data-hd-apply-matches]");
      if (mBtn) {
        var cur = summary(document.getElementById("hdListInput")?.value || lastRaw, dealsSync());
        var ids = collectMatchIds(cur);
        var already = Array.isArray(window.__hdMatchedDealIds) && window.__hdMatchedDealIds.length > 0;
        window.__hdMatchedDealIds = already ? null : ids;
        closeModal();
        if (typeof renderAll === "function") renderAll();
        return;
      }
      var a = e.target.closest("[data-hd-add]"); if (a && typeof toggleCartItem === "function") { toggleCartItem(a.getAttribute("data-hd-add")); renderResults(); }
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && m.classList.contains("is-open")) closeModal(); });
    try { var s = new URLSearchParams(location.search).get("lista"); if (s) { var ps = parseList(s).join("\n"); if (ps) { writeSaved(ps); document.getElementById("hdListInput").value = ps; openModal(); } } } catch (e) {}
    updateBanner();
    var ticks = 0, tm = setInterval(function () { ticks++; updateBanner(); if (m.classList.contains("is-open") && lastRaw) renderResults(); if (ticks >= 16) clearInterval(tm); }, 500);
    var cs = document.getElementById("citySelect"); if (cs) cs.addEventListener("change", function () { setTimeout(updateBanner, 1200); setTimeout(updateBanner, 2600); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", build); else build();
})();
