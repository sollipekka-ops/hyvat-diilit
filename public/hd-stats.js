(function () {
  var API = "https://hyvat-diilit-api.s-ollipekka.workers.dev";
  var CID_KEY = "hd_anon_cid_v1";
  var cid = "";
  try {
    cid = localStorage.getItem(CID_KEY) || "";
    if (!cid || cid.length < 8) {
      cid = (self.crypto && crypto.randomUUID) ? crypto.randomUUID() : ("v-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12));
      localStorage.setItem(CID_KEY, cid);
    }
  } catch (e) {}

  function apiBase() {
    try {
      if (typeof state !== "undefined" && state && state.apiBaseUrl) return String(state.apiBaseUrl).replace(/\/$/, "");
    } catch (e) {}
    return API;
  }
  function getEnv() {
    var s = (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || window.navigator.standalone === true;
    return s ? "pwa" : "selain";
  }
  function getCity() {
    var el = document.getElementById("citySelect");
    var v = el ? String(el.value || "").trim() : "";
    if (v && !/^automaattinen$/i.test(v)) return v;
    try {
      var saved = JSON.parse(localStorage.getItem("hd_last_gps_city") || "null");
      if (saved && saved.city && (Date.now() - (saved.ts || 0)) < 21600000) return String(saved.city).trim();
    } catch (e) {}
    return "";
  }
  function getGpsCoords() {
    var el = document.getElementById("citySelect");
    var v = el ? String(el.value || "").trim() : "";
    if (v && !/^automaattinen$/i.test(v)) return null;
    try {
      if (typeof state !== "undefined" && state && state.userCoords && typeof state.userCoords.lat === "number" && typeof state.userCoords.lon === "number") {
        return { lat: state.userCoords.lat, lon: state.userCoords.lon };
      }
      var cached = JSON.parse(localStorage.getItem("hd_last_gps") || "null");
      if (cached && typeof cached.lat === "number" && typeof cached.lon === "number" && (Date.now() - (cached.ts || 0)) < 21600000) {
        return { lat: cached.lat, lon: cached.lon };
      }
    } catch (e) {}
    return null;
  }
  function getMode() {
    var t = document.getElementById("viewTaysi");
    if (t) return t.classList.contains("hidden") ? "simppeli" : "taysi";
    return "simppeli";
  }
  function send(type, extra, beacon) {
    var coords = getGpsCoords();
    var base = { cid: cid, type: type, city: getCity(), mode: getMode(), env: getEnv() };
    if (coords) {
      base.lat = Number(coords.lat.toFixed(5));
      base.lon = Number(coords.lon.toFixed(5));
    }
    var payload = Object.assign(base, extra || {});
    var url = apiBase() + "/api/pulse";
    var body = JSON.stringify(payload);
    if (beacon && navigator.sendBeacon) {
      try {
        navigator.sendBeacon(url, new Blob([body], { type: "text/plain;charset=UTF-8" }));
        return;
      } catch (e) {}
    }
    try {
      fetch(url, { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: body, keepalive: !!beacon }).catch(function () {});
    } catch (e) {}
  }

  var startedAt = Date.now();
  function flushDuration() {
    var sec = Math.round((Date.now() - startedAt) / 1000);
    if (sec >= 3 && sec <= 3600) {
      startedAt = Date.now();
      send("session_end", { duration_sec: sec }, true);
    }
  }

  function init() {
    send("open");
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "hidden") flushDuration();
      else startedAt = Date.now();
    });
    window.addEventListener("pagehide", flushDuration);

    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      if (t.closest("#tabSimppeli")) setTimeout(function () { send("mode_switch", { mode: "simppeli", meta: "Simppeli" }); }, 60);
      else if (t.closest("#tabTaysi") || t.closest("#switchToFullBtn")) setTimeout(function () { send("mode_switch", { mode: "taysi", meta: "Täysi" }); }, 60);
      else if (t.closest("#hdListQuickCheck") || t.closest("#hdListCheckBtn")) send("list_check");
      else if (t.closest("[data-hd-add]") || t.closest("article.apple-card button[onclick*='toggleCartItem']")) send("cart_add");
      else if (t.closest(".report-reason-btn")) {
        var r = t.closest(".report-reason-btn").getAttribute("data-reason") || "";
        send("report", { meta: r.slice(0, 50) });
      }
    });
    document.addEventListener("change", function (ev) {
      var id = ev.target && ev.target.id;
      if (id === "citySelect") setTimeout(function () { send("city_change", { meta: getCity() || "Automaattinen" }); }, 60);
      else if (id === "hdListCameraInput" && ev.target.files && ev.target.files.length) send("scan_list");
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && ev.target && ev.target.id === "hdListQuickInput") send("list_check");
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
