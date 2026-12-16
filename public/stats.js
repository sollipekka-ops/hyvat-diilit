(function () {
  var API = "https://hyvat-diilit-api.s-ollipekka.workers.dev/api/stats";
  var KEY_STORE = "hd_stats_secret";
  var range = "7d";
  var timer = null;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }
  function fmtTimeFi(iso) {
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso || "");
    return d.toLocaleString("fi-FI", { timeZone: "Europe/Helsinki", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }
  function fmtDur(sec) {
    sec = Math.round(Number(sec) || 0);
    if (sec < 60) return sec + " s";
    return Math.floor(sec / 60) + " min " + (sec % 60) + " s";
  }
  function renderMeters(elId, rows, labelKey) {
    var el = document.getElementById(elId);
    if (!rows || !rows.length) { el.innerHTML = '<div class="sub">Ei dataa valitulla aikavälillä.</div>'; return; }
    var max = Math.max.apply(null, rows.map(function (r) { return r.unique_visitors || r.count || 0; })) || 1;
    el.innerHTML = rows.map(function (r) {
      var val = r.unique_visitors != null ? r.unique_visitors : (r.count || 0);
      var pct = Math.max(3, Math.round((val / max) * 100));
      var extra = r.opens != null ? (' <span class="sub">(' + r.opens + ' avausta)</span>') : "";
      return '<div class="row"><span style="min-width:96px;font-weight:600;">' + esc(r[labelKey]) + '</span><div class="meter"><i style="width:' + pct + '%"></i></div><span style="font-variant-numeric:tabular-nums;font-weight:700;">' + val + extra + '</span></div>';
    }).join("");
  }

  function renderAll(d) {
    var t = d.totals || {}, p = d.push || {};
    document.getElementById("metaLine").textContent = "Aikaväli " + d.from_day + " – " + d.to_day + " • Päivitetty " + fmtTimeFi(d.generated_at);

    var kpis = [
      ["Uniikit kävijät", t.unique_visitors || 0, (t.new_visitors || 0) + " uutta • " + (t.returning_visitors || 0) + " palaavaa"],
      ["Avaukset yhteensä", t.total_opens || 0, (t.avg_opens_per_visitor || 0) + " / kävijä"],
      ["Keskim. kesto", fmtDur(t.avg_duration_sec), "Istunnon keskiarvo"],
      ["Tapahtumat", t.total_events || 0, "Kaikki toiminnot"],
      ["Push-tilaajat", p.active_subscribers || 0, "+" + (p.subscribes || 0) + " tilausta • -" + (p.unsubscribes || 0) + " poistoa"]
    ];
    document.getElementById("kpiGrid").innerHTML = kpis.map(function (k) {
      return '<div class="card"><div class="kpi-label">' + esc(k[0]) + '</div><div class="kpi-val">' + esc(k[1]) + '</div><div class="kpi-note">' + esc(k[2]) + '</div></div>';
    }).join("");

    var daily = d.daily || [];
    var maxBar = Math.max(1, Math.max.apply(null, daily.map(function (x) { return Math.max(x.unique_visitors || 0, x.opens || 0); })));
    document.getElementById("dailyChart").innerHTML = daily.map(function (x) {
      var h1 = Math.round(((x.unique_visitors || 0) / maxBar) * 108);
      var h2 = Math.round(((x.opens || 0) / maxBar) * 108);
      return '<div class="bar-col" title="' + esc(x.day + ": " + x.unique_visitors + " kävijää, " + x.opens + " avausta") + '"><div class="bar-pair"><div class="bar" style="height:' + Math.max(x.unique_visitors ? 4 : 2, h1) + 'px"></div><div class="bar b2" style="height:' + Math.max(x.opens ? 4 : 2, h2) + 'px"></div></div><div class="bar-lbl">' + esc(x.label) + '</div></div>';
    }).join("");

    renderMeters("cityList", d.cities, "name");
    renderMeters("envList", d.environments, "name");
    renderMeters("modeList", d.modes, "name");
    renderMeters("devList", d.devices, "name");
    renderMeters("evList", d.events_breakdown, "label");

    var dt = "<thead><tr><th>Päivä</th><th>Uniikit</th><th>Uudet</th><th>Avaukset</th><th>PWA</th><th>Selain</th><th>+Push</th><th>-Push</th><th>Tapahtumat</th></tr></thead><tbody>";
    dt += daily.slice().reverse().map(function (x) {
      return "<tr><td>" + esc(x.label) + "</td><td><b>" + x.unique_visitors + "</b></td><td>" + x.new_visitors + "</td><td>" + x.opens + "</td><td>" + x.pwa_opens + "</td><td>" + x.browser_opens + "</td><td>" + x.subscribes + "</td><td>" + x.unsubscribes + "</td><td>" + x.events + "</td></tr>";
    }).join("") + "</tbody>";
    document.getElementById("dailyTable").innerHTML = dt;

    var rec = d.recent_events || [];
    var rt = "<thead><tr><th>Aika (FI)</th><th>Tapahtuma</th><th>Kaupunki</th><th>Ympäristö</th><th>Laite</th><th>Näkymä</th><th>Tunnus</th><th>Lisätieto</th></tr></thead><tbody>";
    rt += rec.length ? rec.map(function (r) {
      var extra = r.duration_sec > 0 ? fmtDur(r.duration_sec) : (r.meta || "");
      return "<tr><td>" + esc(fmtTimeFi(r.ts)) + '</td><td><span class="pill">' + esc(r.label) + "</span></td><td>" + esc(r.city || "–") + "</td><td>" + esc(r.env === "pwa" ? "PWA" : "Selain") + "</td><td>" + esc(r.device || "–") + "</td><td>" + esc(r.mode === "taysi" ? "Täysi" : (r.mode === "simppeli" ? "Simppeli" : "–")) + "</td><td>" + esc(r.short_id || "") + "</td><td>" + esc(extra) + "</td></tr>";
    }).join("") : '<tr><td colspan="8" class="sub">Ei tapahtumia vielä.</td></tr>';
    document.getElementById("recentTable").innerHTML = rt + "</tbody>";
  }

  function showLogin(msg) {
    document.getElementById("dashBox").classList.add("hidden");
    document.getElementById("loginBox").classList.remove("hidden");
    var err = document.getElementById("loginErr");
    if (msg) { err.textContent = msg; err.classList.remove("hidden"); } else err.classList.add("hidden");
  }

  async function loadStats() {
    var secret = "";
    try { secret = sessionStorage.getItem(KEY_STORE) || ""; } catch (e) {}
    if (!secret) { showLogin(""); return; }
    var dErr = document.getElementById("dashErr");
    dErr.classList.add("hidden");
    try {
      var res = await fetch(API + "?range=" + encodeURIComponent(range), {
        headers: { Authorization: "Bearer " + secret },
        cache: "no-store"
      });
      var data = await res.json().catch(function () { return {}; });
      if (res.status === 401) {
        try { sessionStorage.removeItem(KEY_STORE); } catch (e) {}
        showLogin("Väärä salasana. Yritä uudelleen.");
        return;
      }
      if (!res.ok || !data.ok) {
        document.getElementById("loginBox").classList.add("hidden");
        document.getElementById("dashBox").classList.remove("hidden");
        dErr.textContent = data.error || ("Virhe HTTP " + res.status);
        dErr.classList.remove("hidden");
        return;
      }
      document.getElementById("loginBox").classList.add("hidden");
      document.getElementById("dashBox").classList.remove("hidden");
      renderAll(data);
    } catch (e) {
      dErr.textContent = "Yhteysvirhe Worker-rajapintaan.";
      dErr.classList.remove("hidden");
    }
  }

  function resetAuto() {
    if (timer) clearInterval(timer);
    if (document.getElementById("autoRefresh").checked) {
      timer = setInterval(function () {
        if (!document.getElementById("dashBox").classList.contains("hidden")) loadStats();
      }, 30000);
    }
  }

  document.getElementById("loginForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var v = document.getElementById("secretInput").value.trim();
    if (!v) return;
    try { sessionStorage.setItem(KEY_STORE, v); } catch (err) {}
    loadStats();
  });
  document.getElementById("logoutBtn").addEventListener("click", function () {
    try { sessionStorage.removeItem(KEY_STORE); } catch (e) {}
    document.getElementById("secretInput").value = "";
    showLogin("");
  });
  document.getElementById("refreshBtn").addEventListener("click", loadStats);
  document.getElementById("autoRefresh").addEventListener("change", resetAuto);
  document.getElementById("rangeSeg").addEventListener("click", function (e) {
    var b = e.target.closest("[data-range]");
    if (!b) return;
    range = b.getAttribute("data-range");
    document.querySelectorAll("#rangeSeg button").forEach(function (x) { x.classList.toggle("active", x === b); });
    loadStats();
  });
  resetAuto();
  loadStats();
})();
