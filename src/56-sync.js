  /* ---------- Geräte-Abgleich (freiwillig) ----------
     Gleicht Vorgaben, Tagesplan, eigene Rezepte, Favoriten und gemerkte Mengen zwischen den eigenen Geräten ab –
     über denselben Cloudflare-Dienst wie die Erinnerungen. Ende-zu-Ende verschlüsselt: Die Geräte teilen einen
     geheimen Schlüssel (AES-GCM); der Dienst kennt nur dessen SHA-256 als Adresse und speichert unlesbare Blöcke.
     Ein weiteres Gerät wird mit einem 8-stelligen Code gekoppelt (15 Minuten gültig, einmal verwendbar; der Schlüssel
     liegt dabei mit dem Code verschlüsselt beim Dienst).
     Zusammenführen: Jede Einheit (eine Einstellung, der Tagesplan, die Favoriten …) trägt den Zeitpunkt ihrer letzten
     Änderung; die jüngere gewinnt. Was nur für ein Gerät gilt (Ansicht, Filter, Erinnerungen, Editor-Entwurf), bleibt lokal.
     Schutz vor Datenverlust zwischen verschiedenen App-Versionen:
     · Einheiten, die diese Version nicht kennt (von einer neueren Version angelegt), werden unverändert aufgehoben und
       wieder mitgeschickt – nie stillschweigend weggelassen.
     · Eine Einheit, die nach einem Update neu dazukommt und hier noch leer ist, gilt nicht als Änderung – sonst würde ihr
       leerer Stand die Daten der anderen Geräte überschreiben.
     · Vor jedem Abgleich nach dem Zurückholen der App wird geprüft, ob eine neuere App-Version bereitliegt; dann wird
       zuerst neu geladen. Ein Stand mit höherem SYNC_SCHEMA wird nie überschrieben.
     · Bevor ein fremder Stand übernommen wird, legt das Gerät seinen bisherigen Stand als automatische Sicherung ab. */
  const SYNC_KEY = "ketoplaner.sync";
  const SYNC_PARTS = ["favorites", "savedRecipes", "scales", "water", "waterK", "portion", "dayPlan", "basis", "customFoods", "hiddenRecipes", "foodOverrides", "growth", "kids"];
  const SYNC_SCHEMA = 2; // erhöhen, wenn neue Einheiten dazukommen (2: Kinder)
  const SYNC_LOCAL_SETTINGS = ["grKid", "view", "filter", "sort", "onlyQuelle", "hideKeto", "onlyKeto", "detailTab", "detailNutr", "theme", "pushOn", "pushMute", "pushUrl", "pushMeals", "pushWater", "pushLead"];
  const PAIR_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let syncMeta = null, syncBusy = false, syncAgain = false, syncTimer = null, syncError = "", syncLastJson = null;

  function syncLoadMeta() {
    if (syncMeta) return syncMeta;
    try { syncMeta = JSON.parse(localStorage.getItem(SYNC_KEY) || "null"); } catch (e) { syncMeta = null; }
    return syncMeta;
  }
  function syncSaveMeta() { try { if (syncMeta) localStorage.setItem(SYNC_KEY, JSON.stringify(syncMeta)); else localStorage.removeItem(SYNC_KEY); } catch (e) {} }
  const syncOn = () => !!(syncLoadMeta() && syncMeta.key);
  function syncSupport() { return !!(window.crypto && window.crypto.subtle && window.fetch && window.TextEncoder); }

  // ---- Einheiten des Zustands ----
  function syncUnits() {
    const u = {};
    SYNC_PARTS.forEach(k => { u[k] = state[k]; });
    Object.keys(state.settings).forEach(k => { if (SYNC_LOCAL_SETTINGS.indexOf(k) === -1 && state.settings[k] !== undefined) u["s:" + k] = state.settings[k]; });
    return u;
  }
  const syncEmpty = (v) => v == null || v === "" || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
  // Übernimmt eine Einheit; false, wenn diese Version sie nicht kennt (dann wird sie aufgehoben, nicht verworfen)
  function syncApplyUnit(name, unit) {
    if (name.indexOf("s:") === 0) {
      const k = name.slice(2); if (SYNC_LOCAL_SETTINGS.indexOf(k) !== -1) return true;
      if (unit.del) delete state.settings[k]; else state.settings[k] = unit.v;
      return true;
    }
    if (SYNC_PARTS.indexOf(name) === -1) return false;
    if (!unit.del) {
      // Stand eines anderen Geräts prüfen wie ein Backup: falsche Formen verwerfen statt übernehmen
      const v = unit.v, clean = { favorites: cleanFavorites, savedRecipes: cleanSavedRecipes, dayPlan: cleanDayPlan,
        scales: cleanNumMap, water: cleanNumMap, waterK: cleanWaterK, portion: cleanNumMap, basis: (b) => isObj(b) ? b : {},
        customFoods: cleanCustomFoods, hiddenRecipes: cleanFavorites, foodOverrides: cleanFoodOverrides, growth: cleanGrowth, kids: cleanKids }[name];
      state[name] = clean ? clean(v) : v;
    }
    return true;
  }
  // Geänderte Einheiten mit Zeitstempel versehen (Vergleich mit dem zuletzt bekannten Stand)
  function syncMarkChanges(now) {
    const m = syncLoadMeta(); if (!m) return false;
    const u = syncUnits(), cur = {};
    Object.keys(u).forEach(k => { cur[k] = JSON.stringify(u[k]); });
    const prev = syncLastJson || m.last || {};
    m.ts = m.ts || {};
    let changed = false;
    Object.keys(cur).forEach(k => {
      if (prev[k] === cur[k]) return;
      // neu bekannte, noch leere Einheit (z. B. nach einem App-Update): keine Änderung – der Stand der anderen Geräte gilt
      if (!(k in prev) && /^(\[\]|\{\}|""|null)$/.test(cur[k])) return;
      m.ts[k] = now; changed = true;
    });
    Object.keys(prev).forEach(k => { if (!(k in cur)) { m.ts[k] = -now; changed = true; } }); // gelöscht: negativer Zeitstempel
    syncLastJson = cur; m.last = cur;
    if (changed) m.dirty = true;
    syncSaveMeta();
    return changed;
  }

  // ---- Krypto ----
  const b64u = (bytes) => btoa(String.fromCharCode.apply(null, Array.from(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = (s) => { const p = String(s).replace(/-/g, "+").replace(/_/g, "/"), bin = atob(p + "===".slice((p.length + 3) % 4)); return Uint8Array.from(bin, c => c.charCodeAt(0)); };
  async function sha256hex(text) {
    const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
    return Array.from(h).map(x => x.toString(16).padStart(2, "0")).join("");
  }
  async function aesKey(raw) { return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]); }
  async function sealText(key, text) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text)));
    return b64u(iv) + "." + b64u(ct);
  }
  async function openText(key, sealed) {
    const [iv, ct] = String(sealed).split(".");
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64u(iv) }, key, unb64u(ct)));
  }
  async function pairKey(code) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(code), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: new TextEncoder().encode("hamham-keto-pair"), iterations: 150000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  const syncId = (m) => sha256hex("hamham-sync:" + m.key);
  async function syncPost(path, data) {
    const r = await fetch(pushUrl() + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    let j = null; try { j = await r.json(); } catch (e) {}
    if (r.status === 404 && path.indexOf("/api/state/") === 0 && j && j.error === "not found") throw new Error("Der Dienst kennt den Abgleich noch nicht – bitte den Worker aktualisieren („Wie funktioniert das?“).");
    return { status: r.status, j: j || {} };
  }

  // ---- Abgleich ----
  // Holt den Stand vom Dienst, führt zusammen (jüngere Einheit gewinnt) und schickt den eigenen Stand, falls nötig.
  // Läuft hier noch eine ältere App-Version (iPhone: App nur aus dem Hintergrund geholt, nicht neu gestartet)?
  // Dann zuerst neu laden – sonst gleicht alter Code ab, der neuere Daten nicht kennt. Höchstens alle 5 Minuten,
  // beim Zurückholen der App immer. Ohne Netz oder ohne erkennbare Version: weiter wie bisher.
  let appCheckAt = 0;
  async function appIsCurrent(force) {
    if (!window.fetch || !document.querySelector || !window.location) return true;
    if (!force && Date.now() - appCheckAt < 5 * 60000) return true;
    appCheckAt = Date.now();
    try {
      const own = /app\.js\?v=(\w+)/.exec((document.querySelector('script[src*="app.js"]') || {}).src || ""); if (!own) return true;
      const r = await fetch(new URL("index.html", location.href).href, { cache: "no-store" });
      if (!r || !r.ok || typeof r.text !== "function") return true;
      const cur = /app\.js\?v=(\w+)/.exec(await r.text());
      if (!cur || cur[1] === own[1]) return true;
      location.reload();
      return false;
    } catch (e) { return true; }
  }
  async function syncNow(opts) {
    opts = opts || {};
    if (!syncOn() || !syncSupport() || !pushUrl()) return;
    if (syncBusy) { syncAgain = true; return; }
    if (!(await appIsCurrent(opts.resume))) return;
    if (syncBusy) { syncAgain = true; return; }
    syncBusy = true;
    const m = syncMeta;
    try {
      syncMarkChanges(Date.now());
      const id = await syncId(m), key = await aesKey(unb64u(m.key));
      for (let attempt = 0; attempt < 4; attempt++) {
        const got = await syncPost("/api/state/get", { id });
        const remoteRev = got.j.rev || 0;
        let remote = null;
        if (remoteRev > 0 && got.j.data) remote = JSON.parse(await openText(key, got.j.data));
        // Stand einer neueren App-Version: nichts übernehmen, nichts schicken – erst diese App aktualisieren
        if (remote && num(remote.schema) > SYNC_SCHEMA) {
          syncError = "ein anderes Gerät hat eine neuere App-Version – bitte diese App schließen und neu öffnen.";
          appIsCurrent(true); return;
        }
        let applied = false, needPush = !remote || m.dirty;
        // Erster Abgleich nach einem Update (neue Einheiten): alles noch einmal zusammenführen; was hier noch leer ist,
        // nimmt den Stand der anderen Geräte – auch wenn eine ältere Version dessen Zeitstempel schon notiert hatte
        const upgrade = num(m.schema || 1) < SYNC_SCHEMA;
        const ru = (remote && remote.units) || {};
        if (remote && (remoteRev !== m.rev || upgrade)) {
          // jüngere Einheit gewinnt; beim Koppeln (fresh) gewinnt immer der Stand der anderen Geräte
          const lu0 = syncUnits();
          Object.keys(ru).forEach(name => {
            const emptyHere = upgrade && name in lu0 && syncEmpty(lu0[name]) && !ru[name].del && !syncEmpty(ru[name].v);
            const rt = Math.abs(ru[name].ts || 0), lt = m.fresh || emptyHere ? -1 : Math.abs((m.ts || {})[name] || 0);
            if (rt <= lt) return;
            if (!applied) snapTake("vor dem Abgleich"); // bisherigen Stand sichern, bevor etwas übernommen wird
            if (syncApplyUnit(name, ru[name])) { m.ts[name] = ru[name].ts; applied = true; if (m.keep) delete m.keep[name]; }
            else (m.keep = m.keep || {})[name] = ru[name]; // unbekannt (neuere Version): aufheben und wieder mitschicken
          });
          const lu = syncUnits();
          Object.keys(lu).forEach(name => { if (!m.fresh && (!ru[name] || Math.abs((m.ts || {})[name] || 0) > Math.abs(ru[name].ts || 0))) needPush = true; });
          m.fresh = false;
        }
        if (applied) {
          // übernommenen Stand speichern, ohne ihn als eigene Änderung zu werten
          save(true);
          if (typeof rebuildFoodIndex === "function") rebuildFoodIndex(); // z. B. übernommene MCT-Etikettwerte sofort verwenden
          syncLastJson = null; const u = syncUnits(); m.last = {}; Object.keys(u).forEach(k => { m.last[k] = JSON.stringify(u[k]); }); syncLastJson = m.last;
          if (typeof renderRezepte === "function") renderRezepte();
        }
        m.rev = remoteRev; m.fresh = false;
        if (!needPush) { m.dirty = false; m.schema = SYNC_SCHEMA; break; }
        const units = {}, cur = syncUnits();
        // ohne Zeitstempel (nie geändert, z. B. noch leer): ältester Stand – verliert gegen jeden echten Stand
        Object.keys(cur).forEach(name => { units[name] = { ts: (m.ts || {})[name] || 1, v: cur[name] }; });
        Object.keys(m.ts || {}).forEach(name => { if (!(name in cur) && m.ts[name] < 0) units[name] = { ts: m.ts[name], del: true }; });
        Object.keys(m.keep || {}).forEach(name => { if (!(name in units)) units[name] = m.keep[name]; });
        // Nie einen leeren Stand über Daten der anderen Geräte schicken, wenn er nicht jünger ist
        Object.keys(units).forEach(name => {
          const r = ru[name]; if (!r || r.del || units[name].del) return;
          if (syncEmpty(units[name].v) && !syncEmpty(r.v) && Math.abs(units[name].ts) <= Math.abs(r.ts || 0)) units[name] = r;
        });
        const put = await syncPost("/api/state/put", { id, baseRev: remoteRev, data: await sealText(key, JSON.stringify({ v: 1, schema: SYNC_SCHEMA, units })) });
        if (put.status === 409) continue; // inzwischen neuer Stand – noch einmal holen und zusammenführen
        if (put.status !== 200) throw new Error("Dienst antwortet " + put.status);
        m.rev = put.j.rev; m.dirty = false; m.schema = SYNC_SCHEMA;
        break;
      }
      m.at = Date.now(); syncError = "";
    } catch (e) {
      syncError = errorText(e);
    } finally {
      syncSaveMeta(); syncBusy = false;
      if (typeof renderSyncCard === "function") renderSyncCard();
      if (syncAgain) { syncAgain = false; syncNow(); }
    }
  }
  // nach jeder lokalen Änderung (save) kurz warten und abgleichen
  function syncAfterSave() {
    if (!syncOn()) return;
    syncMarkChanges(Date.now());
    if (!syncMeta.dirty) return;
    clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(), 2000);
  }

  // ---- Ein-/Ausschalten und Koppeln ----
  async function syncEnable() {
    if (!syncSupport()) { showToast("Dieses Gerät kann nicht verschlüsselt abgleichen."); return; }
    const raw = crypto.getRandomValues(new Uint8Array(32));
    syncMeta = { key: b64u(raw), rev: 0, ts: {}, dirty: true }; syncLastJson = null;
    syncMarkChanges(Date.now()); syncMeta.dirty = true; syncSaveMeta();
    await syncNow(); syncStartTimer();
    showToast(syncError ? escapeHtml(syncError) : "Abgleich eingeschaltet – jetzt weitere Geräte verbinden.");
    renderSyncCard();
  }
  function randomCode() {
    // gleichverteilt: Bytes ab 248 (= 8 × 31) verwerfen, sonst kämen die ersten Zeichen etwas häufiger vor
    const out = [];
    while (out.length < 8) crypto.getRandomValues(new Uint8Array(16)).forEach(x => { if (x < 248 && out.length < 8) out.push(PAIR_ALPHABET[x % 31]); });
    return out.join("");
  }
  const fmtCode = (c) => c.slice(0, 4) + "-" + c.slice(4);
  let pairShown = null; // { code, until }
  async function syncShowCode() {
    if (!syncOn()) return;
    try {
      const code = randomCode(), id = await sha256hex("hamham-pair:" + code);
      const blob = await sealText(await pairKey(code), syncMeta.key);
      const r = await syncPost("/api/pair/put", { id, blob });
      if (r.status !== 200) throw new Error(r.j.error || "Dienst antwortet " + r.status);
      pairShown = { code, until: Date.now() + 15 * 60000 };
      syncError = "";
    } catch (e) { syncError = errorText(e); }
    renderSyncCard();
  }
  async function syncJoin(input) {
    const code = String(input || "").toUpperCase().replace(/[^A-Z0-9]/g, "").split("").filter(ch => PAIR_ALPHABET.indexOf(ch) !== -1).join(""); // Code enthält kein O, L, I, 0, 1
    if (code.length !== 8) { showToast("Bitte den 8-stelligen Code eingeben (z. B. ABCD-EFGH)."); return; }
    if (!syncSupport()) { showToast("Dieses Gerät kann nicht verschlüsselt abgleichen."); return; }
    try {
      const id = await sha256hex("hamham-pair:" + code);
      const r = await syncPost("/api/pair/get", { id });
      if (r.status === 404) throw new Error("Code unbekannt oder abgelaufen – am anderen Gerät einen neuen Code erzeugen.");
      if (r.status !== 200) throw new Error("Dienst antwortet " + r.status);
      const keyB64 = await openText(await pairKey(code), r.j.blob);
      // Beim Koppeln übernimmt dieses Gerät den gemeinsamen Stand (eigene Daten werden ersetzt)
      syncMeta = { key: keyB64, rev: 0, ts: {}, fresh: true, dirty: false }; syncLastJson = null; syncSaveMeta();
      await syncNow(); syncStartTimer();
      showToast(syncError ? escapeHtml(syncError) : "Verbunden – dieses Gerät ist jetzt abgeglichen.");
    } catch (e) { showToast(escapeHtml(errorText(e))); }
    renderSyncCard();
  }
  function syncDisable() {
    if (!confirm("Abgleich auf diesem Gerät ausschalten? Die Daten bleiben hier erhalten, werden aber nicht mehr mit den anderen Geräten abgeglichen.")) return;
    syncMeta = null; syncLastJson = null; pairShown = null; syncError = ""; syncSaveMeta();
    showToast("Abgleich auf diesem Gerät ausgeschaltet."); renderSyncCard();
  }

  // ---- Karte in den Vorgaben ----
  function renderSyncCard() {
    if (!window.document) return; // Fenster schon geschlossen (später eintreffende Antwort)
    const st = document.getElementById("sync-status"); if (!st) return;
    const on = syncOn(), m = syncMeta;
    // Grau: Zustand; Rot nur, wenn der Abgleich nicht geht (Gerät kann es nicht, Fehler beim letzten Abgleich)
    st.className = "note " + (!syncSupport() || syncError ? "warn" : on ? "tip" : "info");
    st.innerHTML = !syncSupport() ? "Dieses Gerät bzw. dieser Browser kann nicht verschlüsselt abgleichen."
      : syncError ? "Abgleich fehlgeschlagen – " + escapeHtml(syncError)
      : on ? "<strong>Eingeschaltet</strong>" + (m.at ? " · zuletzt abgeglichen " + new Date(m.at).toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit" }) : "")
      : "Ausgeschaltet – alles bleibt nur auf diesem Gerät.";
    const show = (id, v) => { const el = document.getElementById(id); if (el) el.hidden = !v; };
    show("sync-enable", !on); show("sync-join-row", !on);
    show("sync-code-btn", on); show("sync-now", on); show("sync-off", on);
    const pc = document.getElementById("sync-code");
    if (pc) {
      const valid = on && pairShown && pairShown.until > Date.now();
      pc.hidden = !valid;
      if (valid) pc.innerHTML = "Code für das andere Gerät: <strong class=\"sync-code\">" + fmtCode(pairShown.code) + "</strong><br><small>Am anderen Gerät unter Vorgaben → Erinnerungen und Daten → Geräte abgleichen → „Mit Code verbinden“ eingeben. Gültig bis " +
        new Date(pairShown.until).toLocaleTimeString("de-AT", { hour: "2-digit", minute: "2-digit" }) + ", nur einmal verwendbar.</small>";
    }
  }
  function bindSync() {
    const en = document.getElementById("sync-enable"); if (!en) return;
    en.addEventListener("click", syncEnable);
    document.getElementById("sync-join").addEventListener("click", () => syncJoin(document.getElementById("sync-join-code").value));
    document.getElementById("sync-code-btn").addEventListener("click", syncShowCode);
    document.getElementById("sync-now").addEventListener("click", () => syncNow());
    document.getElementById("sync-off").addEventListener("click", syncDisable);
    renderSyncCard();
    // Abgleich beim Start, beim Zurückkehren in die App, wenn wieder online und jede Minute (nur wenn eingeschaltet)
    document.addEventListener("visibilitychange", () => { if (!document.hidden) syncNow({ resume: true }); });
    window.addEventListener("online", () => syncNow());
    if (syncOn()) { setTimeout(() => syncNow(), 600); syncStartTimer(); }
  }
  let syncInterval = null;
  function syncStartTimer() { if (!syncInterval) syncInterval = setInterval(() => { if (!syncOn()) { clearInterval(syncInterval); syncInterval = null; } else if (!document.hidden) syncNow(); }, 60000); }
