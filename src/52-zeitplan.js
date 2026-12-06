  /* ---------- Zeitplan: Uhrzeiten für Mahlzeiten und Wassergaben ----------
     Die Mahlzeiten liegen gleichmäßig zwischen erster und letzter Mahlzeit. Wasser kommt in die Mitte jeder Pause
     (dann ist der Magen weitgehend leer) und – wenn eine Schlafenszeit eingetragen ist – einmal zwischen letzter
     Mahlzeit und Schlafen. Die Menge je Wassergabe ergibt sich aus dem Tagesziel: Flüssigkeit am Tag minus
     Flüssigkeit der Mahlzeiten, gleichmäßig auf alle Wassergaben verteilt (auf 5 ml gerundet). */
  const ZP_DEFAULT = { erste: "07:00", letzte: "17:30", schlaf: "20:00" };
  function parseHM(v) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(v == null ? "" : v));
    if (!m) return null;
    const h = +m[1], mi = +m[2];
    return (h < 24 && mi < 60) ? h * 60 + mi : null;
  }
  function fmtHM(min) { min = ((Math.round(min) % 1440) + 1440) % 1440; return Math.floor(min / 60) + ":" + String(min % 60).padStart(2, "0"); }
  function fmtDauer(min) { min = Math.round(min); const h = Math.floor(min / 60), m = min % 60; return h ? h + " h" + (m ? " " + m + " min" : "") : m + " min"; }
  // Kurzform für knappe Zeilen: „2:38 h“, volle Stunden „3 h“, unter einer Stunde „45 min“
  function fmtAbstand(min) { min = Math.round(min); const h = Math.floor(min / 60), m = min % 60; return h ? h + (m ? ":" + String(m).padStart(2, "0") : "") + " h" : m + " min"; }
  const round5 = (m) => Math.round(m / 5) * 5;
  // Sondierdauer einer Mahlzeit: langsam, etwa 5 ml pro Minute (fettreiche Kost dehnt den Magen sonst auf einmal),
  // auf 5 Minuten gerundet, mindestens 10 Minuten. Wasser darf schneller gehen: etwa 15 ml pro Minute, mindestens 5 Minuten.
  const SONDIER_ML_MIN = 5, WASSER_ML_MIN = 15;
  function sondierMin(vol) { return Math.max(10, round5(vol / SONDIER_ML_MIN)); }
  function wasserMin(vol) { return Math.max(5, round5(vol / WASSER_ML_MIN)); }
  // Eingestellte Uhrzeiten (leer = Vorgabe; Schlafen darf leer sein = keine Abendgabe).
  function zeitSettings() {
    const s = state.settings;
    const erste = parseHM(s.zpErste) != null ? s.zpErste : ZP_DEFAULT.erste;
    const letzte = parseHM(s.zpLetzte) != null ? s.zpLetzte : ZP_DEFAULT.letzte;
    const schlaf = s.zpSchlaf == null ? ZP_DEFAULT.schlaf : (parseHM(s.zpSchlaf) != null ? s.zpSchlaf : "");
    return { erste, letzte, schlaf };
  }
  function zeitTimes(d) {
    const z = zeitSettings(), n = d.mahl;
    const erste = parseHM(z.erste);
    let letzte = parseHM(z.letzte), bad = false;
    if (n > 1 && letzte <= erste) { bad = true; letzte = erste + (n - 1) * 180; }
    const step = n > 1 ? (letzte - erste) / (n - 1) : 0;
    const meals = []; for (let i = 0; i < n; i++) meals.push(i === n - 1 && n > 1 ? letzte : round5(erste + i * step));
    const gifts = [];
    for (let i = 0; i < n - 1; i++) gifts.push({ t: round5((meals[i] + meals[i + 1]) / 2), kind: "pause", after: i });
    let schlaf = parseHM(z.schlaf); const last = meals[n - 1];
    if (schlaf != null && schlaf < erste) schlaf += 1440;          // Schlafen nach Mitternacht (z. B. 0:30)
    const schlafBad = schlaf != null && schlaf <= last;            // Schlafen vor/zur letzten Mahlzeit → Hinweis
    if (schlaf != null && schlaf - last >= 45) gifts.push({ t: round5(last + (schlaf - last) / 2), kind: "abend", after: n - 1 });
    return { meals, gifts, schlaf: schlaf != null && schlaf > last ? schlaf : null, schlafBad, interval: n > 1 ? step : null, bad, z };
  }
  // Wassergaben für eine Tagesmenge aus den Mahlzeiten (Summe der Flüssigkeit aller Mahlzeiten).
  function waterPlan(d, mealFluidSum, times) {
    const rest = d.fluidDay - mealFluidSum;
    const nG = times.gifts.length;
    const per = (d.fluidDay > 0 && rest > 10 && nG > 0) ? Math.max(10, Math.round(rest / nG / 5) * 5) : 0;
    return { rest, per, n: per > 0 ? nG : 0, total: mealFluidSum + per * (per > 0 ? nG : 0),
      over: d.maxMahlMl > 0 && per > d.maxMahlMl };
  }
  /* ---------- Wassergaben im Tagesverlauf ----------
     Die Restflüssigkeit wird ausgleichend auf die Gaben verteilt (giftSpread: nach einer Mahlzeit mit viel Flüssigkeit
     weniger, nach einer mit wenig mehr; bei gleichen Mahlzeiten gleichmäßig). Im Lauf des Tages gilt außerdem:
     · Ist die Uhrzeit einer Gabe vorbei (15 Minuten, wie die Hinterlegung „als Nächstes“), wird ihre Menge festgehalten –
       ein später geänderter Plan verteilt nur noch den Rest auf die offenen Gaben.
     · Jede Gabe kann eine eigene Menge bekommen (Tipp auf die Zeile); auch dann passt sich der Rest an.
     · „Neu aufteilen“ verwirft alles Festgehaltene und verteilt wieder nach der Vorgabe auf alle Gaben.
     Gemerkt in settings.giftLog = { day, sig, ml: [ml|null …], own: [bool …] } – gilt nur für den heutigen Tag und die
     heutigen Uhrzeiten (sig) und wird als Einstellung zwischen den Geräten abgeglichen. */
  const GIFT_DONE_MIN = 15;
  // Uhrzeit in Minuten seit Mitternacht (window.__planNowMin stellt die Uhr für Tests)
  function planNowMin() { const o = window.__planNowMin; if (typeof o === "number") return o; const n = new Date(); return n.getHours() * 60 + n.getMinutes(); }
  // Ist am Abend alles vorbei (letzte Mahlzeit und letzte Gabe), zeigt der Tagesplan schon den nächsten Tag – wie die
  // Hinterlegung „als Nächstes“, die dann wieder oben steht. Der Plan-Tag ist dann morgen: nichts gilt als vergangen,
  // und was man jetzt einstellt, gilt für morgen.
  function planDayOver(times) {
    const now = planNowMin();
    return !times.meals.some(t => t + PLAN_NOW_MIN > now) && !times.gifts.some(g => g.t + GIFT_DONE_MIN > now);
  }
  function planDay(times) {
    const t = new Date(); if (planDayOver(times)) t.setDate(t.getDate() + 1);
    return t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-" + String(t.getDate()).padStart(2, "0");
  }
  const giftPast = (times) => { const now = planNowMin(), over = planDayOver(times); return times.gifts.map(g => !over && g.t + GIFT_DONE_MIN <= now); };
  // Stand, mit dem der Tagesplan zuletzt gezeichnet wurde (Plan-Tag und vergangene Gaben) – ändert er sich, neu zeichnen
  const giftStateSig = (times) => planDay(times) + "|" + giftPast(times).map(x => x ? 1 : 0).join("");
  const giftSig = (times) => times.gifts.map(g => g.t).join(",");
  function giftLog(times) {
    const g = state.settings.giftLog, ok = isObj(g) && g.day === planDay(times) && g.sig === giftSig(times) && Array.isArray(g.ml);
    const ml = [], own = [];
    times.gifts.forEach((_, k) => {
      const v = ok ? g.ml[k] : null, good = typeof v === "number" && isFinite(v) && v >= 0 && v <= 2000;
      ml.push(good ? v : null); own.push(!!(good && Array.isArray(g.own) && g.own[k]));
    });
    return { ml, own };
  }
  function giftLogSave(times, ml, own) {
    if (!ml.some(v => v != null)) delete state.settings.giftLog;
    else state.settings.giftLog = { day: planDay(times), sig: giftSig(times), ml, own: own.map(Boolean) };
  }
  // Verteilt `rest` ml auf die Gaben `idx` – ausgleichend: nach einer Mahlzeit mit viel Flüssigkeit ist die Gabe kleiner,
  // nach einer mit wenig größer, sodass Mahlzeit + Gabe danach über den Tag etwa gleich viel ergeben (die Summe bleibt).
  // Die Gabe vor dem Schlafen bekommt dabei nie mehr als den Durchschnitt (nichts Zusätzliches vor dem Hinlegen);
  // was dort wegfällt, verteilt sich auf die anderen. Gerundet auf 5 ml, mindestens 10 ml.
  function giftSpread(d, rest, idx, times, dm) {
    const out = {}; idx.forEach(k => { out[k] = 0; });
    if (!(d.fluidDay > 0) || !(rest > 10) || !idx.length) return out;
    const fl = (k) => { const m = dm && dm.meals[times.gifts[k].after]; return m ? num(m.fluid) : 0; };
    const base = rest / idx.length, avg = idx.reduce((a, k) => a + fl(k), 0) / idx.length;
    const raw = {}; idx.forEach(k => { raw[k] = base + (avg - fl(k)); });
    // Abendgabe begrenzen, Negatives auf 0 – der Unterschied geht jeweils gleichmäßig an die übrigen Gaben
    const lock = {};
    for (let pass = 0; pass < idx.length; pass++) {
      let moved = 0, hit = false;
      idx.forEach(k => {
        if (lock[k]) return;
        const cap = times.gifts[k].kind === "abend" && idx.length > 1 ? base : Infinity;
        if (raw[k] > cap + 1e-9) { moved += raw[k] - cap; raw[k] = cap; lock[k] = true; hit = true; }
        else if (raw[k] < 0) { moved += raw[k]; raw[k] = 0; lock[k] = true; hit = true; }
      });
      const free = idx.filter(k => !lock[k]);
      if (!hit || !free.length) break;
      free.forEach(k => { raw[k] += moved / free.length; });
    }
    idx.forEach(k => { out[k] = raw[k] < 5 ? 0 : Math.max(10, Math.round(raw[k] / 5) * 5); });
    return out;
  }
  // Mengen aller Gaben des Tages: festgehaltene und eigene bleiben, der Rest verteilt sich (ausgleichend) auf die offenen.
  function giftPlan(d, wp, times, dm) {
    const log = giftLog(times), all = times.gifts.map((_, k) => k);
    const fixed = log.ml.map(v => v != null), any = fixed.some(Boolean);
    // Vorgabe ohne Festgehaltenes – weicht nichts davon ab, gilt sie unverändert (kein Springen durch die 5-ml-Rundung)
    const planMap = giftSpread(d, wp.rest, all, times, dm), plan = all.map(k => planMap[k]);
    const same = log.ml.every((v, k) => v == null || Math.abs(v - plan[k]) < 0.5);
    const fixedSum = log.ml.reduce((a, v) => a + (v || 0), 0), openIdx = all.filter(k => !fixed[k]);
    const openMap = same ? planMap : giftSpread(d, wp.rest - fixedSum, openIdx, times, dm);
    const ml = log.ml.map((v, k) => v != null ? v : openMap[k]), sum = ml.reduce((a, v) => a + v, 0);
    const pos = ml.filter(v => v > 0);
    return { ml, plan, fixed, own: log.own, past: giftPast(times), open: openIdx.length, sum, any, total: (wp.total - wp.per * wp.n) + sum,
      uneven: any && ml.some((v, k) => Math.abs(v - plan[k]) > 0.5),  // weicht von der Vorgabe ab → „Neu aufteilen“ anbieten
      equal: pos.length === ml.length && pos.every(v => v === pos[0]), n: pos.length,
      max: ml.reduce((a, v) => Math.max(a, v), 0), over: d.maxMahlMl > 0 && ml.some(v => v > d.maxMahlMl) };
  }
  function giftPlanNow(d) { const times = zeitTimes(d), dm = dayMeals(d), wp = waterPlan(d, dm.sum, times); return { times, dm, wp, gp: giftPlan(d, wp, times, dm) }; }
  // Vergangene Gaben festhalten; true, wenn dabei etwas neu festgehalten wurde.
  function giftLogFreeze(d) {
    if (!(d.fluidDay > 0)) return false;
    const x = giftPlanNow(d), gp = x.gp, ml = gp.fixed.map((f, k) => f ? gp.ml[k] : null);
    let ch = false;
    x.times.gifts.forEach((g, k) => { if (!gp.fixed[k] && gp.past[k]) { ml[k] = gp.ml[k]; ch = true; } });
    if (ch) { giftLogSave(x.times, ml, gp.own); save(); }
    return ch;
  }
  // Eigene Menge einer Gabe setzen (v = ml) oder zurück in die Verteilung geben (v = null).
  function giftSet(d, k, v) {
    const x = giftPlanNow(d), gp = x.gp, ml = gp.fixed.map((f, i) => f ? gp.ml[i] : null), own = gp.own.slice();
    if (!(k >= 0 && k < ml.length)) return;
    if (v == null) { ml[k] = null; own[k] = false; } else { ml[k] = Math.max(0, Math.min(2000, Math.round(v))); own[k] = true; }
    giftLogSave(x.times, ml, own); save();
  }
  function giftReset() { delete state.settings.giftLog; save(); }
  let giftEdit = null; // Index der Gabe, deren Menge gerade bearbeitet wird

  // Durchschnittliche Flüssigkeit einer Mahlzeit über alle Rezepte – Schätzung für noch offene Plätze im Tagesplan.
  let avgFluidMemo = { key: null, v: 0, vol: 0 };
  function avgMealFluid(d) {
    const key = JSON.stringify([state.settings, state.water, state.waterK, state.portion, (state.savedRecipes || []).length]);
    if (avgFluidMemo.key === key) return avgFluidMemo;
    let sum = 0, vol = 0, n = 0;
    allRecipes().forEach(rec => {
      if (state.settings.hideKeto && rec.ketocal) return;
      if (state.settings.onlyKeto && !state.settings.hideKeto && !rec.ketocal) return;
      const mv = computeMealView(rec, d, null); if (!mv.res.ok) return;
      sum += mv.fluid; vol += volumeMl(mv.res.items); n++;
    });
    avgFluidMemo = { key, v: n ? sum / n : 0, vol: n ? vol / n : 0 };
    return avgFluidMemo;
  }
  // Mahlzeiten des Tages: gewähltes Rezept oder Schätzung, dazu Flüssigkeit und Volumen.
  function dayMeals(d) {
    ensureDayPlan(d);
    // Ein geplantes Rezept, das die Verordnung nicht (mehr) erreicht (z. B. nach Änderung des Verhältnisses),
    // zählt wie eine offene Mahlzeit und wird markiert – seine unangepassten Gramm dürfen nicht gefüttert werden.
    const bad = [];
    const list = state.dayPlan.map((sl, i) => {
      const rec = recipeByKey(sl && sl.key); if (!rec) return null;
      const f = mealFacts(rec, d, sl); if (!f.res.ok) { bad[i] = rec; return null; }
      return { rec, f, fluid: f.fluid, vol: volumeMl(f.res.items) };
    });
    const known = list.filter(Boolean);
    const est = known.length ? { v: known.reduce((a, x) => a + x.fluid, 0) / known.length, vol: known.reduce((a, x) => a + x.vol, 0) / known.length } : avgMealFluid(d);
    const meals = list.map((x, i) => x || { rec: null, f: null, fluid: est.v, vol: est.vol, est: true, bad: bad[i] || null });
    return { meals, sum: meals.reduce((a, x) => a + x.fluid, 0), known: known.length };
  }
  // Kurzfassung der Wassergaben (Kopfzeile, Vorgaben): „4 × 130 ml“.
  function waterGiftsText(d) {
    const times = zeitTimes(d), dm = dayMeals(d), wp = waterPlan(d, dm.sum, times);
    // Die Gaben gleichen die Mahlzeiten aus und sind dann nicht alle gleich groß – die Kurzfassung nennt den Durchschnitt („ca.“)
    const plan = giftSpread(d, wp.rest, times.gifts.map((_, k) => k), times, dm), vals = Object.keys(plan).map(k => plan[k]);
    return { wp, text: wp.per > 0 ? wp.n + " × " + fmt(wp.per, 0) + " ml" : "keine", est: dm.known < d.mahl || vals.some(v => v !== vals[0]) };
  }
  // Uhrzeiten-Felder sind eingeklappt („Uhrzeiten“ in der Werkzeugzeile klappt sie auf); bei ungültigen Zeiten immer offen.
  let zpEdit = false;
  // Hinweise zum Zeitplan (Abstand, Schlafen, Wassermenge) – je eine Zeile „▲ …“ unter der Zeitleiste.
  function zeitplanNotes(d, times, dm, wp, gp) {
    const notes = [];
    const lastMeal = times.meals[times.meals.length - 1];
    if (times.schlafBad) notes.push(hintLine("warn", "Schlafen liegt vor der letzten Mahlzeit – bitte die Uhrzeiten prüfen."));
    if (times.bad) notes.push(hintLine("warn", "Die letzte Mahlzeit muss nach der ersten liegen – bitte die Uhrzeiten prüfen."));
    if (times.interval != null && times.interval < 180) notes.push(hintLine("warn", "Nur " + fmtDauer(times.interval) + " Abstand – Keto-Kost braucht oft 3–4 h.", "Steht beim Öffnen noch Nahrung an, 30–60 Minuten warten."));
    if (times.schlaf != null && times.schlaf - lastMeal < 120) notes.push(hintLine("warn", "Letzte Mahlzeit nur " + fmtDauer(times.schlaf - lastMeal) + " vor dem Schlafen – 2 h einplanen.", "Sonst droht Rückfluss im Liegen."));
    if (gp ? gp.over : wp.over) notes.push(hintLine("warn", fmt(gp ? gp.max : wp.per, 0) + " ml je Wassergabe – über " + fmt(d.maxMahlMl, 0) + " ml auf einmal. Schlafenszeit eintragen oder Wasser auf mehr Gaben verteilen."));
    if (d.fluidDay > 0 && wp.rest < -10) notes.push(hintLine("info", "Die Mahlzeiten liefern schon " + fmt(-wp.rest, 0) + " ml mehr als das Tagesziel – keine Wassergaben nötig."));
    // Gaben heute ungleich (vergangene festgehalten oder eigene Menge): sagen, was gilt, und das Zurück anbieten
    if (gp && gp.any && d.fluidDay > 0) {
      const delta = gp.total - d.fluidDay;
      if (delta > 15 && wp.rest >= -10) notes.push(hintLine("info", "Heute " + fmt(delta, 0) + " ml über dem Tagesziel" + (gp.open > 0 ? " – die offenen Gaben entfallen." : ".")));
      else if (delta < -15 && gp.open === 0) notes.push(hintLine("warn", "Heute fehlen " + fmt(-delta, 0) + " ml zum Tagesziel – keine Gabe mehr offen."));
    }
    return notes.join("");
  }
  // Zeile direkt unter der Zeitleiste, sobald die Gaben ungleich sind: was gilt, und „Neu aufteilen“
  function giftNoteHtml(gp) {
    if (!(gp && gp.any && gp.uneven)) return "";
    return '<div class="hint info gift-note">Vergangene und eigene Mengen bleiben, der Rest ist auf ' + (gp.open === 1 ? "die offene Gabe" : "die " + gp.open + " offenen Gaben") +
      ' verteilt. <button type="button" class="tlink" id="gift-reset" title="Alles wieder nach der Vorgabe auf alle Gaben verteilen">Neu aufteilen</button></div>';
  }
  function zeitplanSettings(times) {
    const field = (id, label, val) => '<label class="zp-f"><span>' + label + '</span><input id="' + id + '" type="time" value="' + escapeHtml(String(val)) + '"></label>';
    return '<div class="zp-set"' + (zpEdit || times.bad ? "" : " hidden") + '>' +
      field("zp-erste", "Erste", times.z.erste) + field("zp-letzte", "Letzte", times.z.letzte) + field("zp-schlaf", "Schlafen", times.z.schlaf) + '</div>';
  }
  // Was zwischen den Mahlzeiten gegeben wird (Tagesplan, Ausdruck, Erinnerungen) – Tee nur ungesüßt (keine Kohlenhydrate)
  const GIFT_DRINK = "Wasser oder Tee (ungesüßt)";
  // Wasser- und Schlafzeilen der Zeitleiste (die Mahlzeiten-Zeilen baut renderHeute): Uhrzeit · Menge · Dauer.
  function zeitplanExtraRows(times, wp, gp) {
    const rows = [];
    // zweizeilig wie die Mahlzeiten: oben der Name, darunter grau „130 ml · ca. 10 min“ (das „ca.“ fällt in den engen
    // Stufen weg; dort steht hinter der Abendgabe auch „· Schlafen 20:00“)
    // Tipp auf die Zeile: eigene Menge für diese Gabe (der Rest passt sich an). Vergangene Gaben grau mit festgehaltener Menge.
    times.gifts.forEach((g, k) => {
      const ml = gp.ml[k], own = gp.own[k], done = gp.past[k];
      if (!(ml > 0) && !own && giftEdit !== k) return; // offene Gabe ohne Menge entfällt
      const sleep = g.kind === "abend" && times.schlaf != null ? '<span class="zp-sleep" title="Schlafen ' + fmtHM(times.schlaf) + '"> · Schlafen ' + fmtHM(times.schlaf) + '</span>' : '';
      const meta = giftEdit === k
        ? '<span class="zp-vol zp-wmeta zp-gift-edit"><input type="text" inputmode="numeric" autocomplete="off" class="amt-edit zp-gift-in" id="gift-in" aria-label="Menge in ml" value="' + fmt(ml, 0) + '"> ml ' +
          '<button type="button" class="tlink" id="gift-ok">Übernehmen</button>' + (own ? '<button type="button" class="tlink" id="gift-own-reset">Zurücksetzen</button>' : '') + '<button type="button" class="tlink" id="gift-cancel">Abbrechen</button></span>'
        : '<span class="zp-vol zp-wmeta" title="' + (done ? "festgehalten" : "etwa " + WASSER_ML_MIN + " ml pro Minute") + ' – tippen, um die Menge zu ändern">' + fmt(ml, 0) + ' ml' +
          (done ? '' : ' · <span class="ca">ca. </span>' + wasserMin(ml) + ' min') + sleep + '</span>';
      rows.push({ t: g.t, html: '<div class="zp-row water' + (done ? ' done' : '') + (own ? ' own' : '') + '"' + (giftEdit === k ? '' : ' role="button" tabindex="0"') + ' data-gift="' + k + '"><span class="zp-time">' + fmtHM(g.t) + '</span>' +
        '<span class="zp-txt"><span class="zp-wname">' + GIFT_DRINK + (g.kind === "abend" ? '<span class="zp-sub"> vor dem Schlafen</span>' : '') + '</span>' + meta + '</span>' +
        // rechts wie „tauschen“ bei den Mahlzeiten: „ändern“ bzw. bei eigener Menge „zurücksetzen“
        (giftEdit === k ? '' : own ? '<button type="button" class="tlink slot-act" data-gift-reset="' + k + '" title="Eigene Menge verwerfen – die Gabe wird wieder mitverteilt">zurücksetzen</button>'
          : '<span class="tlink slot-act gift-change" aria-hidden="true">ändern</span>') + '</div>' });
    });
    if (times.schlaf != null) rows.push({ t: times.schlaf, html: '<div class="zp-row sleep"><span class="zp-time">' + fmtHM(times.schlaf) + '</span><span class="zp-txt">Schlafen</span></div>' });
    return rows;
  }
  function bindZeitplan(box) {
    const set = (key, v) => { state.settings[key] = v; save(); renderRezepte(); };
    [["zp-erste", "zpErste"], ["zp-letzte", "zpLetzte"], ["zp-schlaf", "zpSchlaf"]].forEach(([id, key]) => {
      const el = box.querySelector("#" + id); if (!el) return;
      el.addEventListener("change", () => set(key, el.value || (key === "zpSchlaf" ? "" : null)));
    });
    const tg = box.querySelector("#zp-toggle");
    if (tg) tg.addEventListener("click", () => { zpEdit = !zpEdit; renderHeute(); });
    // Wassergaben: Tipp öffnet das Mengenfeld; Übernehmen/Enter setzt die eigene Menge, der Rest passt sich an
    const redo = () => { renderHeute(); if (typeof renderHeader === "function") renderHeader(derived()); };
    box.querySelectorAll(".zp-row.water[role=button]").forEach(r => {
      const open = () => { giftEdit = num(r.dataset.gift); renderHeute(); const inp = document.getElementById("gift-in"); if (inp) { inp.focus(); try { inp.select(); } catch (e) {} } };
      r.addEventListener("click", open);
      r.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    });
    box.querySelectorAll("[data-gift-reset]").forEach(b => b.addEventListener("click", (e) => { e.stopPropagation(); giftEdit = null; giftSet(derived(), num(b.dataset.giftReset), null); redo(); }));
    const gi = box.querySelector("#gift-in");
    if (gi) {
      const k = giftEdit, done = () => { giftEdit = null; redo(); };
      const apply = () => { const t = gi.value.trim().replace(",", "."), v = Number(t); if (t !== "" && isFinite(v) && v >= 0) giftSet(derived(), k, v); done(); };
      gi.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); apply(); } else if (e.key === "Escape") { e.preventDefault(); done(); } });
      const ok = box.querySelector("#gift-ok"); if (ok) ok.addEventListener("click", apply);
      const rs = box.querySelector("#gift-own-reset"); if (rs) rs.addEventListener("click", () => { giftSet(derived(), k, null); done(); });
      const cn = box.querySelector("#gift-cancel"); if (cn) cn.addEventListener("click", done);
    }
    const gr = document.getElementById("gift-reset");
    if (gr) gr.addEventListener("click", () => { giftEdit = null; giftReset(); redo(); });
  }
