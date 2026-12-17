// ==UserScript==
// @name         AniWorld Companion
// @namespace    aniworld-companion
// @version      1.4.0
// @description  Watchlist, Verlauf, Themen-Suche und persönliche Vorschläge direkt auf AniWorld – optimiert fürs Handy.
// @match        https://aniworld.to/*
// @match        https://*.aniworld.to/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @connect      graphql.anilist.co
// @inject-into  auto
// @run-at       document-start
// @noframes
// @homepageURL https://github.com/HexerW0lf/aniworld-companion
// @updateURL   https://raw.githubusercontent.com/HexerW0lf/aniworld-companion/main/aniworld-companion.user.js
// @downloadURL https://raw.githubusercontent.com/HexerW0lf/aniworld-companion/main/aniworld-companion.user.js
// ==/UserScript==

/*
 * So funktioniert's:
 *  - Läuft im Browser auf aniworld.to, mit DEINEM Login. Es wird kein Passwort gespeichert
 *    oder irgendwohin geschickt; das Script liest nur die Seiten, die du selbst sehen kannst.
 *  - Watchlist, Abos und Verlauf kommen von deinen AniWorld-Account-Seiten.
 *  - Themen-Suche und Vorschläge nutzen die öffentliche AniList-API (graphql.anilist.co)
 *    für Genres, Tags und Empfehlungen. An AniList gehen nur Anime-Titel, nie Account-Daten.
 */

(function () {
  "use strict";
  // Schon geladen (z.B. Lesezeichen zweimal angetippt)? Dann nur öffnen.
  if (document.getElementById("awc-host")) { document.dispatchEvent(new CustomEvent("awc-open")); return; }

  // ------------------------------------------------------------------
  // Grundlagen: Speicher, HTTP, Helfer
  // ------------------------------------------------------------------
  const ORIGIN = location.origin;
  const STORE_KEY = "awc_data_v1";
  const ANILIST = "https://graphql.anilist.co";
  const DAY = 24 * 3600 * 1000;

  const hasGM = typeof GM_getValue === "function" && typeof GM_setValue === "function";
  function loadStore() {
    try {
      const raw = hasGM ? GM_getValue(STORE_KEY, null) : localStorage.getItem(STORE_KEY);
      if (raw) return typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch (e) { console.warn("[AWC] Speicher defekt, starte neu", e); }
    return {};
  }
  const db = Object.assign(
    { series: {}, lastSync: 0, historyAvailable: null, catalogue: null, al: {}, tags: null, settings: {} },
    loadStore()
  );
  db.settings = Object.assign({ onlyAvailable: true, hideWatchlist: true, maxSeeds: 60, shieldAds: true, shieldRedirects: true }, db.settings);
  if (db.settings.maxSeeds < 80) db.settings.maxSeeds = 80;
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const json = JSON.stringify(db);
      if (hasGM) GM_setValue(STORE_KEY, json); else localStorage.setItem(STORE_KEY, json);
    }, 150);
  }


  // ------------------------------------------------------------------
  // Schutz: Pop-ups, Weiterleitungen auf fremde Seiten und Werbung blocken
  // ------------------------------------------------------------------
  // Grenzen: Der Video-Player (VOE, Vidoza …) läuft in einem fremden iframe. Dort darf kein
  // Script von außen eingreifen – Werbung INNERHALB des Players blockt nur ein echter
  // Werbeblocker (Samsung Internet: Add-ons -> AdGuard / Adblock Plus). Pop-ups, die aus
  // dem Player kommen, fängt der Pop-up-Blocker des Browsers ab.
  const shield = { popups: 0, redirects: 0, ads: 0, toast: null, allowOnce: null };
  function installShield() {
    const W = (typeof unsafeWindow !== "undefined" && unsafeWindow) || window;
    const on = (k) => db.settings[k] !== false;
    const SAFE_HOSTS = [/(^|\.)aniworld\.to$/];
    const foreignUrl = (raw) => {
      if (!raw) return null;
      let u;
      try { u = new URL(String(raw), location.href); } catch (e) { return null; }
      if (/^(intent|market|itms-apps?|tg|whatsapp):$/.test(u.protocol)) return u; // App-Sprünge (Play Store usw.)
      if (!/^https?:$/.test(u.protocol)) return null;
      if (u.hostname === location.hostname || SAFE_HOSTS.some((re) => re.test(u.hostname))) return null;
      return u;
    };
    const note = (kind, u, raw) => {
      shield[kind]++;
      console.info(`[AWC] blockiert (${kind}):`, String(raw || u));
      if (shield.toast) shield.toast(kind, u, raw);
    };
    const fromOwnPanel = (e) => {
      const h = document.getElementById("awc-host");
      return !!(h && e.composedPath && e.composedPath().includes(h));
    };

    // 1) window.open auf fremde Seiten -> blockiert
    try {
      const origOpen = W.open;
      const guarded = function (url) {
        if (on("shieldRedirects")) {
          const f = foreignUrl(url);
          if (f) { note("popups", f, url); return null; }
        }
        return origOpen.apply(this, arguments);
      };
      W.open = typeof exportFunction === "function" && W !== window ? exportFunction(guarded, W) : guarded;
    } catch (e) { console.warn("[AWC] window.open-Schutz nicht möglich", e); }

    // 2) Klicks auf Links zu fremden Seiten (auch unsichtbare Klick-Fallen) -> abfangen
    const onClick = (e) => {
      if (!on("shieldRedirects") || fromOwnPanel(e)) return;
      const a = e.target && e.target.closest && e.target.closest("a[href], area[href]");
      if (!a) return;
      const f = foreignUrl(a.getAttribute("href"));
      if (!f) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      note("redirects", f, a.href);
    };
    window.addEventListener("click", onClick, true);
    window.addEventListener("auxclick", onClick, true);

    // 3) Automatische Weiterleitungen (location.href = "…") -> Navigation API (Samsung Internet/Chrome)
    try {
      const nav = W.navigation;
      if (nav && nav.addEventListener) {
        nav.addEventListener("navigate", (e) => {
          if (!on("shieldRedirects")) return;
          const url = e.destination && e.destination.url;
          if (shield.allowOnce && url === shield.allowOnce) { shield.allowOnce = null; return; }
          const f = foreignUrl(url);
          if (f && e.cancelable) { e.preventDefault(); note("redirects", f, url); }
        });
      }
    } catch (e) { console.warn("[AWC] Navigation-Schutz nicht möglich", e); }

    // 4) Werbung ausblenden
    const AD_CSS = `
      ins.adsbygoogle, .adsbygoogle, [id^="google_ads"], [id^="div-gpt-ad"], [data-ad-slot], [data-ad-client],
      iframe[src*="doubleclick."], iframe[src*="googlesyndication."], iframe[src*="adservice."], iframe[src*="/ads/"],
      [class*="ad-banner" i], [id*="ad-banner" i], [class*="adbox" i], [class*="advert" i], [id*="advert" i],
      [class*="sponsor" i]:not(body):not(html), a[href*="//ad."], a[href*="/aff_c?"], a[href*="clickadu"], a[href*="popads"],
      a[href*="exoclick"], a[href*="adsterra"], a[href*="propellerads"], a[href*="onclkds"] { display: none !important; }`;
    const PLAYER_SEL = '#player, .player, [class*="player" i], [id*="player" i], .inSiteWebStream, .hosterSiteVideo, #episode-links, video';
    const isPlayerFrame = (f) => !!(f.closest(PLAYER_SEL) || f.hasAttribute("allowfullscreen") || /fullscreen/i.test(f.getAttribute("allow") || ""));
    const vpArea = () => Math.max(1, window.innerWidth * window.innerHeight);
    function sweep(rootEl) {
      if (!on("shieldAds") || !rootEl || !rootEl.querySelectorAll) return;
      // Fremde iframes außerhalb des Players (typische Banner)
      for (const f of rootEl.querySelectorAll("iframe")) {
        const src = f.getAttribute("src") || "";
        if (!src || src.startsWith("about:") || !foreignUrl(src) || isPlayerFrame(f)) continue;
        f.remove(); shield.ads++;
      }
      // Unsichtbare Ganzseiten-Overlays, die Klicks abfangen
      const cand = rootEl === document ? document.body ? document.body.children : [] : [rootEl, ...rootEl.querySelectorAll("div, a, span")];
      for (const el of cand) {
        if (!(el instanceof HTMLElement) || el.id === "awc-host" || el.closest("#awc-host")) continue;
        const cs = getComputedStyle(el);
        if (cs.position !== "fixed" && cs.position !== "absolute") continue;
        if ((parseInt(cs.zIndex, 10) || 0) < 100) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height < 0.6 * vpArea()) continue;
        if (el.querySelector("input, textarea, select, video, form, button")) continue; // echte Dialoge / Player
        const invisible = parseFloat(cs.opacity) < 0.1 || (el.innerText || "").trim() === "" && /rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor) && !el.querySelector("img, svg, canvas");
        const foreignLink = el.matches("a[href]") ? foreignUrl(el.getAttribute("href")) : el.querySelector("a[href]") && [...el.querySelectorAll("a[href]")].some((a) => foreignUrl(a.getAttribute("href")));
        if (invisible || foreignLink && (el.innerText || "").trim().length < 40) { el.remove(); shield.ads++; }
      }
    }
    const addCss = () => {
      if (!on("shieldAds") || document.getElementById("awc-adcss")) return;
      const st = document.createElement("style");
      st.id = "awc-adcss";
      st.textContent = AD_CSS;
      (document.head || document.documentElement).appendChild(st);
    };
    let pending = false;
    const mo = new MutationObserver(() => {
      if (pending) return;
      pending = true;
      setTimeout(() => { pending = false; try { addCss(); sweep(document); } catch (e) { /* egal */ } }, 250);
    });
    const startObserving = () => { addCss(); mo.observe(document.documentElement, { childList: true, subtree: true }); };
    if (document.documentElement) startObserving();
    else {
      // Ganz früh (document-start) gibt es noch kein <html> – kurz darauf warten.
      const wait = new MutationObserver(() => { if (document.documentElement) { wait.disconnect(); startObserving(); } });
      wait.observe(document, { childList: true });
    }
    const first = () => { try { sweep(document); } catch (e) { /* egal */ } };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", first, { once: true }); else first();
    shield.reapply = () => {
      const st = document.getElementById("awc-adcss");
      if (!on("shieldAds") && st) st.remove();
      addCss();
      first();
    };
  }
  try { installShield(); } catch (e) { console.warn("[AWC] Schutz", e); }

  // Der Rest (Oberfläche, Sync …) startet, sobald die Seite geladen ist.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", main, { once: true }); else main();
  function main() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Same-origin Abruf mit den Cookies der Seite (also mit deinem Login).
  function pageFetch(url, init) {
    init = Object.assign({ credentials: "include" }, init || {});
    /* global content, unsafeWindow */
    if (typeof content !== "undefined" && content && typeof content.fetch === "function") return content.fetch(url, init);
    if (typeof unsafeWindow !== "undefined" && unsafeWindow.fetch && unsafeWindow !== window) {
      return unsafeWindow.fetch(url, init);
    }
    return fetch(url, init);
  }

  class NotLoggedIn extends Error {}

  async function getDoc(path, auth = true) {
    const url = new URL(path, ORIGIN).href;
    let res;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await pageFetch(url);
      if (res.status === 429 || res.status >= 500) { await sleep(1500 * (attempt + 1)); continue; }
      break;
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    const html = await res.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const finalPath = new URL(res.url || url).pathname;
    if (auth && (finalPath.startsWith("/login") || isLoginPage(doc))) throw new NotLoggedIn("Nicht eingeloggt");
    return doc;
  }

  function isLoginPage(doc) {
    const loggedIn = doc.querySelector('form[action$="/logout"], a[href*="/logout"], a[href^="/user/"]');
    const pw = doc.querySelector('input[type="password"]');
    return !loggedIn && !!pw;
  }

  function anilistRequest(query, variables) {
    const body = JSON.stringify({ query, variables: variables || {} });
    if (typeof GM_xmlhttpRequest === "function") {
      return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
          method: "POST",
          url: ANILIST,
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          data: body,
          anonymous: true,
          timeout: 30000,
          onload: (r) => {
            let json = null;
            try { json = JSON.parse(r.responseText); } catch (e) { /* unten behandelt */ }
            resolve({ status: r.status, json, retryAfter: Number((r.responseHeaders || "").match(/retry-after:\s*(\d+)/i)?.[1] || 0) });
          },
          onerror: () => reject(new Error("AniList nicht erreichbar")),
          ontimeout: () => reject(new Error("AniList Timeout")),
        });
      });
    }
    return fetch(ANILIST, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body,
    }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null), retryAfter: Number(r.headers.get("retry-after") || 0) }));
  }

  // AniList erlaubt ~30-90 Anfragen/Minute. Wir bleiben brav darunter.
  let lastAniList = 0;
  async function anilist(query, variables) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const wait = lastAniList + 2100 - Date.now();
      if (wait > 0) await sleep(wait);
      lastAniList = Date.now();
      const r = await anilistRequest(query, variables);
      if (r.status === 429) { await sleep(((r.retryAfter || 30) + 1) * 1000); continue; }
      if (!r.json) throw new Error(`AniList: HTTP ${r.status}`);
      // Teilfehler (z.B. ein Titel nicht gefunden) sind ok: data enthält dann null.
      if (!r.json.data && r.json.errors) throw new Error("AniList: " + r.json.errors.map((e) => e.message).join("; "));
      return r.json.data || {};
    }
    throw new Error("AniList: zu viele Anfragen, bitte später nochmal");
  }

  function norm(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/ß/g, "ss")
      .replace(/&#0*39;|&amp;|&quot;/g, " ")
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, " ")
      .trim();
  }
  // Grundtitel ohne Staffel-/Teil-Zusatz (AniList hat je Staffel einen Eintrag, AniWorld einen pro Serie).
  function baseTitle(s) {
    let t = norm(s);
    t = t
      .replace(/\b(season|staffel|part|cour|teil)\s*\d+\b.*$/, "")
      .replace(/\b\d+(st|nd|rd|th)\s+season\b.*$/, "")
      .replace(/\b(the\s+)?(final|second|third|fourth|fifth)\s+season\b.*$/, "")
      .replace(/\b(the\s+)?movie\b.*$/, "")
      .replace(/\s+(ii|iii|iv|2|3|4|5)$/, "")
      .trim();
    return t;
  }
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const stripHtml = (s) => String(s || "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#039;/g, "'").trim();

  const SLUG_RE = /^\/anime\/(?:stream\/)?([^/?#]+)\/?$/;
  const ANY_ANIME_RE = /^\/anime\/(?:stream\/)?([^/?#]+)/;
  const EP_RE = /^\/anime\/(?:stream\/)?([^/?#]+)\/(?:staffel-(\d+)|filme)\/(?:episode|film)-(\d+)/;
  const MENU_WORDS = new Set(["öffnen", "oeffnen", "open", "ansehen", "entfernen", "details", ""]);

  function pathOf(a) {
    try { return new URL(a.getAttribute("href"), ORIGIN).pathname; } catch (e) { return ""; }
  }
  function slugFromHref(a, re) {
    const m = pathOf(a).match(re || SLUG_RE);
    return m ? decodeURIComponent(m[1]) : null;
  }
  function imgSrc(img) {
    if (!img) return "";
    const v = img.getAttribute("data-src") || img.getAttribute("data-lazy-src") || img.getAttribute("src") ||
      (img.getAttribute("srcset") || img.getAttribute("data-srcset") || "").split(/\s+/)[0];
    if (!v || v.startsWith("data:")) return "";
    try { return new URL(v, ORIGIN).href; } catch (e) { return ""; }
  }

  function upsertSeries(slug, patch) {
    const s = (db.series[slug] = db.series[slug] || { slug, title: slug });
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === null || v === "") continue;
      if (k === "title" && s.title && s.title !== slug && v === slug) continue;
      s[k] = v;
    }
    return s;
  }

  // ------------------------------------------------------------------
  // AniWorld auslesen
  // ------------------------------------------------------------------

  // Einträge einer Account-Liste (Watchlist / Abonniert): eine "cover-card" pro Anime.
  function parseAccountCards(doc) {
    const out = [];
    const seen = new Set();
    let cards = doc.querySelectorAll(".cover-card");
    if (!cards.length) cards = doc.querySelectorAll(".card");
    for (const card of cards) {
      for (const a of card.querySelectorAll("a[href]")) {
        const slug = slugFromHref(a);
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        const t = card.querySelector(".show-title, h6, h5, h3");
        const title = (t && (t.getAttribute("title") || t.textContent) || "").trim() || slug;
        out.push({ slug, title, cover: imgSrc(card.querySelector("img")) });
        break;
      }
    }
    if (out.length) return out;
    // Fallback, falls AniWorld das Layout wieder ändert: alle Serien-Links im Hauptbereich.
    const root = doc.querySelector("main, #main, .container") || doc.body;
    for (const a of root.querySelectorAll("a[href]")) {
      const slug = slugFromHref(a);
      if (!slug || seen.has(slug)) continue;
      const text = a.textContent.trim();
      seen.add(slug);
      out.push({ slug, title: MENU_WORDS.has(text.toLowerCase()) ? slug : text, cover: imgSrc(a.querySelector("img")) });
    }
    return out;
  }

  // Link zur nächsten Seite einer Liste, egal ob ?page=N oder /N.
  function nextPageUrl(doc, currentUrl, pageNum) {
    const rel = doc.querySelector('a[rel="next"]');
    if (rel && rel.getAttribute("href")) return new URL(rel.getAttribute("href"), currentUrl).href;
    const want = pageNum + 1;
    for (const a of doc.querySelectorAll("a[href]")) {
      const u = new URL(a.getAttribute("href"), currentUrl);
      const base = new URL(currentUrl);
      const basePath = base.pathname.replace(/\/\d+$/, "");
      if (u.pathname === basePath && u.searchParams.get("page") === String(want)) return u.href;
      if (u.pathname === `${basePath}/${want}`) return u.href;
    }
    return null;
  }

  async function readPagedList(path, parsePage, onProgress) {
    let url = new URL(path, ORIGIN).href;
    const all = [];
    const keys = new Set();
    for (let page = 1; page <= 300 && url; page++) {
      onProgress && onProgress(page);
      const doc = await getDoc(url);
      if (!doc) { if (page === 1) return null; break; }
      const entries = parsePage(doc);
      const fresh = entries.filter((e) => !keys.has(e.key || e.slug));
      if (page > 1 && entries.length && !fresh.length) break; // Seite wiederholt sich -> Ende
      for (const e of fresh) { keys.add(e.key || e.slug); all.push(e); }
      if (!entries.length) break;
      url = nextPageUrl(doc, url, page);
      await sleep(350);
    }
    return all;
  }

  // Verlauf: Tabelle mit Links auf einzelne Folgen (/anime/<slug>/staffel-1/episode-6).
  // Verlauf: alle Links auf einzelne Folgen (/anime/<slug>/staffel-1/episode-6), egal ob Tabelle, Liste oder Karten.
  function parseHistory(doc) {
    const out = [];
    const seenKeys = new Set();
    const root = doc.querySelector("main, #main, .container, .content") || doc.body;
    for (const a of root.querySelectorAll("a[href]")) {
      if (a.closest("header, nav, footer, .navbar, .footer")) continue;
      const path = pathOf(a);
      const m = path.match(EP_RE);
      if (!m || seenKeys.has(path)) continue;
      seenKeys.add(path);
      const row = a.closest("tr, li, article, .card, .row, .list-group-item, .history-item, .watched-item") || a.parentElement || a;
      const slug = decodeURIComponent(m[1]);
      const strong = row.querySelector("strong, .show-title, h6, h5, h4");
      let title = strong ? strong.textContent.trim() : a.textContent.replace(/\s*-\s*S\d+.*$/i, "").trim();
      const stamp = row.querySelector("[data-livestamp], time[datetime], [data-timestamp]");
      let ts = 0;
      if (stamp) {
        const v = stamp.getAttribute("data-livestamp") || stamp.getAttribute("datetime") || stamp.getAttribute("data-timestamp");
        ts = /^\d+$/.test(v) ? Number(v) * (v.length <= 10 ? 1000 : 1) : Date.parse(v) || 0;
      }
      out.push({ key: path, slug, title: title || slug, season: m[2] || "0", episode: Number(m[3]), ts });
    }
    return out;
  }

  // Wo steht der Verlauf? Bekannte Adressen + Links auf der Account-Seite, die nach Verlauf/Gesehen klingen.
  async function findHistory(log) {
    const candidates = ["/account/watched", "/account/history", "/account/verlauf", "/account/seen", "/account/episodes"];
    try {
      const acc = await getDoc("/account");
      if (acc) {
        for (const a of acc.querySelectorAll("a[href]")) {
          const path = pathOf(a);
          const label = (a.textContent + " " + path).toLowerCase();
          if (!path.startsWith("/account") && !path.startsWith("/user")) continue;
          if (/watchlist|subscribed|abonn|settings|einstellung|logout|passwort|password/.test(label)) continue;
          if (/verlauf|gesehen|history|watched|zuletzt|seen|geschaut/.test(label) && !candidates.includes(path)) candidates.unshift(path);
        }
      }
    } catch (e) { if (e instanceof NotLoggedIn) throw e; }
    for (const path of candidates) {
      try {
        const list = await readPagedList(path, parseHistory, (p) => log(`Verlauf (${path}): Seite ${p}…`));
        if (list && list.length) { db.historyPath = path; return list; }
      } catch (e) { if (e instanceof NotLoggedIn) throw e; }
    }
    return null;
  }

  // Folgen-Tabelle einer Staffelseite: Zeilen mit Klasse "seen" sind gesehen.
  function parseEpisodeRows(doc) {
    let rows = doc.querySelectorAll("tr.episode-row");
    if (!rows.length) rows = doc.querySelectorAll("table.episode-table tbody tr, table.seasonEpisodesList tbody tr");
    let seen = 0;
    for (const r of rows) if (r.classList.contains("seen")) seen++;
    return { total: rows.length, seen };
  }

  function parseSeasonLinks(doc, slug) {
    const nums = new Set();
    for (const el of doc.querySelectorAll("[data-season-pill]")) nums.add(String(el.getAttribute("data-season-pill")));
    for (const a of doc.querySelectorAll("a[href]")) {
      const m = pathOf(a).match(/^\/anime\/(?:stream\/)?([^/?#]+)\/(?:staffel-(\d+)|(filme))\/?$/);
      if (m && decodeURIComponent(m[1]) === slug) nums.add(m[3] ? "0" : m[2]);
    }
    return [...nums].sort((a, b) => Number(a || 99) - Number(b || 99));
  }

  function parseSeriesMeta(doc) {
    const genres = new Set();
    for (const a of doc.querySelectorAll('[data-genre-list] a[href*="/genre/"], .genres a[href*="/genre/"]')) {
      const g = a.textContent.trim();
      if (g && !/^(ger|gersub|engsub|deutsch|englisch)$/i.test(g)) genres.add(g);
    }
    const h1 = doc.querySelector("h1");
    const cover = imgSrc(doc.querySelector(".series-hero img, .seriesCoverBox img, img[itemprop=image]"));
    return { genresAW: [...genres], title: h1 ? h1.textContent.trim() : "", cover };
  }

  async function syncLists(log) {
    const result = {};
    for (const [key, path, label] of [["watchlist", "/account/watchlist", "Watchlist"], ["subscribed", "/account/subscribed", "Abonniert"]]) {
      log(`${label}: lese…`);
      const list = await readPagedList(path, parseAccountCards, (p) => log(`${label}: Seite ${p}…`));
      if (list === null) { log(`${label}: Seite nicht gefunden (übersprungen)`); continue; }
      const slugs = new Set(list.map((e) => e.slug));
      for (const s of Object.values(db.series)) s[key] = slugs.has(s.slug);
      for (const e of list) upsertSeries(e.slug, { title: e.title, cover: e.cover, [key]: true });
      result[key] = list.length;
      log(`${label}: ${list.length} Anime`);
    }

    log("Verlauf: lese…");
    let history = null;
    try {
      history = await findHistory(log);
    } catch (e) {
      if (e instanceof NotLoggedIn) throw e;
      log("Verlauf: " + e.message);
    }
    if (history && history.length) {
      db.historyAvailable = true;
      const per = {};
      for (const h of history) {
        const p = (per[h.slug] = per[h.slug] || { title: h.title, eps: new Set(), last: 0 });
        p.eps.add(`${h.season}-${h.episode}`);
        p.last = Math.max(p.last, h.ts);
      }
      for (const [slug, p] of Object.entries(per)) {
        const s = upsertSeries(slug, { title: p.title, history: true });
        s.historyEps = Math.max(s.historyEps || 0, p.eps.size);
        s.lastWatched = Math.max(s.lastWatched || 0, p.last);
      }
      result.history = Object.keys(per).length;
      log(`Verlauf: ${history.length} Folgen aus ${result.history} Anime`);
    } else {
      db.historyAvailable = false;
      log("Verlauf: nicht gefunden. → Tipp auf „Alle gesehenen Anime finden“, dann werden deine abgehakten Folgen direkt aus allen Serien gelesen.");
    }
    db.lastSync = Date.now();
    save();
    return result;
  }

  async function scanProgress(log, shouldStop) {
    const targets = Object.values(db.series).filter((s) => s.watchlist || s.subscribed || s.history);
    let i = 0;
    for (const s of targets) {
      if (shouldStop()) { log("Scan abgebrochen."); break; }
      i++;
      log(`Scan ${i}/${targets.length}: ${s.title}`);
      try {
        const doc = await getDoc(`/anime/${encodeURIComponent(s.slug)}`);
        if (!doc) continue;
        const meta = parseSeriesMeta(doc);
        upsertSeries(s.slug, { genresAW: meta.genresAW.length ? meta.genresAW : undefined, cover: s.cover || meta.cover });
        const seasons = parseSeasonLinks(doc, s.slug);
        const result = {};
        if (!seasons.length) result["1"] = parseEpisodeRows(doc);
        for (const n of seasons) {
          if (shouldStop()) break;
          await sleep(400);
          const sd = await getDoc(`/anime/${encodeURIComponent(s.slug)}/staffel-${n}`);
          if (sd) result[n] = parseEpisodeRows(sd);
        }
        s.seasons = Object.assign(s.seasons || {}, result);
        recomputeProgress(s);
        s.scanned = Date.now();
        save();
      } catch (e) {
        if (e instanceof NotLoggedIn) throw e;
        log(`  Fehler bei ${s.title}: ${e.message}`);
      }
      await sleep(400);
    }
  }

  // Komplett-Scan: jede Serie im Katalog öffnen und schauen, ob Folgen als gesehen markiert sind.
  // Merkt sich den Fortschritt, kann also jederzeit gestoppt und später fortgesetzt werden.
  async function fullScan(log, shouldStop) {
    await loadCatalogue(log, false);
    const items = (db.catalogue && db.catalogue.items) || [];
    if (!items.length) throw new Error("Der AniWorld-Katalog konnte nicht geladen werden.");
    const fs = (db.fullScan = db.fullScan || { checked: {}, done: 0 });
    const todo = items.filter((it) => !fs.checked[it.slug]);
    log(`Komplett-Scan: ${items.length - todo.length} von ${items.length} Serien schon geprüft, ${todo.length} übrig.`);
    let next = 0, found = 0, aborted = null;
    const stop = () => shouldStop() || !!aborted;
    async function scanOne(it) {
      const doc = await getDoc(`/anime/${encodeURIComponent(it.slug)}`);
      if (!doc) return;
      const first = parseEpisodeRows(doc);
      const seasons = parseSeasonLinks(doc, it.slug);
      const known = db.series[it.slug];
      if (first.seen === 0 && !(known && (known.history || known.seenEps > 0))) return;
      // Gesehen! Jetzt alle Staffeln zählen.
      const meta = parseSeriesMeta(doc);
      const s = upsertSeries(it.slug, { title: it.title, cover: meta.cover, genresAW: meta.genresAW.length ? meta.genresAW : undefined });
      const result = {};
      if (!seasons.length) result["1"] = first;
      for (const n of seasons) {
        if (stop()) return;
        await sleep(200);
        const sd = await getDoc(`/anime/${encodeURIComponent(it.slug)}/staffel-${n}`);
        if (sd) result[n] = parseEpisodeRows(sd);
      }
      s.seasons = Object.assign(s.seasons || {}, result);
      recomputeProgress(s);
      s.scanned = Date.now();
      found++;
      log(`✓ ${it.title}: ${s.seenEps}/${s.totalEps} Folgen gesehen`);
    }
    async function worker() {
      while (!stop()) {
        const it = todo[next++];
        if (!it) return;
        try {
          await scanOne(it);
          if (!stop()) fs.checked[it.slug] = 1;
        } catch (e) {
          if (e instanceof NotLoggedIn) { aborted = e; return; }
        }
        const doneCount = Object.keys(fs.checked).length;
        if (doneCount % 25 === 0) { log(`… ${doneCount}/${items.length} Serien geprüft, ${found} neue gesehene gefunden`); save(); renderSyncProgress(); }
        await sleep(250);
      }
    }
    await Promise.all([worker(), worker()]);
    save();
    if (aborted) throw aborted;
    const doneCount = Object.keys(fs.checked).length;
    if (doneCount >= items.length) { fs.done = Date.now(); log(`Komplett-Scan fertig: ${Object.values(db.series).filter(isSeen).length} gesehene Anime insgesamt.`); }
    else log(`Pausiert bei ${doneCount}/${items.length}. Tipp nochmal auf den Knopf, um weiterzumachen.`);
    save();
  }

  function renderSyncProgress() {
    const el = main.querySelector("[data-fsprog]");
    if (el) el.textContent = fullScanStatus();
  }
  function fullScanStatus() {
    const total = (db.catalogue && db.catalogue.items && db.catalogue.items.length) || 0;
    const fs = db.fullScan;
    if (!fs) return "Noch nicht gestartet.";
    const n = Object.keys(fs.checked || {}).length;
    if (fs.done && n >= total) return `Fertig am ${new Date(fs.done).toLocaleDateString("de-DE")} – alle ${total} Serien geprüft.`;
    return `${n}${total ? ` von ${total}` : ""} Serien geprüft.`;
  }

  function recomputeProgress(s) {
    let seen = 0, total = 0;
    for (const v of Object.values(s.seasons || {})) { seen += v.seen; total += v.total; }
    s.seenEps = seen;
    s.totalEps = total;
  }

  // Passiv mitlesen: Wenn du eine Staffelseite öffnest, merken wir uns den Fortschritt.
  function passiveRecord() {
    const m = location.pathname.match(/^\/anime\/(?:stream\/)?([^/?#]+)(?:\/(?:staffel-(\d+)|(filme)))?\/?$/);
    if (!m) return;
    const slug = decodeURIComponent(m[1]);
    const rows = parseEpisodeRows(document);
    if (!rows.total) return;
    let season = m[3] ? "0" : m[2];
    if (!season) {
      const active = document.querySelector("[data-season-pill].active, [data-season-pill][aria-current]");
      season = active ? active.getAttribute("data-season-pill") : "1";
    }
    const meta = parseSeriesMeta(document);
    const s = upsertSeries(slug, { title: meta.title || undefined, cover: meta.cover, genresAW: meta.genresAW.length ? meta.genresAW : undefined });
    s.seasons = s.seasons || {};
    s.seasons[season] = rows;
    recomputeProgress(s);
    save();
  }

  // Gesamter Katalog (/animes) – damit wir AniList-Treffer auf AniWorld-Links abbilden können.
  async function loadCatalogue(log, force) {
    if (!force && db.catalogue && Date.now() - db.catalogue.ts < 7 * DAY && db.catalogue.items.length) return db.catalogue;
    log && log("Lade AniWorld-Katalog…");
    const doc = await getDoc("/animes", false);
    const items = [];
    const seen = new Set();
    if (doc) {
      let links = doc.querySelectorAll("li.series-item a[href]");
      if (!links.length) links = doc.querySelectorAll("a[href]");
      for (const a of links) {
        const slug = slugFromHref(a);
        if (!slug || seen.has(slug)) continue;
        const title = a.textContent.trim();
        if (!title || MENU_WORDS.has(title.toLowerCase())) continue;
        seen.add(slug);
        const li = a.closest("[data-search], [data-alternative-title]");
        const alt = li ? (li.getAttribute("data-search") || li.getAttribute("data-alternative-title") || "") : "";
        items.push({ slug, title, alts: alt.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 12) });
      }
    }
    db.catalogue = { ts: Date.now(), items };
    save();
    buildCatIndex();
    log && log(`Katalog: ${items.length} Anime`);
    return db.catalogue;
  }

  let catIndex = null;
  function buildCatIndex() {
    catIndex = { exact: new Map(), base: new Map() };
    const add = (title, slug) => {
      const n = norm(title);
      if (n && !catIndex.exact.has(n)) catIndex.exact.set(n, slug);
      const b = baseTitle(title);
      if (b && b.length >= 3 && !catIndex.base.has(b)) catIndex.base.set(b, slug);
    };
    for (const it of (db.catalogue && db.catalogue.items) || []) {
      add(it.title, it.slug);
      for (const a of it.alts) add(a, it.slug);
    }
    for (const s of Object.values(db.series)) add(s.title, s.slug);
  }

  function findOnAniWorld(media) {
    if (!catIndex) buildCatIndex();
    const titles = [media.title && media.title.english, media.title && media.title.romaji, media.title && media.title.native, ...(media.synonyms || [])].filter(Boolean);
    for (const t of titles) { const s = catIndex.exact.get(norm(t)); if (s) return s; }
    for (const t of titles) { const s = catIndex.base.get(baseTitle(t)); if (s) return s; }
    return null;
  }

  // ------------------------------------------------------------------
  // AniList: Titel zuordnen, Themen, Empfehlungen
  // ------------------------------------------------------------------
  const MEDIA_FIELDS = `id title{romaji english native} synonyms coverImage{large color} averageScore popularity
    genres tags{name rank isMediaSpoiler} episodes seasonYear format siteUrl description(asHtml:false)`;

  async function resolveSeeds(seeds, log) {
    const todo = seeds.filter((s) => {
      const c = db.al[s.slug];
      return !c || Date.now() - c.ts > 14 * DAY;
    });
    const BATCH = 4;
    for (let i = 0; i < todo.length; i += BATCH) {
      const chunk = todo.slice(i, i + BATCH);
      log(`AniList: ordne Titel zu ${Math.min(i + BATCH, todo.length)}/${todo.length}…`);
      const vars = {};
      const parts = chunk.map((s, k) => {
        vars["t" + k] = searchTitleFor(s);
        return `m${k}: Media(search: $t${k}, type: ANIME, sort: SEARCH_MATCH) { id title{romaji english} genres
          tags{name rank isMediaSpoiler} averageScore
          recommendations(sort: RATING_DESC, perPage: 10) { nodes { rating mediaRecommendation { ${MEDIA_FIELDS} } } } }`;
      });
      const q = `query(${chunk.map((_, k) => "$t" + k + ": String").join(", ")}) { ${parts.join("\n")} }`;
      let data = {};
      try { data = await anilist(q, vars); } catch (e) { log("  " + e.message); }
      chunk.forEach((s, k) => {
        const m = data["m" + k];
        db.al[s.slug] = m
          ? {
              ts: Date.now(), id: m.id, genres: m.genres || [],
              tags: (m.tags || []).filter((t) => !t.isMediaSpoiler && t.rank >= 50).map((t) => [t.name, t.rank]),
              recs: ((m.recommendations && m.recommendations.nodes) || [])
                .filter((n) => n.mediaRecommendation && n.rating > 0)
                .map((n) => ({ rating: n.rating, media: slimMedia(n.mediaRecommendation) })),
            }
          : { ts: Date.now(), id: null };
      });
      save();
    }
  }

  function searchTitleFor(s) {
    // Titel wie "Solo Leveling" funktionieren direkt; deutsche Zusätze stören die Suche.
    return s.title.replace(/\s*\((?:ger|german|dub|sub)[^)]*\)\s*/gi, " ").replace(/\s*-\s*(?:Staffel|Season)\s*\d+.*$/i, "").trim() || s.slug.replace(/-/g, " ");
  }

  function slimMedia(m) {
    return {
      id: m.id, title: m.title, synonyms: (m.synonyms || []).slice(0, 6), cover: m.coverImage && m.coverImage.large,
      color: m.coverImage && m.coverImage.color, score: m.averageScore, pop: m.popularity, genres: m.genres || [],
      tags: (m.tags || []).filter((t) => !t.isMediaSpoiler && t.rank >= 50).slice(0, 12).map((t) => [t.name, t.rank]),
      eps: m.episodes, year: m.seasonYear, format: m.format, url: m.siteUrl,
      desc: stripHtml(m.description).slice(0, 600),
    };
  }

  function seedWeight(s) {
    if (s.seenEps > 0 && s.totalEps > 0) return 0.6 + 0.6 * Math.min(1, s.seenEps / s.totalEps);
    if (s.history) return 0.6 + Math.min(0.6, (s.historyEps || 1) / 12);
    if (s.subscribed) return 0.7;
    if (s.seenEps > 0) return 0.8;
    return 0;
  }
  // isSeen: nachweislich gesehen (Verlauf / Haken). isWatched: zählt für Vorschläge (inkl. Abos).
  const isSeen = (s) => !!(s.history || s.seenEps > 0);
  const isWatched = (s) => !!(isSeen(s) || s.subscribed);
  const catAvailable = () => !!(db.catalogue && db.catalogue.items && db.catalogue.items.length);

  async function buildRecommendations(log) {
    const all = Object.values(db.series);
    const watched = all.filter(isWatched)
      .sort((a, b) => (b.lastWatched || 0) - (a.lastWatched || 0) || seedWeight(b) - seedWeight(a))
      .slice(0, db.settings.maxSeeds);
    if (!watched.length) throw new Error("Noch nichts Gesehenes gefunden. Bitte zuerst im Tab „Sync“ synchronisieren.");
    try { await loadCatalogue(log); } catch (e) { log("Katalog: " + e.message); }
    buildCatIndex();
    await resolveSeeds(watched, log);
    log("Berechne Vorschläge…");

    const knownIds = new Set();
    const ownSlugs = new Set(all.filter((s) => isWatched(s) || (db.settings.hideWatchlist && s.watchlist)).map((s) => s.slug));
    for (const s of all) { const c = db.al[s.slug]; if (c && c.id && (isWatched(s) || s.watchlist)) knownIds.add(c.id); }

    // Geschmacksprofil aus Genres & Tags
    const gW = {}, tW = {};
    let wSum = 0;
    for (const s of watched) {
      const c = db.al[s.slug];
      if (!c || !c.id) continue;
      const w = seedWeight(s);
      wSum += w;
      for (const g of c.genres) gW[g] = (gW[g] || 0) + w;
      for (const [t, r] of c.tags) tW[t] = (tW[t] || 0) + (w * r) / 100;
    }
    const cands = new Map();
    for (const s of watched) {
      const c = db.al[s.slug];
      if (!c || !c.recs) continue;
      const w = seedWeight(s);
      for (const r of c.recs) {
        const m = r.media;
        if (knownIds.has(m.id)) continue;
        const e = cands.get(m.id) || { media: m, recScore: 0, because: [] };
        e.recScore += w * Math.log2(2 + r.rating);
        if (e.because.length < 4 && !e.because.includes(s.title)) e.because.push(s.title);
        cands.set(m.id, e);
      }
    }
    const out = [];
    for (const e of cands.values()) {
      const m = e.media;
      const slug = findOnAniWorld(m);
      if (slug && ownSlugs.has(slug)) continue;
      let sim = 0;
      for (const g of m.genres) sim += (gW[g] || 0) / (wSum || 1);
      for (const [t, r] of m.tags) sim += ((tW[t] || 0) / (wSum || 1)) * (r / 100);
      const quality = ((m.score || 60) - 60) / 40;
      e.slug = slug;
      e.score = e.recScore * 1.0 + sim * 1.5 + quality * 0.8;
      e.match = [...m.genres].sort((a, b) => (gW[b] || 0) - (gW[a] || 0)).slice(0, 3);
      out.push(e);
    }
    out.sort((a, b) => b.score - a.score);
    // Staffeln derselben Serie zusammenfassen
    const dedup = [];
    const seenBase = new Set();
    for (const e of out) {
      const key = e.slug || baseTitle((e.media.title.english || e.media.title.romaji));
      if (seenBase.has(key)) continue;
      seenBase.add(key);
      dedup.push(e);
    }
    const resolved = watched.filter((s) => db.al[s.slug] && db.al[s.slug].id).length;
    log(`Fertig: ${dedup.length} Vorschläge aus ${resolved}/${watched.length} zugeordneten Anime.`);
    return dedup;
  }

  // ---------- Themen-Suche ----------
  const GENRES = ["Action", "Adventure", "Comedy", "Drama", "Ecchi", "Fantasy", "Horror", "Mahou Shoujo", "Mecha", "Music",
    "Mystery", "Psychological", "Romance", "Sci-Fi", "Slice of Life", "Sports", "Supernatural", "Thriller"];

  // Deutsche (und umgangssprachliche) Begriffe -> AniList-Genres (g) bzw. Tags (t)
  const DE = {
    "action": { g: ["Action"] }, "kampf": { g: ["Action"] }, "kämpfe": { g: ["Action"] }, "abenteuer": { g: ["Adventure"] },
    "komödie": { g: ["Comedy"] }, "komoedie": { g: ["Comedy"] }, "lustig": { g: ["Comedy"] }, "witzig": { g: ["Comedy"] }, "comedy": { g: ["Comedy"] },
    "drama": { g: ["Drama"] }, "traurig": { g: ["Drama"], t: ["Tragedy"] }, "tragisch": { t: ["Tragedy"] }, "fantasy": { g: ["Fantasy"] },
    "horror": { g: ["Horror"] }, "gruselig": { g: ["Horror"] }, "grusel": { g: ["Horror"] }, "mecha": { g: ["Mecha"] }, "roboter": { g: ["Mecha"], t: ["Robots"] },
    "musik": { g: ["Music"] }, "band": { t: ["Band"] }, "idol": { t: ["Idol", "Female Idol", "Male Idol"] }, "mystery": { g: ["Mystery"] }, "rätsel": { g: ["Mystery"] },
    "krimi": { g: ["Mystery"], t: ["Detective", "Crime"] }, "detektiv": { t: ["Detective"] }, "verbrechen": { t: ["Crime"] },
    "psycho": { g: ["Psychological"] }, "psychologisch": { g: ["Psychological"] }, "mindgame": { g: ["Psychological"] },
    "romantik": { g: ["Romance"] }, "romance": { g: ["Romance"] }, "liebe": { g: ["Romance"] }, "liebesgeschichte": { g: ["Romance"] },
    "dreiecksbeziehung": { t: ["Love Triangle"] }, "scifi": { g: ["Sci-Fi"] }, "science": { g: ["Sci-Fi"] }, "zukunft": { g: ["Sci-Fi"] },
    "weltraum": { t: ["Space"] }, "aliens": { t: ["Aliens"] }, "außerirdische": { t: ["Aliens"] },
    "alltag": { g: ["Slice of Life"] }, "entspannt": { t: ["Iyashikei"] }, "gemütlich": { t: ["Iyashikei"] }, "cozy": { t: ["Iyashikei"] },
    "sport": { g: ["Sports"] }, "fußball": { t: ["Football"] }, "fussball": { t: ["Football"] }, "basketball": { t: ["Basketball"] },
    "volleyball": { t: ["Volleyball"] }, "baseball": { t: ["Baseball"] }, "boxen": { t: ["Boxing"] }, "kampfsport": { t: ["Martial Arts"] },
    "übernatürlich": { g: ["Supernatural"] }, "uebernatuerlich": { g: ["Supernatural"] }, "thriller": { g: ["Thriller"] }, "spannend": { g: ["Thriller"] },
    "magical": { g: ["Mahou Shoujo"] }, "ecchi": { g: ["Ecchi"] },
    "isekai": { t: ["Isekai"] }, "andere welt": { t: ["Isekai"] }, "parallelwelt": { t: ["Isekai"] }, "wiedergeburt": { t: ["Reincarnation"] },
    "wiedergeboren": { t: ["Reincarnation"] }, "reinkarnation": { t: ["Reincarnation"] }, "zeitreise": { t: ["Time Manipulation"] },
    "zeitschleife": { t: ["Time Loop"] }, "zeit": { t: ["Time Manipulation"] }, "rache": { t: ["Revenge"] }, "vampir": { t: ["Vampire"] }, "vampire": { t: ["Vampire"] },
    "dämon": { t: ["Demons"] }, "dämonen": { t: ["Demons"] }, "daemonen": { t: ["Demons"] }, "teufel": { t: ["Demons"] }, "zombie": { t: ["Zombie"] }, "zombies": { t: ["Zombie"] },
    "schule": { t: ["School"] }, "highschool": { t: ["School"] }, "schulclub": { t: ["School Club"] }, "uni": { t: ["College"] },
    "harem": { t: ["Female Harem"] }, "reverse harem": { t: ["Male Harem"] }, "militär": { t: ["Military"] }, "krieg": { t: ["War", "Military"] },
    "samurai": { t: ["Samurai"] }, "ninja": { t: ["Ninja"] }, "magie": { t: ["Magic"] }, "zauberer": { t: ["Magic"] }, "hexe": { t: ["Witch"] }, "hexen": { t: ["Witch"] },
    "drachen": { t: ["Dragons"] }, "drache": { t: ["Dragons"] }, "cyberpunk": { t: ["Cyberpunk"] }, "endzeit": { t: ["Post-Apocalyptic"] },
    "apokalypse": { t: ["Post-Apocalyptic", "Apocalypse"] }, "überleben": { t: ["Survival"] }, "survival": { t: ["Survival"] }, "dystopie": { t: ["Dystopian"] },
    "blutig": { t: ["Gore"] }, "brutal": { t: ["Gore"] }, "kochen": { t: ["Food", "Cooking"] }, "essen": { t: ["Food"] },
    "videospiel": { t: ["Video Games"] }, "game": { t: ["Video Games"] }, "spiel": { t: ["Video Games"] }, "virtuelle welt": { t: ["Virtual World"] },
    "todesspiel": { t: ["Death Game"] }, "death game": { t: ["Death Game"] }, "battle royale": { t: ["Battle Royale"] },
    "superkräfte": { t: ["Super Power"] }, "superkraefte": { t: ["Super Power"] }, "superhelden": { t: ["Super Power", "Superhero"] },
    "overpowered": { t: ["Overpowered Main Character"] }, "op": { t: ["Overpowered Main Character"] }, "op mc": { t: ["Overpowered Main Character"] },
    "stark": { t: ["Overpowered Main Character"] }, "antiheld": { t: ["Anti-Hero"] }, "bösewicht": { t: ["Villainess", "Anti-Hero"] },
    "dungeon": { t: ["Dungeon"] }, "königreich": { t: ["Kingdom Management"] }, "politik": { t: ["Politics"] }, "götter": { t: ["Gods"] },
    "mythologie": { t: ["Mythology"] }, "schwert": { t: ["Swordplay"] }, "schwertkampf": { t: ["Swordplay"] }, "waffen": { t: ["Guns"] },
    "piraten": { t: ["Pirates"] }, "mafia": { t: ["Mafia"] }, "yakuza": { t: ["Yakuza"] }, "gangster": { t: ["Mafia", "Yakuza"] },
    "geister": { t: ["Ghost"] }, "geist": { t: ["Ghost"] }, "youkai": { t: ["Youkai"] }, "elfen": { t: ["Elf"] }, "monster": { t: ["Monster Girl", "Monster Boy", "Kaiju"] },
    "historisch": { t: ["Historical"] }, "geschichte": { t: ["Historical"] }, "mittelalter": { t: ["Medieval"] }, "steampunk": { t: ["Steampunk"] },
    "erwachsenwerden": { t: ["Coming of Age"] }, "familie": { t: ["Family Life", "Found Family"] }, "freundschaft": { t: ["Friendship"] },
    "arbeit": { t: ["Workplace"] }, "büro": { t: ["Workplace"] }, "tsundere": { t: ["Tsundere"] }, "yuri": { t: ["Yuri"] }, "boys love": { t: ["Boys' Love"] },
    "shounen": { t: ["Shounen"] }, "seinen": { t: ["Seinen"] }, "shoujo": { t: ["Shoujo"] }, "josei": { t: ["Josei"] },
    "parodie": { t: ["Parody"] }, "satire": { t: ["Satire"] }, "kultivierung": { t: ["Cultivation"] }, "tiere": { t: ["Animals"] },
    "katze": { t: ["Cats"] }, "katzen": { t: ["Cats"] }, "hund": { t: ["Dogs"] }, "medizin": { t: ["Medicine"] }, "arzt": { t: ["Medicine"] },
    "auto": { t: ["Cars"] }, "autos": { t: ["Cars"] }, "rennen": { t: ["Racing"] }, "detektive": { t: ["Detective"] },
  };

  async function loadTagCollection() {
    if (db.tags && Date.now() - db.tags.ts < 30 * DAY) return db.tags.list;
    const data = await anilist(`{ MediaTagCollection { name category isAdult } }`);
    const list = (data.MediaTagCollection || []).filter((t) => !t.isAdult).map((t) => t.name);
    db.tags = { ts: Date.now(), list };
    save();
    return list;
  }

  function interpretQuery(q, tagList) {
    const text = " " + q.toLowerCase().replace(/[,;+/]+/g, " ").replace(/\s+/g, " ").trim() + " ";
    const genres = new Set(), tags = new Set(), understood = [];
    const tagSet = new Set(tagList);
    const tagLower = new Map(tagList.map((t) => [t.toLowerCase(), t]));
    // längste Begriffe zuerst, damit "andere welt" vor "welt" greift
    const keys = Object.keys(DE).sort((a, b) => b.length - a.length);
    let rest = text;
    for (const k of keys) {
      if (rest.includes(" " + k + " ")) {
        const m = DE[k];
        (m.g || []).forEach((g) => genres.add(g));
        (m.t || []).filter((t) => tagSet.has(t)).forEach((t) => tags.add(t));
        understood.push(k);
        rest = rest.replace(" " + k + " ", " ");
      }
    }
    for (const g of GENRES) if (rest.includes(" " + g.toLowerCase() + " ")) { genres.add(g); understood.push(g); rest = rest.replace(" " + g.toLowerCase() + " ", " "); }
    // Englische Tag-Namen direkt (z.B. "time loop", "found family")
    const sortedTags = [...tagLower.keys()].sort((a, b) => b.length - a.length);
    for (const t of sortedTags) {
      if (t.length >= 3 && rest.includes(" " + t + " ")) { tags.add(tagLower.get(t)); understood.push(tagLower.get(t)); rest = rest.replace(" " + t + " ", " "); }
    }
    // Restwörter: Tags, die das Wort enthalten (z.B. "pirat" -> "Pirates")
    for (const w of rest.trim().split(" ").filter((x) => x.length >= 5)) {
      const hit = sortedTags.find((t) => t.split(/[\s-]/).some((part) => part.startsWith(w) || w.startsWith(part) && part.length >= 5));
      if (hit) { tags.add(tagLower.get(hit)); understood.push(tagLower.get(hit)); rest = rest.replace(" " + w + " ", " "); }
    }
    return { genres: [...genres], tags: [...tags], understood, rest: rest.trim() };
  }

  async function themeSearch(q, log) {
    try { await loadCatalogue(log); } catch (e) { console.warn("[AWC] Katalog", e); }
    buildCatIndex();
    const tagList = await loadTagCollection();
    const intent = interpretQuery(q, tagList);
    const fields = `media(type: ANIME, isAdult: false, sort: $sort, genre_in: $g, tag_in: $t, minimumTagRank: 55, search: $s) { ${MEDIA_FIELDS} }`;
    const Q = `query($g:[String], $t:[String], $s:String, $sort:[MediaSort]) { Page(perPage: 50) { ${fields} } }`;
    const run = (g, t, s) => anilist(Q, { g: g.length ? g : undefined, t: t.length ? t : undefined, s: s || undefined, sort: s ? ["SEARCH_MATCH"] : ["POPULARITY_DESC"] })
      .then((d) => (d.Page && d.Page.media) || []);
    let media = [];
    let mode;
    if (intent.genres.length || intent.tags.length) {
      mode = "Thema";
      media = await run(intent.genres, intent.tags, null);
      // Zu streng? Dann jedes Merkmal einzeln suchen und nach Übereinstimmungen sortieren.
      if (media.length < 8 && intent.genres.length + intent.tags.length > 1) {
        const pool = new Map(media.map((m) => [m.id, { m, hits: 99 }]));
        for (const g of intent.genres) for (const m of await run([g], [], null)) { const e = pool.get(m.id) || { m, hits: 0 }; e.hits++; pool.set(m.id, e); }
        for (const t of intent.tags) for (const m of await run([], [t], null)) { const e = pool.get(m.id) || { m, hits: 0 }; e.hits++; pool.set(m.id, e); }
        media = [...pool.values()].sort((a, b) => b.hits - a.hits || (b.m.popularity || 0) - (a.m.popularity || 0)).map((e) => e.m).slice(0, 60);
      }
    } else {
      mode = "Titel";
      media = await run([], [], q);
    }
    const watchedSlugs = new Set(Object.values(db.series).filter(isSeen).map((s) => s.slug));
    const wl = new Set(Object.values(db.series).filter((s) => s.watchlist).map((s) => s.slug));
    const results = media.map((m) => {
      const sm = slimMedia(m);
      const slug = findOnAniWorld(sm);
      return { media: sm, slug, watched: slug && watchedSlugs.has(slug), onWatchlist: slug && wl.has(slug) };
    });
    // Gleiche Serie (mehrere Staffeln) nur einmal
    const seen = new Set();
    const dedup = results.filter((r) => { const k = r.slug || r.media.id; if (seen.has(k)) return false; seen.add(k); return true; });
    // Direkte Titel-Treffer im AniWorld-Katalog
    const nq = norm(q);
    const direct = nq.length >= 3 ? ((db.catalogue && db.catalogue.items) || []).filter((it) =>
      norm(it.title).includes(nq) || it.alts.some((a) => norm(a).includes(nq))).slice(0, 12) : [];
    return { intent, mode, results: dedup, direct };
  }

  // ------------------------------------------------------------------
  // Oberfläche (Shadow DOM, damit AniWorlds CSS nicht reinfunkt)
  // ------------------------------------------------------------------
  const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .fab.pill { width: auto; height: 50px; padding: 0 18px; border-radius: 25px; font-size: 15px; gap: 6px; }
  .login-box { background:#2a1d33; border:1px solid #5a3d6e; border-radius: 14px; padding: 12px; margin: 0 0 12px; }
  .login-box p { margin: 0 0 10px; }
  .fab { position: fixed; right: 16px; bottom: 84px; z-index: 2147483646; width: 56px; height: 56px; border-radius: 18px;
    background: linear-gradient(135deg,#7c5cff,#ff5c8a); color:#fff; border:none; font: 700 22px/1 system-ui,sans-serif;
    box-shadow: 0 6px 20px rgba(0,0,0,.45); display:flex; align-items:center; justify-content:center; -webkit-tap-highlight-color: transparent; }
  .panel { position: fixed; inset: 0; z-index: 2147483647; background: #0f1016; color: #e9e9f1; display: none; flex-direction: column;
    font: 15px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .panel.open { display: flex; }
  header { display:flex; align-items:center; gap:10px; padding: 12px 14px; padding-top: max(12px, env(safe-area-inset-top));
    background:#161722; border-bottom: 1px solid #262838; }
  header h1 { font-size: 17px; margin: 0; flex: 1; font-weight: 700; letter-spacing: .2px; }
  header h1 span { color: #a993ff; }
  .icon-btn { background:#232535; color:#fff; border:none; border-radius: 12px; min-width: 40px; height: 40px; font-size: 18px; }
  main { flex: 1; overflow-y: auto; padding: 12px 12px 24px; -webkit-overflow-scrolling: touch; }
  nav { display:grid; grid-template-columns: repeat(4,1fr); gap: 6px; background:#161722; border-top:1px solid #2c2f44;
    padding: 8px 8px calc(8px + env(safe-area-inset-bottom)); }
  nav button { background:#1d1f2c; border:1px solid #2c2f44; border-radius: 14px; color:#cfd0e2; padding: 9px 2px 8px; font-size: 13.5px;
    font-weight: 600; display:flex; flex-direction:column; align-items:center; gap:4px; }
  nav button b { font-size: 24px; font-weight: 400; line-height: 1; }
  nav button.on { color: #fff; background:#7c5cff; border-color:#7c5cff; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap: wrap; }
  .chips { display:flex; gap:8px; overflow-x:auto; padding-bottom: 6px; margin-bottom: 8px; scrollbar-width: none; }
  .chip { flex: none; background:#1d1f2c; color:#cfd0e2; border:1px solid #2c2f44; border-radius: 999px; padding: 7px 13px; font-size: 13px; }
  .chip.on { background:#7c5cff; border-color:#7c5cff; color:#fff; }
  input[type=search], input[type=text] { width:100%; background:#1a1c28; color:#fff; border:1px solid #2c2f44; border-radius: 14px; padding: 12px 14px; font-size: 16px; outline:none; }
  input:focus { border-color:#7c5cff; }
  .btn { background:#7c5cff; color:#fff; border:none; border-radius: 14px; padding: 12px 16px; font-size: 15px; font-weight:600; }
  .btn.sec { background:#232535; }
  .btn.danger { background:#3a1d28; color:#ff9db5; }
  .btn:disabled { opacity:.5; }
  .full { width:100%; }
  .card { display:flex; gap:12px; background:#171925; border:1px solid #23263a; border-radius: 16px; padding: 10px; margin-bottom: 10px; }
  .cover { flex:none; width: 74px; height: 104px; border-radius: 10px; background:#262838 center/cover no-repeat; overflow:hidden; }
  .cover img { width:100%; height:100%; object-fit: cover; display:block; }
  .body { flex:1; min-width:0; }
  .title { font-weight: 700; font-size: 15px; margin: 1px 0 4px; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; }
  .sub { color:#9a9cb3; font-size: 12.5px; }
  .badges { display:flex; gap:5px; flex-wrap:wrap; margin: 5px 0; }
  .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; background:#24273a; color:#c9cae0; }
  .badge.wl { background:#20314a; color:#8fc3ff; } .badge.ab { background:#2c2346; color:#c6b3ff; }
  .badge.seen { background:#1f3a2c; color:#8ff0b8; } .badge.na { background:#3a2a1d; color:#ffc58f; }
  .badge.score { background:#3a341d; color:#ffe08f; }
  .bar { height: 5px; border-radius: 9px; background:#262838; overflow:hidden; margin-top:6px; }
  .bar i { display:block; height:100%; background: linear-gradient(90deg,#7c5cff,#ff5c8a); }
  .desc { color:#b9bbd0; font-size: 12.5px; margin-top: 4px; overflow:hidden; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; }
  .desc.open { -webkit-line-clamp: unset; }
  .actions { display:flex; gap:8px; margin-top: 8px; flex-wrap: wrap; }
  .actions a, .actions button { font-size: 13px; text-decoration:none; color:#fff; background:#2a2d42; padding: 7px 11px; border-radius: 10px; border:none; }
  .actions a.go { background:#7c5cff; }
  .because { font-size: 12px; color:#a993ff; margin-top: 3px; }
  .muted { color:#8b8da3; }
  .center { text-align:center; padding: 28px 10px; }
  .log { background:#0b0c11; border:1px solid #23263a; border-radius: 12px; padding: 10px; font: 12px/1.45 ui-monospace,monospace; color:#a7a9c2; max-height: 220px; overflow-y:auto; white-space: pre-wrap; }
  .stats { display:grid; grid-template-columns: repeat(3,1fr); gap: 8px; margin: 10px 0; }
  .stat { background:#171925; border:1px solid #23263a; border-radius: 14px; padding: 10px; text-align:center; }
  .stat b { display:block; font-size: 22px; } .stat span { font-size: 12px; color:#9a9cb3; }
  h2 { font-size: 15px; margin: 16px 0 8px; color:#cfd0e2; }
  .switch { display:flex; align-items:center; justify-content:space-between; gap: 10px; padding: 10px 2px; border-bottom: 1px solid #1f2131; font-size: 14px; }
  .switch input { width: 22px; height: 22px; accent-color: #7c5cff; }
  .intent { font-size: 12.5px; color:#9a9cb3; margin: 8px 2px; }
  .intent b { color:#c6b3ff; font-weight:600; }
  .spinner { display:inline-block; width:16px; height:16px; border:2px solid #555; border-top-color:#a993ff; border-radius:50%; animation: sp 0.8s linear infinite; vertical-align: -3px; margin-right: 6px; }
  .toast { position: fixed; left: 12px; right: 12px; bottom: calc(16px + env(safe-area-inset-bottom)); z-index: 2147483647; display: flex;
    align-items: center; gap: 10px; background: #1d1f2c; color: #e9e9f1; border: 1px solid #3a3560; border-radius: 14px; padding: 10px 12px;
    font: 13.5px/1.35 system-ui, sans-serif; box-shadow: 0 8px 24px rgba(0,0,0,.5); transform: translateY(150%); transition: transform .25s; }
  .toast.show { transform: none; }
  .toast span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .toast button { flex: none; background: #2a2d42; color: #fff; border: none; border-radius: 10px; padding: 7px 10px; font-size: 12.5px; }
  @keyframes sp { to { transform: rotate(360deg); } }
  .seg { display:grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 8px 0; }
  `;

  const host = document.createElement("div");
  host.id = "awc-host";
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CSS;
  root.appendChild(style);

  const fab = document.createElement("button");
  fab.className = "fab";
  fab.setAttribute("aria-label", "AniWorld Companion öffnen");
  fab.textContent = "✦";
  // Größerer, beschrifteter Knopf: in der App immer, im Browser bis zum ersten Öffnen.
  const fabLabel = () => {
    const big = !!window.__awcApp || !db.lastSync;
    fab.classList.toggle("pill", big);
    fab.textContent = big ? "✦ Meine Anime" : "✦";
  };
  fabLabel();
  root.appendChild(fab);

  const panel = document.createElement("div");
  panel.className = "panel";
  panel.innerHTML = `
    <header><h1>AniWorld <span>Companion</span></h1><button class="icon-btn" data-close aria-label="Schließen">✕</button></header>
    <main></main>
    <nav>
      <button data-tab="list"><b>📋</b>Watchlist</button>
      <button data-tab="search"><b>🔍</b>Suche</button>
      <button data-tab="recs"><b>✨</b>Vorschläge</button>
      <button data-tab="sync"><b>🔄</b>Sync</button>
    </nav>`;
  root.appendChild(panel);
  const main = panel.querySelector("main");

  const state = { tab: "list", listFilter: "watchlist", listQuery: "", listSort: "title", search: { q: "", res: null, busy: false, onlyAW: true },
    recs: { list: null, busy: false, shown: 30 }, sync: { busy: false, log: [] , stop: false } };

  function openPanel(tab) {
    panel.classList.add("open");
    fab.style.display = "none";
    document.documentElement.style.overflow = "hidden";
    if (tab) state.tab = tab;
    if (!db.lastSync && !tab) state.tab = "sync";
    render();
  }
  function closePanel() {
    fabLabel();
    panel.classList.remove("open");
    fab.style.display = "";
    document.documentElement.style.overflow = "";
  }
  fab.addEventListener("click", () => openPanel());
  panel.querySelector("[data-close]").addEventListener("click", closePanel);
  panel.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => { state.tab = b.dataset.tab; render(); main.scrollTop = 0; }));

  function coverHtml(url, color) {
    const bg = color ? `background-color:${esc(color)}` : "";
    return `<div class="cover" style="${bg}">${url ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(url)}" alt="">` : ""}</div>`;
  }
  const awLink = (slug) => `${ORIGIN}/anime/${encodeURIComponent(slug)}`;

  function render() {
    panel.querySelectorAll("nav button").forEach((b) => b.classList.toggle("on", b.dataset.tab === state.tab));
    ({ list: renderList, search: renderSearch, recs: renderRecs, sync: renderSync })[state.tab]();
  }

  // ---------- Tab: Meine Liste ----------
  function renderList() {
    const all = Object.values(db.series);
    const counts = {
      watchlist: all.filter((s) => s.watchlist).length,
      watched: all.filter(isSeen).length,
      subscribed: all.filter((s) => s.subscribed).length,
      all: all.length,
    };
    const f = state.listFilter;
    let items = all.filter((s) => f === "all" || (f === "watched" ? isSeen(s) : s[f]));
    const q = norm(state.listQuery);
    if (q) items = items.filter((s) => norm(s.title).includes(q));
    const sorters = {
      title: (a, b) => a.title.localeCompare(b.title, "de"),
      recent: (a, b) => (b.lastWatched || 0) - (a.lastWatched || 0) || a.title.localeCompare(b.title, "de"),
      progress: (a, b) => (b.totalEps ? b.seenEps / b.totalEps : -1) - (a.totalEps ? a.seenEps / a.totalEps : -1),
    };
    items.sort(sorters[state.listSort]);

    if (!all.length) {
      main.innerHTML = `<div class="center"><p style="font-size:40px;margin:0">✦</p><p>Noch keine Daten.<br>Synchronisiere zuerst deinen AniWorld-Account.</p>
        <button class="btn" data-go-sync>Jetzt synchronisieren</button></div>`;
      main.querySelector("[data-go-sync]").onclick = () => { state.tab = "sync"; render(); };
      return;
    }
    main.innerHTML = `
      <div class="chips">
        ${[["watchlist", "Watchlist"], ["watched", "Gesehen"], ["subscribed", "Abonniert"], ["all", "Alle"]]
          .map(([k, l]) => `<button class="chip ${f === k ? "on" : ""}" data-f="${k}">${l} · ${counts[k]}</button>`).join("")}
      </div>
      <input type="search" placeholder="In der Liste filtern…" value="${esc(state.listQuery)}" data-q>
      <div class="chips" style="margin-top:8px">
        ${[["title", "A–Z"], ["recent", "Zuletzt gesehen"], ["progress", "Fortschritt"]]
          .map(([k, l]) => `<button class="chip ${state.listSort === k ? "on" : ""}" data-s="${k}">${l}</button>`).join("")}
      </div>
      <div data-items>${items.length ? "" : `<p class="center muted">Keine Einträge.</p>`}</div>`;
    const box = main.querySelector("[data-items]");
    box.innerHTML = items.slice(0, 400).map(listCard).join("");
    main.querySelectorAll("[data-f]").forEach((b) => (b.onclick = () => { state.listFilter = b.dataset.f; renderList(); }));
    main.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => { state.listSort = b.dataset.s; renderList(); }));
    const inp = main.querySelector("[data-q]");
    inp.oninput = () => {
      state.listQuery = inp.value;
      const pos = inp.selectionStart;
      renderList();
      const ni = main.querySelector("[data-q]"); ni.focus(); ni.setSelectionRange(pos, pos);
    };
  }

  function listCard(s) {
    const pct = s.totalEps ? Math.round((100 * s.seenEps) / s.totalEps) : null;
    const al = db.al[s.slug];
    const badges = [
      s.watchlist && `<span class="badge wl">Watchlist</span>`,
      s.subscribed && `<span class="badge ab">Abonniert</span>`,
      (s.history || s.seenEps > 0) && `<span class="badge seen">Gesehen</span>`,
      ...(s.genresAW || (al && al.genres) || []).slice(0, 3).map((g) => `<span class="badge">${esc(g)}</span>`),
    ].filter(Boolean).join("");
    const prog = pct !== null ? `<div class="sub">${s.seenEps}/${s.totalEps} Folgen · ${pct}%</div><div class="bar"><i style="width:${pct}%"></i></div>`
      : s.historyEps ? `<div class="sub">${s.historyEps} Folge${s.historyEps > 1 ? "n" : ""} im Verlauf</div>` : "";
    const last = s.lastWatched ? `<div class="sub">Zuletzt: ${new Date(s.lastWatched).toLocaleDateString("de-DE")}</div>` : "";
    return `<div class="card">${coverHtml(s.cover)}<div class="body"><div class="title">${esc(s.title)}</div>
      <div class="badges">${badges}</div>${prog}${last}
      <div class="actions"><a class="go" href="${awLink(s.slug)}">Öffnen</a></div></div></div>`;
  }

  // ---------- Tab: Themen-Suche ----------
  const QUICK = ["Isekai", "Romantik", "Zeitreise", "Rache", "Psycho", "Dämonen", "Sport", "Gemütlich", "Overpowered", "Horror", "Schule Romantik", "Death Game", "Mecha", "Krimi"];
  function renderSearch() {
    const st = state.search;
    main.innerHTML = `
      <form data-form class="row" style="flex-wrap:nowrap">
        <input type="search" placeholder="Anime oder Thema, z.B. „Zeitreise“, „isekai rache“" value="${esc(st.q)}" data-q enterkeyhint="search">
        <button class="btn" type="submit">Los</button>
      </form>
      <div class="chips" style="margin-top:10px">${QUICK.map((k) => `<button class="chip" data-k="${esc(k)}">${esc(k)}</button>`).join("")}</div>
      <label class="switch"><span>Nur Anime, die es auf AniWorld gibt</span><input type="checkbox" data-only ${st.onlyAW ? "checked" : ""}></label>
      <div data-out></div>`;
    const form = main.querySelector("[data-form]");
    const inp = main.querySelector("[data-q]");
    form.onsubmit = (e) => { e.preventDefault(); doSearch(inp.value); };
    main.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => { inp.value = b.dataset.k; doSearch(b.dataset.k); }));
    main.querySelector("[data-only]").onchange = (e) => { st.onlyAW = e.target.checked; drawSearchResults(); };
    drawSearchResults();
  }

  async function doSearch(q) {
    q = q.trim();
    if (!q || state.search.busy) return;
    const st = state.search;
    st.q = q; st.busy = true; st.err = null; st.status = "Suche…";
    drawSearchResults();
    try {
      st.res = await themeSearch(q, (m) => { st.status = m; drawSearchResults(); });
    } catch (e) {
      st.err = e instanceof NotLoggedIn ? "Bitte zuerst auf AniWorld einloggen." : e.message;
    }
    st.busy = false;
    if (state.tab === "search") drawSearchResults();
  }

  function drawSearchResults() {
    const out = main.querySelector("[data-out]");
    if (!out || state.tab !== "search") return;
    const st = state.search;
    if (st.busy) { out.innerHTML = `<p class="center"><span class="spinner"></span>${esc(st.status || "Suche…")}</p>`; return; }
    if (st.err) { out.innerHTML = `<p class="center" style="color:#ff9db5">${esc(st.err)}</p>`; return; }
    if (!st.res) { out.innerHTML = `<p class="center muted"><b style="color:#fff">Anime-Suche</b><br>Gib ein Thema ein (z.B. „Zeitreise Romantik“, „Rache“, „gemütlich“)<br>oder einen Titel – auf Deutsch oder Englisch.<br>Oder tipp oben auf einen Vorschlag.</p>`; return; }
    const { intent, mode, results, direct } = st.res;
    const filterAW = st.onlyAW && catAvailable();
    const shown = filterAW ? results.filter((r) => r.slug) : results;
    let html = "";
    if (mode === "Thema") {
      html += `<div class="intent">Erkannt: ${[...intent.genres, ...intent.tags].map((x) => `<b>${esc(x)}</b>`).join(" + ")}
        ${intent.rest ? ` · nicht verstanden: „${esc(intent.rest)}“` : ""}</div>`;
    } else {
      html += `<div class="intent">Kein Thema erkannt – suche nach Titel.</div>`;
    }
    if (direct.length) {
      html += `<h2>Titel auf AniWorld</h2>` + direct.map((it) => `<div class="actions" style="margin:0 0 6px"><a class="go" href="${awLink(it.slug)}">${esc(it.title)}</a></div>`).join("");
    }
    html += `<h2>${shown.length} Treffer${filterAW && results.length !== shown.length ? ` <span class="muted">(${results.length - shown.length} nicht auf AniWorld ausgeblendet)</span>` : ""}</h2>`;
    html += shown.map((r) => mediaCard(r.media, { slug: r.slug, watched: r.watched, onWatchlist: r.onWatchlist })).join("") ||
      `<p class="center muted">Nichts gefunden. Versuch andere Begriffe oder schalte den AniWorld-Filter aus.</p>`;
    out.innerHTML = html;
    wireMediaCards(out);
  }

  function mediaCard(m, o) {
    const t = m.title.english || m.title.romaji;
    const alt = m.title.english && m.title.romaji && m.title.romaji !== m.title.english ? m.title.romaji : "";
    const info = [m.format && m.format.replace("_", " "), m.year, m.eps && `${m.eps} Folgen`].filter(Boolean).join(" · ");
    const badges = [
      m.score && `<span class="badge score">★ ${m.score}%</span>`,
      o.watched && `<span class="badge seen">Schon gesehen</span>`,
      o.onWatchlist && `<span class="badge wl">Auf Watchlist</span>`,
      !o.slug && catAvailable() && `<span class="badge na">Nicht auf AniWorld</span>`,
      ...m.genres.slice(0, 3).map((g) => `<span class="badge">${esc(g)}</span>`),
    ].filter(Boolean).join("");
    return `<div class="card">${coverHtml(m.cover, m.color)}<div class="body">
      <div class="title">${esc(t)}</div>${alt ? `<div class="sub">${esc(alt)}</div>` : ""}
      <div class="sub">${esc(info)}</div><div class="badges">${badges}</div>
      ${o.because ? `<div class="because">Weil du ${o.because.map((b) => `„${esc(b)}“`).join(", ")} gesehen hast</div>` : ""}
      ${m.desc ? `<div class="desc" data-desc>${esc(m.desc)}</div>` : ""}
      <div class="actions">
        ${o.slug ? `<a class="go" href="${awLink(o.slug)}">Auf AniWorld ansehen</a>` : catAvailable() ? "" : `<a class="go" href="${ORIGIN}/search?q=${encodeURIComponent(m.title.romaji || m.title.english || "")}">Auf AniWorld suchen</a>`}
        ${m.url ? `<a href="${esc(m.url)}" target="_blank" rel="noopener">AniList</a>` : ""}
      </div></div></div>`;
  }
  function wireMediaCards(el) {
    el.querySelectorAll("[data-desc]").forEach((d) => (d.onclick = () => d.classList.toggle("open")));
  }

  // ---------- Tab: Vorschläge ----------
  function renderRecs() {
    const st = state.recs;
    const watchedCount = Object.values(db.series).filter(isWatched).length;
    main.innerHTML = `
      ${!db.fullScan || !db.fullScan.done ? `<div class="login-box" style="background:#1d1f33;border-color:#3a3d66"><p style="margin:0">💡 Für bessere Vorschläge: Im Tab <b>Sync</b> auf <b>„Alle gesehenen Anime finden“</b> tippen. Dann kennt die App alles, was du geschaut hast – nicht nur deine Watchlist.</p></div>` : ""}
      <p class="muted" style="margin:2px 2px 10px">Basierend auf <b style="color:#fff">${watchedCount}</b> gesehenen/abonnierten Anime.
        Für jeden holt das Tool Genres, Tags und Community-Empfehlungen von AniList und gewichtet sie nach deinem Geschmack.</p>
      <label class="switch"><span>Nur Anime, die es auf AniWorld gibt</span><input type="checkbox" data-only ${db.settings.onlyAvailable ? "checked" : ""}></label>
      <label class="switch"><span>Anime von meiner Watchlist ausblenden</span><input type="checkbox" data-hidewl ${db.settings.hideWatchlist ? "checked" : ""}></label>
      <div style="margin:12px 0"><button class="btn full" data-run ${st.busy ? "disabled" : ""}>${st.list ? "Neu berechnen" : "Vorschläge berechnen"}</button></div>
      <div data-out></div>`;
    main.querySelector("[data-run]").onclick = runRecs;
    main.querySelector("[data-only]").onchange = (e) => { db.settings.onlyAvailable = e.target.checked; save(); drawRecs(); };
    main.querySelector("[data-hidewl]").onchange = (e) => { db.settings.hideWatchlist = e.target.checked; save(); if (st.list) runRecs(); };
    drawRecs();
  }

  async function runRecs() {
    const st = state.recs;
    if (st.busy) return;
    st.busy = true; st.err = null; st.status = "Starte…"; st.shown = 30;
    if (state.tab === "recs") renderRecs();
    try {
      st.list = await buildRecommendations((m) => { st.status = m; drawRecs(); });
    } catch (e) {
      st.err = e instanceof NotLoggedIn ? "Bitte zuerst auf AniWorld einloggen." : e.message;
    }
    st.busy = false;
    if (state.tab === "recs") renderRecs();
  }

  function drawRecs() {
    const out = main.querySelector("[data-out]");
    if (!out || state.tab !== "recs") return;
    const st = state.recs;
    if (st.busy) { out.innerHTML = `<p class="center"><span class="spinner"></span>${esc(st.status)}</p><p class="center muted" style="padding-top:0">Beim ersten Mal kann das 1–2 Minuten dauern (AniList-Limit). Danach geht's schneller.</p>`; return; }
    if (st.err) { out.innerHTML = `<p class="center" style="color:#ff9db5">${esc(st.err)}</p>`; return; }
    if (!st.list) { out.innerHTML = ""; return; }
    const list = db.settings.onlyAvailable && catAvailable() ? st.list.filter((e) => e.slug) : st.list;
    out.innerHTML = list.slice(0, st.shown).map((e) => mediaCard(e.media, { slug: e.slug, because: e.because.slice(0, 2) })).join("") +
      (list.length > st.shown ? `<button class="btn sec full" data-more>Mehr anzeigen (${list.length - st.shown})</button>` : "") +
      (!list.length ? `<p class="center muted">Keine Vorschläge – synchronisiere mehr gesehene Anime oder schalte den AniWorld-Filter aus.</p>` : "");
    const more = out.querySelector("[data-more]");
    if (more) more.onclick = () => { st.shown += 30; drawRecs(); };
    wireMediaCards(out);
  }

  // ---------- Tab: Sync ----------
  function renderSync() {
    const st = state.sync;
    const all = Object.values(db.series);
    main.innerHTML = `
      ${db.lastSync ? "" : `<div class="login-box" style="background:#1d1f33;border-color:#3a3d66"><p><b>So funktioniert's:</b></p>
        <p style="margin:0">📋 <b>Watchlist</b> – deine Watchlist, Abos und was du gesehen hast<br>
        🔍 <b>Suche</b> – Anime nach Thema oder Titel finden<br>
        ✨ <b>Vorschläge</b> – passende Anime zu dem, was du geguckt hast<br><br>
        Tipp zuerst unten auf <b>„Account synchronisieren“</b>, damit die App deine Daten von AniWorld lädt.</p></div>`}
      <div class="stats">
        <div class="stat"><b>${all.filter((s) => s.watchlist).length}</b><span>Watchlist</span></div>
        <div class="stat"><b>${all.filter(isSeen).length}</b><span>Gesehen</span></div>
        <div class="stat"><b>${all.filter((s) => s.subscribed).length}</b><span>Abonniert</span></div>
      </div>
      <p class="muted" style="margin:4px 2px 12px">Letzter Sync: ${db.lastSync ? new Date(db.lastSync).toLocaleString("de-DE") : "noch nie"}.
        Du musst auf AniWorld eingeloggt sein.</p>
      ${!isLoggedInHere() || st.needLogin ? `<div class="login-box"><p><b>Du bist auf AniWorld nicht eingeloggt.</b><br>
        Logge dich einmal ein, dann kann der Companion deine Watchlist und deinen Verlauf lesen.</p>
        <button class="btn full" data-login>Jetzt bei AniWorld einloggen</button></div>` : ""}
      <button class="btn full" data-sync ${st.busy ? "disabled" : ""}>Account synchronisieren</button>
      <p class="muted" style="margin:8px 2px">Liest Watchlist, Abos und Verlauf. Dauert meist nur Sekunden.</p>
      <h2>Gesehene Folgen</h2>
      <button class="btn full" data-fullscan ${st.busy ? "disabled" : ""}>${db.fullScan && !db.fullScan.done ? "Komplett-Scan fortsetzen" : db.fullScan ? "Komplett-Scan wiederholen" : "Alle gesehenen Anime finden"}</button>
      <p class="muted" style="margin:8px 2px 4px">Geht alle Serien auf AniWorld durch und findet jede, bei der du Folgen geschaut hast (die Haken auf AniWorld).
        Das macht die Vorschläge viel besser. Dauert beim ersten Mal ca. 10–20 Minuten – lass die App dabei offen. Du kannst jederzeit stoppen und später weitermachen.</p>
      <p class="muted" style="margin:0 2px 10px" data-fsprog>${esc(fullScanStatus())}</p>
      <div class="seg">
        <button class="btn sec" data-scan ${st.busy ? "disabled" : ""}>Nur Listen scannen</button>
        <button class="btn sec" data-stop ${st.busy ? "" : "disabled"}>Stopp</button>
      </div>
      <p class="muted" style="margin:4px 2px 12px">„Nur Listen scannen“ zählt die Folgen nur bei Serien aus Watchlist, Abos und Verlauf – schneller.
        Seiten, die du normal öffnest, werden außerdem automatisch mitgelesen.</p>
      ${st.log.length ? `<div class="log" data-log>${esc(st.log.slice(-200).join("\n"))}</div>` : ""}
      <h2>Schutz</h2>
      <label class="switch"><span>Werbung &amp; Klick-Fallen entfernen</span><input type="checkbox" data-sh="shieldAds" ${db.settings.shieldAds !== false ? "checked" : ""}></label>
      <label class="switch"><span>Pop-ups &amp; Weiterleitungen auf fremde Seiten blocken</span><input type="checkbox" data-sh="shieldRedirects" ${db.settings.shieldRedirects !== false ? "checked" : ""}></label>
      <p class="muted" style="margin:8px 2px 4px">Auf dieser Seite blockiert: ${shield.popups} Pop-ups · ${shield.redirects} Weiterleitungen · ${shield.ads} Werbeelemente${nativeApp() ? ` · ${window.AWCNative.blockedCount()} Werbe-Anfragen (App, auch im Player)` : ""}.</p>
      ${nativeApp() ? "" : `<p class="muted" style="font-size:12px;margin:0 2px">Werbung <i>im Video-Player</i> (VOE usw.) kann ein Script nicht entfernen – das schafft nur die Android-App oder ein echter Werbeblocker.</p>`}
      <h2>Daten</h2>
      <div class="seg">
        <button class="btn sec" data-export>Export (JSON)</button>
        <button class="btn sec" data-recat>Katalog neu laden</button>
      </div>
      <button class="btn danger full" data-reset style="margin-top:8px">Alle Daten löschen</button>
      <p class="muted" style="font-size:12px;margin-top:14px">Alles bleibt lokal in deinem Browser. Für Themen & Vorschläge werden nur Anime-Titel an AniList gesendet.</p>`;
    const logEl = main.querySelector("[data-log]");
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
    main.querySelector("[data-sync]").onclick = async () => {
      const ok = await runSyncTask(async (log) => { await syncLists(log); await loadCatalogue(log, false); });
      // Nach dem Sync direkt die Watchlist zeigen
      if (ok && state.tab === "sync" && Object.keys(db.series).length) setTimeout(() => { state.tab = "list"; render(); }, 900);
    };
    main.querySelector("[data-scan]").onclick = () => runSyncTask(async (log) => {
      if (!Object.keys(db.series).length) await syncLists(log);
      await scanProgress(log, () => state.sync.stop);
    });
    main.querySelector("[data-stop]").onclick = () => { st.stop = true; };
    main.querySelector("[data-fullscan]").onclick = () => runSyncTask(async (log) => {
      if (db.fullScan && db.fullScan.done) db.fullScan = { checked: {}, done: 0 }; // wiederholen = von vorne
      if (!db.lastSync) await syncLists(log);
      await fullScan(log, () => state.sync.stop);
    });
    main.querySelector("[data-recat]").onclick = () => runSyncTask((log) => loadCatalogue(log, true));
    main.querySelector("[data-export]").onclick = exportData;
    const lb = main.querySelector("[data-login]");
    if (lb) lb.onclick = () => { closePanel(); location.href = ORIGIN + "/login"; };
    main.querySelectorAll("[data-sh]").forEach((c) => (c.onchange = () => {
      db.settings[c.dataset.sh] = c.checked; save(); shield.reapply && shield.reapply();
      if (c.dataset.sh === "shieldAds" && nativeApp()) window.AWCNative.setAdblock(c.checked); // Werbeblocker der App mitschalten
    }));
    main.querySelector("[data-reset]").onclick = () => {
      if (!confirm("Wirklich alle gespeicherten Companion-Daten löschen? (Dein AniWorld-Account bleibt unverändert.)")) return;
      for (const k of Object.keys(db)) delete db[k];
      Object.assign(db, { series: {}, lastSync: 0, historyAvailable: null, catalogue: null, al: {}, tags: null, settings: { onlyAvailable: true, hideWatchlist: true, maxSeeds: 60, shieldAds: true, shieldRedirects: true } });
      catIndex = null; state.recs.list = null; state.search.res = null; st.log = [];
      save(); render();
    };
  }

  async function runSyncTask(fn) {
    const st = state.sync;
    if (st.busy) return;
    st.busy = true; st.stop = false; st.needLogin = false;
    let ok = false;
    const awake = (on) => { try { if (nativeApp() && typeof window.AWCNative.keepAwake === "function") window.AWCNative.keepAwake(on); } catch (e) { /* egal */ } };
    awake(true);
    st.log.push(`— ${new Date().toLocaleTimeString("de-DE")} —`);
    const log = (m) => {
      st.log.push(m);
      const el = main.querySelector("[data-log]");
      if (state.tab === "sync") { if (el) { el.textContent = st.log.slice(-200).join("\n"); el.scrollTop = el.scrollHeight; } else renderSync(); }
    };
    renderSync();
    try {
      await fn(log);
      log("✓ Fertig.");
      state.recs.list = null;
      ok = true;
    } catch (e) {
      if (e instanceof NotLoggedIn) st.needLogin = true;
      log(e instanceof NotLoggedIn ? "✗ Nicht eingeloggt. Bitte auf AniWorld einloggen und nochmal versuchen." : "✗ Fehler: " + e.message);
    }
    st.busy = false;
    awake(false);
    if (state.tab === "sync") renderSync();
    return ok;
  }

  function isLoggedInHere() {
    return !!document.querySelector('form[action$="/logout"], a[href*="/logout"], a[href^="/user/"], a[href^="/account"]');
  }

  function nativeApp() { return !!(window.__awcApp && window.AWCNative); }

  function exportData() {
    const data = Object.values(db.series).map((s) => ({
      title: s.title, url: awLink(s.slug), watchlist: !!s.watchlist, subscribed: !!s.subscribed, watched: isSeen(s),
      seenEpisodes: s.seenEps ?? null, totalEpisodes: s.totalEps ?? null, lastWatched: s.lastWatched ? new Date(s.lastWatched).toISOString() : null,
    }));
    if (nativeApp()) { window.AWCNative.shareText("AniWorld Companion Export", JSON.stringify(data, null, 2)); return; }
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `aniworld-companion-${new Date().toISOString().slice(0, 10)}.json`;
    root.appendChild(a); a.click(); a.remove();
  }

  // Kleine Meldung unten, wenn etwas geblockt wurde – mit "Trotzdem öffnen".
  let toastEl = null, toastTimer = null;
  function showShieldToast(kind, u, raw) {
    if (!toastEl) { toastEl = document.createElement("div"); toastEl.className = "toast"; root.appendChild(toastEl); }
    const label = kind === "popups" ? "Pop-up blockiert" : "Weiterleitung blockiert";
    const hostName = /^https?:$/.test(u.protocol) ? u.hostname : u.protocol.replace(":", "") + "-Link";
    toastEl.innerHTML = `<span>🛡 ${label}: <b>${esc(hostName)}</b></span><button data-allow>Trotzdem öffnen</button>`;
    toastEl.classList.add("show");
    toastEl.querySelector("[data-allow]").onclick = () => {
      toastEl.classList.remove("show");
      if (!/^https?:$/.test(u.protocol)) return;
      shield.allowOnce = u.href;
      location.href = u.href;
    };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 4500);
  }

  // ------------------------------------------------------------------
  try { passiveRecord(); } catch (e) { console.warn("[AWC] passiveRecord", e); }
  if (location.hash === "#companion") openPanel();
  // In der App: Companion beim Start direkt öffnen (einmal pro App-Start).
  else if (window.__awcApp) {
    let opened = false;
    try { opened = sessionStorage.getItem("awc_opened") === "1"; sessionStorage.setItem("awc_opened", "1"); } catch (e) { /* egal */ }
    if (!opened) openPanel();
  }
  window.addEventListener("hashchange", () => { if (location.hash === "#companion") openPanel(); });
  document.addEventListener("awc-open", () => openPanel());
  shield.toast = showShieldToast;
  }
})();
