// Regressionstests für HamHam Keto – laufen mit `npm test` (node --test + jsdom).
// Sie prüfen die Rechenkern-Invarianten und die wichtigsten Bedienpfade gegen die
// gebaute App (index.html + foods.js + recipes.js + app.js) – kein Server nötig.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const CODE = ["foods.js", "recipes.js", "app.js"].map(read).join("\n;\n");
const HTML = read("index.html");

// Startet die App in jsdom mit optionalem gespeicherten Zustand (localStorage).
function boot(stored, pre) {
  const dom = new JSDOM(HTML, { url: "http://localhost/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  window.scrollTo = () => {};
  window.confirm = () => true;
  window.alert = () => {};
  window.__asserts = [];
  window.__planNowMin = 0; // Uhr der Wassergaben auf Mitternacht: keine Gabe gilt als vergangen (Tests stellen sie selbst)
  window.console.assert = (ok, msg) => { if (!ok) window.__asserts.push(msg); };
  // Feste 700 kcal/Tag als Ausgangspunkt (der App-Standard ist „leer = Vorschlag nach Gewicht“); kcal: "" testet den Vorschlag.
  stored = stored || {}; stored.settings = Object.assign({ kcal: 700 }, stored.settings || {});
  window.localStorage.setItem("ketoplaner.v5", JSON.stringify(stored));
  if (pre) pre(window); // z. B. WebCrypto/fetch bereitstellen, bevor die App startet
  window.eval(CODE);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  return window;
}
const fire = (w, el, type) => el.dispatchEvent(new w.Event(type || "click", { bubbles: true }));
const $ = (w, id) => w.document.getElementById(id);
const shown = (w, id) => $(w, id).value || $(w, id).placeholder; // eigener Wert oder grauer Vorschlag
const tiles = (w) => [...w.document.querySelectorAll("#recipe-list .tile")];
const tileNames = (w) => tiles(w).map(t => t.querySelector(".tile-name").textContent.trim());
function openRecipe(w, name) {
  const t = tiles(w).find(x => x.querySelector(".tile-name").textContent.trim().startsWith(name));
  assert.ok(t, "Rezept-Kachel fehlt: " + name);
  fire(w, t);
  return $(w, "detail-content");
}
const ratioOf = (c) => {
  const t = c.querySelector(".ratio-pill").textContent.replace(",", ".");
  return t.startsWith("1:") ? 1 / parseFloat(t.slice(2)) : parseFloat(t.replace(":1", ""));
};
const kcalOf = (c) => parseFloat([...c.querySelectorAll(".pane[data-pane=mahlzeit] .dstat .v, .pane[data-pane=abwiegen] .dstat .v, .pane[data-pane=anpassen] .dstat .v")][0].textContent.replace(".", ""));
function kitchenRows(c) {
  const out = {};
  [...c.querySelectorAll(".ing-list.kitchen .ing-row:not(.sum)")].forEach(r => {
    out[r.querySelector(".name").textContent.replace(/⟵.*/, "").trim()] = parseFloat(r.querySelector("input").value.replace(",", "."));
  });
  return out;
}
function clickChip(w, label) {
  const b = [...w.document.querySelectorAll("#filter-bar button.chip")].find(x => x.textContent.trim() === label);
  assert.ok(b, "Filter-Chip fehlt: " + label);
  fire(w, b);
}
// Blätter der Detailansicht: „rechnen“ (alt) = Mahlzeit + Anpassen + Abwiegen (mit Tages-Check) zusammen
const rechnenText = (c) => [...c.querySelectorAll(".pane[data-pane=mahlzeit], .pane[data-pane=abwiegen], .pane[data-pane=anpassen]")].map(p => p.textContent).join("\n");
// Tag: gleiches Layout wie Mahlzeit (Statuszeile, Kacheln, Tabelle) für die Zubereitungsmenge (Standard ein Tag)
const tagStatus = (c) => c.querySelector(".pane[data-pane=abwiegen] .portion-line");
const dayTiles = (c) => c.querySelector(".pane[data-pane=abwiegen] .detail-tiles");
const numDe = (t) => parseFloat(String(t).replace(/\./g, "").replace(",", "."));
function switchDetailTab(w, k) { fire(w, $(w, "detail-content").querySelector("#detail-tabs button[data-dtab=" + k + "]")); return $(w, "detail-content"); }

test("Daten: keine doppelten Namen, alle Rezept-Zutaten vorhanden", () => {
  const w = boot();
  const F = w.eval(read("foods.js") + ";FOODS_DEFAULT"), R = w.eval(read("recipes.js") + ";RECIPES_SONDE");
  const fn = F.map(f => f.name), rn = R.map(r => r.name);
  assert.equal(new Set(fn).size, fn.length, "doppelte Lebensmittel");
  assert.equal(new Set(rn).size, rn.length, "doppelte Rezepte");
  const idx = new Set(fn);
  R.forEach(r => r.items.forEach(it => assert.ok(idx.has(it.food), r.name + ": Zutat fehlt: " + it.food)));
});

test("Alle Rezepte (mit und ohne KetoCal) treffen das Zielverhältnis bei 1,8:1 und 1:1 (ohne MCT)", () => {
  for (const ratio of [1.8, 1.0]) {
    const w = boot({ settings: { ratio: ratio, mctShare: 0 } });
    assert.ok(tiles(w).length >= 40, "zu wenige Rezepte: " + tiles(w).length);
    for (const t of tiles(w)) {
      fire(w, t);
      const c = $(w, "detail-content");
      const r = ratioOf(c);
      assert.ok(Math.abs(r - ratio) / ratio <= 0.05, t.textContent.trim().slice(0, 30) + " @" + ratio + " -> " + r);
      assert.ok(!/NaN|undefined/.test(c.textContent), "NaN im Detail");
      fire(w, $(w, "detail-close"));
    }
  }
});

test("MCT: s = 0 reproduziert den Ist-Zustand; Modus Verhältnis hält R, Modus Kalorien hält kcal", () => {
  const base = boot({ settings: { mctShare: 0 } });
  let c0 = openRecipe(base, "Hendl & Brokkoli");
  { const pin0 = c0.querySelector("#portion-input"); pin0.value = "1"; fire(base, pin0, "change"); } c0 = $(base, "detail-content"); // Tag-Tabelle für eine Portion
  const rows0 = kitchenRows(c0);
  assert.equal(rows0["Rapsöl"], 12.3);
  assert.equal(rows0["MCT-Öl C8+C10"], undefined);
  assert.equal(ratioOf(c0), 1.8);

  let lastKcal = Infinity;
  for (const s of [0.1, 0.3, 0.5, 1]) {
    const w = boot({ settings: { mctShare: s, mctMode: "verhaeltnis" } });
    const c = openRecipe(w, "Hendl & Brokkoli");
    assert.ok(Math.abs(ratioOf(c) - 1.8) <= 0.02, "Verhältnis-Modus s=" + s + ": " + ratioOf(c));
    assert.equal(w.__asserts.length, 0, "Zusicherung verletzt: " + w.__asserts.join("; "));
    const kc = kcalOf(switchDetailTab(w, "mahlzeit"));
    assert.ok(kc <= lastKcal + 1, "kcal müssen mit s sinken");
    lastKcal = kc;
  }
  let lastR = 0;
  for (const s of [0.1, 0.5, 1]) {
    const w = boot({ settings: { mctShare: s, mctMode: "kalorien", kcal: 700 } });
    const c = openRecipe(w, "Hendl & Brokkoli");
    const kc = kcalOf(switchDetailTab(w, "mahlzeit"));
    assert.ok(Math.abs(kc - 140) <= 1, "Kalorien-Modus s=" + s + ": " + kc + " kcal");
    assert.ok(ratioOf(c) >= lastR - 0.005, "Verhältnis muss mit s steigen");
    assert.equal(w.__asserts.length, 0);
    lastR = ratioOf(c);
  }
});

test("Wasser wird unabhängig geändert und je Rezept gemerkt; andere Zutaten skalieren proportional", () => {
  const w = boot({ settings: { mctShare: 0 } });
  let c = openRecipe(w, "Hendl & Brokkoli");
  const before = kitchenRows(c);
  const win = [...c.querySelectorAll(".ing-list.kitchen .ing-row")].find(r => /Wasser/.test(r.textContent)).querySelector("input");
  win.value = "100"; fire(w, win, "change");
  c = $(w, "detail-content");
  const after = kitchenRows(c);
  assert.equal(after["Wasser"], 100);
  assert.equal(after["Hühnerbrust ohne Haut"], before["Hühnerbrust ohne Haut"]);
  assert.equal(after["Rapsöl"], before["Rapsöl"]);
  assert.equal(ratioOf(c), 1.8);
  // Neustart: Wasser bleibt
  const w2 = boot(JSON.parse(w.localStorage.getItem("ketoplaner.v5")));
  assert.equal(kitchenRows(openRecipe(w2, "Hendl & Brokkoli"))["Wasser"], 100);
  // Andere Zutat: alles skaliert mit – das eigene Wasser ist als Verhältnis gemerkt (ml je kcal) und wächst mit
  let c2 = $(w2, "detail-content");
  const hin = [...c2.querySelectorAll(".ing-list.kitchen .ing-row")].find(r => /Hüh/.test(r.textContent)).querySelector("input");
  hin.value = String(before["Hühnerbrust ohne Haut"] * 2); fire(w2, hin, "change");
  c2 = $(w2, "detail-content");
  const r2 = kitchenRows(c2);
  assert.ok(Math.abs(r2["Broccoli, gekocht"] - before["Broccoli, gekocht"] * 2) < 0.6, "Portion angepasst (0,5-g-Rundung × 5)");
  assert.equal(r2["Wasser"], 200, "gemerktes Wasser wächst mit der Portion (gleiches Verhältnis)");
  assert.match(tagStatus(c2).textContent, /Portion angepasst: 200 %.*wie berechnet · Wasser angepasst \(200 statt \d+ ml\) wie berechnet$/);
  fire(w2, tagStatus(c2).querySelector(".portion-reset")); c2 = $(w2, "detail-content");
  assert.ok(Math.abs(kitchenRows(c2)["Broccoli, gekocht"] - before["Broccoli, gekocht"]) < 0.2, "Portion zurückgesetzt");
  assert.match(tagStatus(c2).textContent, /^Wasser angepasst/);
});

test("Abfüllen: Menge je Portion ohne Öl × Portionen = ölfreie Gesamtmenge", () => {
  const w = boot({ settings: { mctShare: 0 } });
  let c = openRecipe(w, "Hendl & Brokkoli");
  const pin = c.querySelector("#portion-input"); pin.value = "10"; fire(w, pin, "change");
  c = switchDetailTab(w, "zubereitung");
  assert.equal(c.querySelector(".pane[data-pane=abfuellen]"), null, "Abfüllen ist Teil des Blatts Kochen");
  const per = parseFloat(c.querySelector(".pane[data-pane=zubereitung] .fill-big").textContent.replace(/[^\d]/g, ""));
  const note = c.querySelector(".pane[data-pane=zubereitung] .portion-line").textContent;
  const total = parseFloat((note.match(/gesamt ca\.\s*([\d.]+)\s*g/) || [])[1].replace(".", ""));
  assert.ok(Math.abs(total - per * 10) <= 10, "gesamt " + total + " vs 10×" + per);
});

const badgeOf = (t) => t.querySelector(".tile-badge").textContent;
test("Liste: jedes Rezept ein Eintrag (mit oder ohne KetoCal), Name mit Zusatz statt Fettbasis-Schild, KetoCal ausblendbar, Gruppen, Suche", () => {
  const w = boot();
  const all = tileNames(w).length;
  assert.ok(all >= 45 && all <= 60, "Rezepte: " + all);
  assert.ok(!tileNames(w).some(n => /\(mit KetoCal\)|\(Obstbrei|Flasche|Variante/.test(n)), "keine Klammerzusätze im Namen");
  assert.equal(new Set(tileNames(w)).size, all, "kein Name steht zweimal gleich da");
  const kc = tileNames(w).filter(n => / · mit KetoCal$/.test(n)).length;
  assert.equal(kc, 19, "alle 22 KetoCal-Rezepte außer der Sondennahrung (3) zeigen „· mit KetoCal“");
  assert.ok(!tiles(w).some(t => /Rapsöl|KetoCal|Butter|nur mit|nur ohne/.test(badgeOf(t))), "graue Zeile nur noch Herkunft");
  // Doppel-Gericht: beide Einträge nebeneinander, ohne KetoCal zuerst
  const hz = tileNames(w).filter(n => /^Hendl & Zucchini( · mit KetoCal)?$/.test(n));
  assert.deepEqual(hz, ["Hendl & Zucchini", "Hendl & Zucchini · mit KetoCal"]);
  // Häkchen „ohne KetoCal“ blendet alle 22 KetoCal-Rezepte aus
  const hk = $(w, "hide-keto"); hk.checked = true; fire(w, hk, "change");
  assert.equal(tileNames(w).length, all - 22);
  assert.ok(!tileNames(w).some(n => /KetoCal/.test(n)));
  hk.checked = false; fire(w, hk, "change");
  assert.equal(tileNames(w).length, all);
  // „nur KetoCal“ zeigt genau die 22 KetoCal-Rezepte und schaltet „ohne KetoCal“ aus (und umgekehrt)
  $(w, "hide-keto").checked = true; fire(w, $(w, "hide-keto"), "change");
  const ok = $(w, "only-keto"); ok.checked = true; fire(w, ok, "change");
  assert.equal(tileNames(w).length, 22);
  assert.ok(tileNames(w).every(n => /KetoCal/.test(n)), "nur KetoCal-Rezepte");
  assert.equal($(w, "hide-keto").checked, false, "„ohne KetoCal“ ausgeschaltet");
  // auch in der Auswahl für den Tagesplan
  w.document.querySelector('.tabbar [data-view="heute"]').click();
  fire(w, $(w, "heute-content").querySelector("[data-pick]"));
  const picks = [...w.document.querySelectorAll("#picker-list .pick-name")].map(e => e.textContent);
  assert.ok(picks.length === 22 && picks.every(n => /KetoCal/.test(n)), "Auswahl nur mit KetoCal: " + picks.length);
  fire(w, $(w, "picker-close"));
  w.document.querySelector('.tabbar [data-view="rezepte"]').click();
  $(w, "hide-keto").checked = true; fire(w, $(w, "hide-keto"), "change");
  assert.equal($(w, "only-keto").checked, false, "„nur KetoCal“ ausgeschaltet");
  assert.equal(tileNames(w).length, all - 22);
  $(w, "hide-keto").checked = false; fire(w, $(w, "hide-keto"), "change");
  assert.equal(tileNames(w).length, all);
  clickChip(w, "Angerührt");
  assert.deepEqual(tileNames(w).sort(), ["Compleat & KetoCal", "Compleat & KetoCal & Pre Apta", "HiPP Hühnchen & Gemüse & Öl", "HiPP Hühnchen & Öl", "HiPP Rind & Gemüse & Öl", "HiPP Rind & Öl", "KetoCal & Pre Apta", "Milchreis & Öl"]);
  clickChip(w, "Zum Löffeln");
  assert.deepEqual(tileNames(w), ["Milchreis & Streichgenuss"]);
  clickChip(w, "Ei");
  assert.ok(tileNames(w).length >= 4 && tileNames(w).every(n => /^Ei /.test(n)));
  clickChip(w, "Geflügel");
  assert.ok(tileNames(w).length >= 8 && tileNames(w).every(n => /^(Hendl|Pute)/.test(n)));
  clickChip(w, "Obst & Brei");
  assert.ok(tileNames(w).some(n => /Grieß/.test(n)) && tileNames(w).some(n => /Banane/.test(n)));
  clickChip(w, "Alle");
  const s = $(w, "recipe-search");
  assert.ok($(w, "search-clear").hidden, "× erst, wenn etwas eingegeben ist");
  s.value = "zucchini"; fire(w, s, "input");
  assert.ok(tileNames(w).length > 0 && tileNames(w).every(n => /zucchini/i.test(n)));
  // × löscht den Suchbegriff, alle Rezepte sind wieder da, × verschwindet
  assert.ok(!$(w, "search-clear").hidden);
  const n = tileNames(w).length;
  fire(w, $(w, "search-clear"));
  assert.equal(s.value, ""); assert.ok(tileNames(w).length > n); assert.ok($(w, "search-clear").hidden);
  // Escape löscht ebenso
  s.value = "ei"; fire(w, s, "input");
  s.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(s.value, ""); assert.ok($(w, "search-clear").hidden);
});

test("Rezeptnamen: einheitliche Anzeige mit „· mit KetoCal“, Suche nach vollem Namen, alte Favoriten und Tagesplan bleiben", () => {
  const w = boot({ favorites: ["std:Rind & Karotte (mit KetoCal)", "fam:Apfelmus (Obstbrei)"],
    dayPlan: [{ key: "std:Rind & Karotte (mit KetoCal)" }, { key: "std:Apfelmus (Obstbrei)" }, { key: null }, { key: null }, { key: null }] });
  const names = tileNames(w);
  ["Rind & Karotte", "Rind & Karotte · mit KetoCal", "Apfelmus", "Apfelmus · mit KetoCal", "Zucchini · mit KetoCal", "Compleat & KetoCal"]
    .forEach(n => assert.ok(names.indexOf(n) !== -1, "Name fehlt: " + n));
  // Zusatz als eigenes, kleines Element
  const t = tiles(w).find(x => x.querySelector(".tile-name").textContent.trim() === "Rind & Karotte · mit KetoCal");
  assert.equal(t.querySelector(".name-suffix").textContent, " · mit KetoCal");
  // alte Schlüssel (voller Datenname bzw. Familie) gelten weiter
  assert.ok(t.querySelector(".favbtn").classList.contains("on"), "Favorit über vollen Datennamen");
  assert.ok(tiles(w).filter(x => /^Apfelmus/.test(x.querySelector(".tile-name").textContent.trim())).every(x => x.querySelector(".favbtn").classList.contains("on")), "Familien-Favorit gilt für beide");
  // Suche findet auch „ketocal“ und „obstbrei“ (Datenname)
  const s = $(w, "recipe-search");
  s.value = "obstbrei"; fire(w, s, "input");
  assert.ok(tileNames(w).some(n => n === "Apfelmus") && tileNames(w).some(n => n === "Banane · mit KetoCal"), "Suche „obstbrei“: " + tileNames(w).join(", "));
  s.value = "ketocal"; fire(w, s, "input");
  assert.ok(tileNames(w).some(n => n === "Rind & Karotte · mit KetoCal"));
  s.value = ""; fire(w, s, "input");
  // Tagesplan: Mahlzeitzeilen mit Anzeigename, Plan bleibt erhalten
  fire(w, w.document.querySelector('.tabbar button[data-view="heute"]'));
  const zp = [...w.document.querySelectorAll(".zp-name")].map(e => e.textContent.trim());
  assert.deepEqual(zp.slice(0, 2), ["Rind & Karotte · mit KetoCal", "Apfelmus"]);
  // Auswahlfenster: kein Name doppelt
  fire(w, w.document.querySelector("[data-pick]"));
  const pk = [...w.document.querySelectorAll("#picker-list .pick-name")].map(e => e.textContent.replace(" ★", "").trim());
  assert.equal(new Set(pk).size, pk.length, "Auswahl ohne doppelte Namen");
  assert.ok(pk.indexOf("Rind & Karotte · mit KetoCal") !== -1);
});

test("Varianten: „Auch als“-Link öffnet das Geschwister-Rezept, Menge gilt je Gericht, Favorit je Rezept", () => {
  const w = boot({ settings: { mctShare: 0 } });
  let c = openRecipe(w, "Hendl & Zucchini"); // erster Eintrag = ohne KetoCal
  assert.ok(kitchenRows(c)["Rapsöl"] > 0 && kitchenRows(c)["Ketocal 3:1"] === undefined);
  const pin = c.querySelector("#portion-input"); pin.value = "4"; fire(w, pin, "change");
  c = $(w, "detail-content");
  const link = c.querySelector(".pane button[data-open-rec]");
  assert.ok(link && link.textContent === "Auch mit KetoCal", "Link zur KetoCal-Variante: " + (link && link.textContent));
  assert.equal(c.querySelector(".detail-head .dh-sib").textContent, "auch mit KetoCal ›", "Hinweis auch im Kopf");
  assert.ok(![...c.querySelectorAll(".dh-tags .dh-tag")].some(t => /Rapsöl|Butter|KetoCal/.test(t.textContent)), "kein Fett-Schild im Detailkopf");
  fire(w, link);
  c = $(w, "detail-content");
  assert.equal(c.querySelector(".pane button[data-open-rec]").textContent, "Auch ohne KetoCal");
  assert.equal(c.querySelector(".detail-head .dh-sib").textContent, "auch ohne KetoCal ›");
  assert.ok(![...c.querySelectorAll(".dh-tags .dh-tag")].some(t => /Rapsöl|Butter|KetoCal/.test(t.textContent)), "auch bei KetoCal kein Fett-Schild");
  const rows = kitchenRows(c);
  assert.ok(rows["Ketocal 3:1"] > 0 && rows["Rapsöl"] === undefined, "Geschwister-Rezept geöffnet");
  assert.equal(c.querySelector("#portion-input").value, "4", "Zubereitungsmenge bleibt beim Wechsel zum Geschwister-Rezept");
  assert.ok(Math.abs(ratioOf(c) - 1.8) <= 0.02);
  const favB = [...c.querySelectorAll(".btn")].find(b => /Favorit/.test(b.textContent));
  favB.click();
  // Stern sofort gefüllt, Ansicht bleibt (Menge nicht zurückgesetzt), Liste dahinter zeigt den Favoriten schon
  assert.ok(favB.classList.contains("on") && favB.getAttribute("aria-pressed") === "true", "Stern gefüllt");
  assert.equal($(w, "detail-content").querySelector("#portion-input").value, "4", "Stern setzt die Ansicht nicht zurück");
  assert.ok(tiles(w).find(t => t.querySelector(".tile-name").textContent.trim() === "Hendl & Zucchini · mit KetoCal").querySelector(".favbtn").classList.contains("on"), "Liste sofort aktualisiert");
  fire(w, $(w, "detail-close"));
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  assert.deepEqual(st.favorites, ["std:Hendl & Zucchini (mit KetoCal)"]);
  assert.equal(st.scales["fam:Hendl & Zucchini"], undefined, "Menge wird nicht gemerkt");
  // Neustart: nur der KetoCal-Eintrag ist Favorit
  const w2 = boot(st);
  const hzName = (n) => tiles(w2).find(x => x.querySelector(".tile-name").textContent.trim() === n);
  assert.ok(hzName("Hendl & Zucchini · mit KetoCal").querySelector(".favbtn").classList.contains("on"));
  assert.ok(!hzName("Hendl & Zucchini").querySelector(".favbtn").classList.contains("on"));
});

test("Compleat-Rezepte: Verhältnis und kcal exakt, Pre-Apta-Variante braucht weniger Compleat, Packungs-Hinweis und Packungsstand", () => {
  const w = boot({ settings: { mctShare: 0, ratio: 2 / 3, mahlzeiten: 4, kcal: 750, weight: 8.5 } });
  let c = openRecipe(w, "Compleat & KetoCal");
  const rK = kitchenRows(c); // Tag = 4 Portionen (alle Vergleiche relativ)
  assert.equal(rK["Aptamil Pre (Pulver)"], undefined); assert.ok(rK["Ketocal 3:1"] > 0);
  assert.match(c.querySelector(".ratio-pill").textContent, /^0,6[67] : 1$/); assert.ok(Math.abs(kcalOf(c) - 188) <= 1, "kcal " + kcalOf(c));
  const mlK = rK["Compleat Paediatric Nature Mix (Nestlé)"];
  const info = c.querySelector(".note.pack").textContent;
  assert.match(info, /reicht für \d+ Mahlzeiten/); assert.ok(!/aufteilen|aufbrauchen in/i.test(info), "keine Aufteilungs-Steuerung mehr");
  assert.ok(!c.querySelector("#pack-perday") && !c.querySelector("button[data-ptage]") && !c.querySelector("button[data-pfill]"));
  fire(w, $(w, "detail-close"));
  c = openRecipe(w, "Compleat & KetoCal & Pre Apta");
  const rP = kitchenRows(c);
  assert.ok(rP["Aptamil Pre (Pulver)"] > 0, "Pre Apta enthalten");
  assert.match(c.querySelector(".ratio-pill").textContent, /^0,6[67] : 1$/); assert.ok(Math.abs(kcalOf(c) - 188) <= 1);
  assert.ok(rP["Compleat Paediatric Nature Mix (Nestlé)"] < mlK, "mit Pre Apta weniger Compleat je Mahlzeit");
  fire(w, $(w, "detail-close"));
  // Tagesplan: 4 × Compleat & KetoCal → Packungsstand (heute verplant, Rest)
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  st.dayPlan = [0, 1, 2, 3].map(() => ({ key: "std:Compleat & KetoCal" }));
  const w2 = boot(st);
  fire(w2, $(w2, "tab-heute"));
  const hc = $(w2, "heute-content").textContent;
  assert.match(hc, /Compleat Paediatric heute/); assert.match(hc, new RegExp(fmtDe(mlK) + " ml") /* Tag = 4 Portionen */);
  assert.ok(!$(w2, "day-sums").querySelector(".dstat").classList.contains("warn"), "Minimum erreicht – keine Warnung");
});
// Kennzahl-Kachel unter Verordnung/Flüssigkeit: sichtbarer Text plus Herkunft aus dem title.
function fact(w, box, k) { const e = $(w, box).querySelector('[data-k="' + k + '"]'); return e ? e.textContent + " · " + e.title : ""; }
// Zutatentabelle einer Mahlzeit in Heute als Text: „Hühnerbrust 19 g · Broccoli 42,5 g · …“
function ingText(row) { return [...row.querySelectorAll(".zp-ing .n")].map(n => n.textContent + " " + n.nextElementSibling.textContent).join(" · ").replace(/\u00a0/g, " "); }
// Tagessumme: Feld mit „ml“ (Flüssigkeit)
const fluidStat = (w) => [...$(w, "day-sums").querySelectorAll(".dstat")].find(x => / ml$/.test(x.textContent.trim()));
function fmtDe(v) { return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, "."); }

test("Kalorien-Minimum: automatisch 70 kcal/kg, Korridor in der Zusammenfassung, Tagesplan warnt bei Unterschreitung", () => {
  const w = boot({ settings: { mctShare: 0, ratio: 2 / 3, mahlzeiten: 4, kcal: 750, weight: 8.5 } });
  assert.match(fact(w, "verordnung-summary", "min"), /^mindestens150 kcal.*600 kcal\/Tag \(70 kcal\/kg\)/);
  assert.match(fact(w, "verordnung-summary", "mahl"), /750 kcal\/Tag \(manuell\) ÷ 4/);
  assert.match(fact(w, "verordnung-summary", "bereich"), /^Korridor nach Gewicht600–770kcal\/Tag · 70–90 kcal\/kg/);
  assert.equal(shown(w, "set-kcalmin"), "600"); assert.match($(w, "src-kcalmin").textContent, /Vorschlag · 70 kcal\/kg/);
  // Manuelles Minimum über dem Ziel → Tagesplan mit 4 × 188 kcal = 750 liegt darunter → Warnung
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  st.settings.kcalMin = 800;
  st.dayPlan = [0, 1, 2, 3].map(() => ({ key: "std:Compleat & KetoCal" }));
  const w2 = boot(st);
  assert.match(fact(w2, "verordnung-summary", "min"), /800 kcal\/Tag \(manuell\)/);
  fire(w2, $(w2, "tab-heute"));
  const t2 = $(w2, "heute-content").textContent;
  assert.ok($(w2, "day-sums").querySelector(".dstat").classList.contains("warn"), "kcal-Kachel warnt"); assert.match(t2, /unter dem Kalorien-Minimum/);
});

test("Migration: alte Schlüssel (Flasche, Variante 1, KetoCal-Zwilling) werden auf Gerichte umgezogen", () => {
  const w = boot({
    settings: { ketoFilter: "ohne", filter: "flasche" },
    favorites: ["std:Hendl & Zucchini (mit KetoCal)", "std:Flasche: KetoCal & Compleat"],
    scales: { "std:Erdäpfel & Zucchini (mit KetoCal) – Variante 1": 3 },
    dayPlan: [{ key: "std:Flasche: KetoCal & Pre Apta" }, { key: null }],
  });
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  assert.equal(st.settings.ketocal, undefined, "veraltete Einstellung entfernt"); assert.equal(st.settings.filter, "alle");
  assert.deepEqual(st.favorites, ["std:Hendl & Zucchini (mit KetoCal)", "std:Compleat & KetoCal"]);
  assert.equal(st.scales["fam:Erdäpfel & Zucchini"], 3);
  assert.equal(st.dayPlan[0].key, "std:KetoCal & Pre Apta");
  fire(w, $(w, "tab-heute"));
  assert.match($(w, "heute-content").textContent, /KetoCal & Pre Apta/);
});

test("Vorgaben: Kalorien, Minimum und Flüssigkeit kommen vom Gewicht; eigener Wert lässt sich zurücksetzen; Eiweiß-Standard sichtbar", () => {
  const w = boot({ settings: { weight: 8.5, mahlzeiten: 4, kcal: "" } });
  // Vorschlag: 80 kcal/kg → 680 kcal/Tag, Feld leer, kein Zurücksetzen-Link
  assert.equal($(w, "set-kcal").value, "", "Vorschlag: Feld bleibt leer");
  assert.equal($(w, "set-kcal").placeholder, "680", "… und zeigt den Vorschlag grau");
  assert.match($(w, "src-kcal").textContent, /Vorschlag · 80 kcal\/kg/);
  assert.ok($(w, "src-kcal").classList.contains("auto"));
  assert.ok($(w, "reset-kcal").hidden);
  assert.match(fact(w, "verordnung-summary", "mahl"), /^pro Mahlzeit170 kcal.*680 kcal\/Tag \(Vorschlag 80 kcal\/kg\) ÷ 4/);
  assert.match($(w, "rx-chip").getAttribute("aria-label"), /170 kcal × 4/);
  assert.equal(shown(w, "set-kcalmin"), "600");
  // Flüssigkeit: beim ersten Start wird der Richtwert (850 ml) zum Verhältnis 1 : 1,25 und wächst ab dann mit den Kalorien
  assert.equal($(w, "set-fluidday").value, "850"); assert.equal($(w, "set-fluidratio").value, "1,25");
  // Eiweiß: Standard 1,5 g/kg erkennbar
  assert.match($(w, "src-protein").textContent, /Standard · \d+ g\/Tag/, "Standard steht in der Zeile unter der Auswahl");
  assert.ok($(w, "reset-protein").hidden, "kein Standard-Link, solange der Standard gilt");
  // Eigener Wert → Link erscheint → Zurücksetzen bringt den Vorschlag zurück
  const k = $(w, "set-kcal"); k.value = "750"; fire(w, k, "input");
  assert.ok(!$(w, "reset-kcal").hidden); assert.match($(w, "src-kcal").textContent, /eigener Wert/); assert.match($(w, "reset-kcal").textContent, /Vorschlag 680/);
  assert.match(fact(w, "verordnung-summary", "mahl"), /750 kcal\/Tag \(manuell\)/);
  fire(w, $(w, "reset-kcal"));
  assert.equal(shown(w, "set-kcal"), "680");
  // Ein getippter Wert bleibt fest – auch wenn er dem Vorschlag entspricht; nur ein leeres Feld ist wieder automatisch
  k.value = "690"; fire(w, k, "input"); assert.ok(!$(w, "reset-kcal").hidden);
  k.value = "680"; fire(w, k, "input"); assert.ok(!$(w, "reset-kcal").hidden, "Vorschlag getippt → bleibt eigener Wert");
  assert.match(fact(w, "verordnung-summary", "mahl"), /680 kcal\/Tag \(manuell\)/);
  k.value = ""; fire(w, k, "input"); assert.ok($(w, "reset-kcal").hidden, "leeres Feld → automatisch");
  assert.match(fact(w, "verordnung-summary", "mahl"), /680 kcal\/Tag \(Vorschlag/);
  const fd = $(w, "set-fluidday"); fd.value = "900"; fire(w, fd, "input");
  assert.ok(Math.abs(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.fluidRatio - 900 / 680) < 1e-9, "ml eingetippt → Verhältnis");
  assert.equal($(w, "set-fluidratio").value, "1,32");
  assert.match(fact(w, "verordnung-summary", "gabe"), /900 ml\/Tag abzüglich/);
  const fr = $(w, "set-fluidratio"); fr.value = "1,25"; fire(w, fr, "input");
  assert.equal($(w, "set-fluidday").value, "850", "Verhältnis eingetippt → ml");
  // Eiweiß abweichend → Standard-Link
  const pm = $(w, "set-proteinmode"); pm.value = "2"; fire(w, pm, "change");
  assert.ok(!$(w, "reset-protein").hidden);
  fire(w, $(w, "reset-protein"));
  assert.equal($(w, "set-proteinmode").value, "1.5");
  // Gewicht ändern → Vorschläge ziehen mit
  const wi = $(w, "set-weight"); wi.value = "10"; fire(w, wi, "input");
  assert.equal(shown(w, "set-kcal"), "800");
  assert.equal($(w, "set-fluidday").value, "1000", "Flüssigkeit wächst mit den Kalorien (800 × 1,25)");
  assert.match(fact(w, "verordnung-summary", "richtwert"), /^Richtwert Flüssigkeit1\.000 ml/);
});

test("Zubereitungsmenge: „1 Tag“ / „2 Tage“ folgen der Mahlzeitenzahl; Rechnen zeigt immer eine Portion", () => {
  const w = boot({ settings: { mctShare: 0, mahlzeiten: 5 } });
  let c = openRecipe(w, "Hendl & Brokkoli");
  assert.equal(c.querySelectorAll("#detail-pages > .pane").length, 4, "vier Blätter: Mahlzeit · Anpassen · Abwiegen (mit Ein Tag) · Kochen (Zubereitung + Abfüllen)");
  assert.equal(c.querySelector(".pane[data-pane=tag]"), null);
  const tagBtn = c.querySelector('.seg-portion button[data-scale="tag"]');
  assert.match(tagBtn.textContent, /^1 Tag$/); fire(w, tagBtn);
  c = $(w, "detail-content");
  assert.ok(c.querySelector('.seg-portion button[data-scale="tag"]').classList.contains("active"));
  assert.match(c.querySelector(".pane[data-pane=abwiegen] .ph").textContent, /^Zum Abwiegen für 1 Tag = 5 Portionen$/);
  // Mehrere Tage vorkochen: 2 Tage = 10 Portionen, Waage-Tabelle ×10, Tages-Check bleibt je Tag
  const g1 = kitchenRows(c)["Broccoli, gekocht"] / 5, kcal1 = numDe(dayTiles(c).querySelector(".dstat .v").textContent);
  assert.match(dayTiles(c).textContent, /kcal\/Tag · Ziel 700/);
  assert.match(tagStatus(c).textContent, /^Wie berechnet · 700 kcal je Tag/);
  fire(w, c.querySelector('.seg-portion button[data-scale="tag:2"]'));
  c = $(w, "detail-content");
  assert.ok(c.querySelector('.seg-portion button[data-scale="tag:2"]').classList.contains("active"));
  assert.match(c.querySelector(".pane[data-pane=abwiegen] .ph").textContent, /^Zum Abwiegen für 2 Tage = 10 Portionen$/);
  assert.equal(c.querySelector("#portion-input").value, "10");
  assert.ok(Math.abs(kitchenRows(c)["Broccoli, gekocht"] - g1 * 10) <= 0.6, "Waage ×10");
  assert.ok(Math.abs(numDe(dayTiles(c).querySelector(".dstat .v").textContent) - 2 * kcal1) <= 2, "Kacheln für 2 Tage");
  assert.match(dayTiles(c).textContent, /kcal · Ziel 1\.?400/);
  assert.match(tagStatus(c).textContent, /^Wie berechnet · 1\.?400 kcal für 2 Tage/);
  fire(w, $(w, "detail-close"));
  // Stepper: 10 → 11 (freie Portionenzahl, kein Knopf aktiv) → zurück auf 10 = wieder „2 Tage“; 5 = wieder „1 Tag“
  fire(w, c.querySelector('.seg-portion .stepbtn[data-step="1"]')); c = $(w, "detail-content");
  assert.equal(c.querySelector("#portion-input").value, "11");
  assert.equal(c.querySelector(".seg-portion button.active"), null, "11 Portionen: kein Tage-Knopf aktiv");
  fire(w, c.querySelector('.seg-portion .stepbtn[data-step="-1"]')); c = $(w, "detail-content");
  assert.ok(c.querySelector('.seg-portion button[data-scale="tag:2"]').classList.contains("active"), "10 Portionen = 2 Tage");
  { const pin5 = c.querySelector("#portion-input"); pin5.value = "5"; fire(w, pin5, "change"); } c = $(w, "detail-content");
  assert.ok(c.querySelector('.seg-portion button[data-scale="tag"]').classList.contains("active"), "5 Portionen = 1 Tag");
  assert.match(c.querySelector(".pane[data-pane=abwiegen] .ph").textContent, /^Zum Abwiegen für 1 Tag = 5 Portionen$/);
  // Neu öffnen: immer wieder „1 Tag“ (die Menge wird nicht gemerkt)
  c = openRecipe(w, "Hendl & Brokkoli");
  assert.ok(c.querySelector('.seg-portion button[data-scale="tag"]').classList.contains("active"), "öffnet mit 1 Tag");
  assert.match(c.querySelector(".pane[data-pane=abwiegen] .ph").textContent, /^Zum Abwiegen für 1 Tag = 5 Portionen$/);
  // Rechnen: Mahlzeit-Kacheln und Tabelle je Portion, obwohl 5 Portionen zubereitet werden
  const kcalTile = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .dstat, .pane[data-pane=abwiegen] .dstat, .pane[data-pane=anpassen] .dstat")][0];
  assert.ok(Math.abs(parseFloat(kcalTile.querySelector(".v").textContent) - 140) <= 1, kcalTile.textContent);
  assert.match(rechnenText(c), /Zum Abwiegen · eine Portion/);
  assert.match(rechnenText(c), /Summe je Portion/);
  fire(w, $(w, "detail-close"));
  // Mahlzeiten auf 4 → Ganzer Tag ist jetzt ×4, nicht mehr 5
  fire(w, w.document.querySelector('#mahlzeiten-ctl button[data-mahl="4"]'));
  c = openRecipe(w, "Hendl & Brokkoli");
  assert.ok(c.querySelector('.seg-portion button[data-scale="tag"]').classList.contains("active"));
  assert.match(c.querySelector(".pane[data-pane=abwiegen] .ph").textContent, /^Zum Abwiegen für 1 Tag = 4 Portionen$/);
  const kcal4 = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .dstat, .pane[data-pane=abwiegen] .dstat, .pane[data-pane=anpassen] .dstat")][0];
  assert.ok(Math.abs(parseFloat(kcal4.querySelector(".v").textContent) - 175) <= 1, kcal4.textContent);
  // Zurück auf 1 Portion
  assert.equal(c.querySelector('.seg-portion button[data-scale="1"]'), null, "kein Knopf „1 Portion“ – dafür gibt es das Blatt Mahlzeit");
  { const pin1 = c.querySelector("#portion-input"); pin1.value = "1"; fire(w, pin1, "change"); }
  c = $(w, "detail-content");
  assert.match(c.querySelector(".pane[data-pane=abwiegen] .ph").textContent, /^Zum Abwiegen für 1 Portion$/);
});

test("Rechnen: Gramm je Portion ändern skaliert alle Zutaten, wird gemerkt, wirkt im Tagesplan, lässt sich zurücksetzen", () => {
  const w = boot({ settings: { mctShare: 0, mahlzeiten: 5, weight: 8.5 } });
  let c = openRecipe(w, "Hendl & Brokkoli");
  const kochenBefore = kitchenRows(c);
  const row = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row, .pane[data-pane=abwiegen] .ing-row, .pane[data-pane=anpassen] .ing-row")].find(r => /Hüh/.test(r.textContent));
  const inp = row.querySelector("input.g-edit");
  assert.ok(inp, "Gramm-Feld in Rechnen fehlt");
  const g0 = parseFloat(inp.value.replace(",", "."));
  inp.value = String(g0 / 2); fire(w, inp, "change");
  c = $(w, "detail-content");
  // Portion halbiert: kcal 70 statt 140, Verhältnis bleibt, Statuszeile + Zurücksetzen
  const kcalTile = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .dstat, .pane[data-pane=abwiegen] .dstat, .pane[data-pane=anpassen] .dstat")][0];
  assert.ok(Math.abs(parseFloat(kcalTile.querySelector(".v").textContent) - 70) <= 1, kcalTile.textContent);
  assert.match(kcalTile.textContent, /Ziel 140/);
  assert.ok(Math.abs(ratioOf(c) - 1.8) <= 0.03, "halbe Portion: Fett auf 0,1 g gerundet → " + ratioOf(c));
  assert.match(c.querySelector(".portion-line").textContent, /Portion angepasst: 50 %/);
  const brok = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row, .pane[data-pane=abwiegen] .ing-row, .pane[data-pane=anpassen] .ing-row")].find(r => /Broccoli/.test(r.textContent)).querySelector("input.g-edit");
  const kochenAfter = kitchenRows(c);
  assert.ok(Math.abs(kochenAfter["Broccoli, gekocht"] - kochenBefore["Broccoli, gekocht"] / 2) <= 1.5, "Abwiegen (5 ×) skaliert mit (0,5-g-Rundung)");
  assert.ok(Math.abs(parseFloat(brok.value.replace(",", ".")) - kochenBefore["Broccoli, gekocht"] / 5 / 2) <= 0.3, "Rechnen (je Portion) skaliert mit (0,5-g-Rundung)");
  // Tages-Check (Abwiegen) rechnet mit der angepassten Portion (5 × 70 = 350 kcal, unter dem Minimum → Warnung)
  assert.match(tagStatus(c).textContent, /Portion angepasst: 50 %/);
  assert.match(dayTiles(c).textContent, /kcal\/Tag · Ziel 700/);
  assert.ok(Math.abs(parseFloat(dayTiles(c).querySelector(".dstat .v").textContent) - 350) <= 8, "halbe Portion × 5 (Rundung)");
  assert.match(c.querySelector(".pane[data-pane=abwiegen] .note.warn").textContent, /unter dem Minimum von \d+ kcal/);
  fire(w, $(w, "detail-close"));
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  assert.ok(Math.abs(st.portion["fam:Hendl & Brokkoli"] - 0.5) < 0.01, "Faktor gemerkt: " + st.portion["fam:Hendl & Brokkoli"]);
  // Tagesplan nutzt dieselbe Mahlzeit
  st.dayPlan = [0, 1, 2, 3, 4].map(() => ({ key: "std:Hendl & Brokkoli" }));
  const w2 = boot(st);
  fire(w2, $(w2, "tab-heute"));
  const kcalDay = [...$(w2, "heute-content").querySelectorAll(".dstat")][0].querySelector(".v").textContent;
  assert.ok(Math.abs(parseFloat(kcalDay) - 350) <= 8, "Tagesplan: " + kcalDay);
  // Zurücksetzen
  c = openRecipe(w2, "Hendl & Brokkoli");
  fire(w2, c.querySelector(".pane[data-pane=mahlzeit] .portion-reset"));
  c = $(w2, "detail-content");
  assert.ok(Math.abs(parseFloat([...c.querySelectorAll(".pane[data-pane=mahlzeit] .dstat, .pane[data-pane=abwiegen] .dstat, .pane[data-pane=anpassen] .dstat")][0].querySelector(".v").textContent) - 140) <= 1);
  assert.match(c.querySelector(".portion-line").textContent, /Wie berechnet/);
  assert.equal(JSON.parse(w2.localStorage.getItem("ketoplaner.v5")).portion["fam:Hendl & Brokkoli"], undefined);
  // Wasser in Rechnen ändern → gemerktes Wasser, keine Skalierung
  const wrow = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row, .pane[data-pane=abwiegen] .ing-row, .pane[data-pane=anpassen] .ing-row")].find(r => /Wasser/.test(r.textContent)).querySelector("input.g-edit");
  wrow.value = "80"; fire(w2, wrow, "change");
  c = $(w2, "detail-content");
  assert.equal(kitchenRows(c)["Wasser"], 80 * 5, "Abwiegen zeigt den Tag (5 ×)");
  // Statuszeile wie bei der Portion: „Wasser angepasst (80 statt … ml) · ↺ wie berechnet“; in der Zeile nur „⟵ eigener Wert“
  const line = c.querySelector(".pane[data-pane=mahlzeit] .portion-line");
  assert.match(line.textContent, /Wasser angepasst \(80 statt \d+ ml\) wie berechnet/);
  assert.doesNotMatch(line.textContent, /Wie berechnet/);
  const wrowTxt = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row")].find(r => /Wasser/.test(r.textContent)).textContent;
  assert.match(wrowTxt, /eigener Wert/); assert.doesNotMatch(wrowTxt, /↺/);
  // Zurücksetzen aus der Statuszeile (Seite Mahlzeit)
  const wr = line.querySelector(".water-reset");
  assert.ok(wr, "↺ wie berechnet in der Statuszeile"); fire(w2, wr);
  c = $(w2, "detail-content");
  assert.ok(kitchenRows(c)["Wasser"] !== 400 && !c.querySelector(".water-reset"), "Wasser wieder berechnet");
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .portion-line").textContent, /Wie berechnet/);
});

test("Rundung beim Abwiegen: Zutaten auf 0,5 g, Wasser auf 1 ml, Fettträger auf 0,1 g mit nachgestelltem Verhältnis (keine Einstellung)", () => {
  const w = boot({ settings: { mctShare: 0 } });
  assert.equal($(w, "rundung-ctl"), null, "kein Rundungs-Schalter mehr");
  let c = openRecipe(w, "Hendl & Brokkoli");
  const rows = kitchenRows(c);
  const on = (v, st) => Math.abs(v / st - Math.round(v / st)) < 1e-6;
  assert.ok(on(rows["Hühnerbrust ohne Haut"], 0.5) && on(rows["Broccoli, gekocht"], 0.5), "0,5-g-Raster: " + JSON.stringify(rows));
  assert.ok(on(rows["Wasser"], 1), "Wasser auf 1 ml: " + rows["Wasser"]);
  assert.ok(on(rows["Rapsöl"], 0.1), "Fett auf 0,1 g");
  assert.match([...c.querySelectorAll(".ing-list.kitchen .ing-row")].find(r => /Rapsöl/.test(r.textContent)).querySelector("input").value, /^\d+,\d$/, "Fett immer mit einer Nachkommastelle (deutsches Komma)");
  assert.ok(Math.abs(ratioOf(c) - 1.8) <= 0.015, "Verhältnis nach Rundung: " + ratioOf(c));
  // Ganzer Tag ×5: Vielfache bleiben im Raster
  fire(w, c.querySelector('.seg-portion button[data-scale="tag"]'));
  c = $(w, "detail-content");
  const rows3 = kitchenRows(c);
  assert.ok(on(rows3["Broccoli, gekocht"], 0.5) && on(rows3["Rapsöl"], 0.1), "Tagesmenge im Raster: " + JSON.stringify(rows3));
});

test("Vorgaben: Gewicht als Textfeld mit Komma – Zwischenstand „8,“ wird beim Tippen nicht überschrieben", () => {
  const w = boot({ settings: { weight: 8 } });
  const wi = $(w, "set-weight");
  assert.equal(wi.getAttribute("type"), "text");
  assert.equal(wi.getAttribute("inputmode"), "decimal");
  assert.equal(wi.value, "8");
  wi.focus();
  wi.value = "8,"; fire(w, wi, "input");
  assert.equal(wi.value, "8,", "Feld bleibt beim Tippen unangetastet");
  wi.value = "8,5"; fire(w, wi, "input");
  assert.equal(wi.value, "8,5");
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.weight, 8.5);
  assert.match(fact(w, "verordnung-summary", "richtwert"), /^Richtwert Flüssigkeit850 ml/, "Richtwert folgt dem Gewicht");
  fire(w, wi, "change"); wi.blur();
  assert.equal(wi.value, "8,5");
  // Punkt geht ebenso
  wi.value = "9.5"; fire(w, wi, "input"); fire(w, wi, "change");
  assert.equal(wi.value, "9,5");
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.weight, 9.5);
});

test("Vorgaben: Verhältnis händisch (nur die vordere Zahl, „:1“ fix) wirkt global, Chip zeigt aktive Verordnung, Backup-Roundtrip", async () => {
  const w = boot({ settings: { kcal: 700 } });
  const ri = $(w, "set-ratio");
  assert.equal(ri.value, "1,8");
  assert.equal(ri.parentElement.querySelector(".ratio-suffix").textContent, ": 1");
  assert.ok($(w, "eiweiss-manual").hidden, "Gramm-Feld nur bei manuell");
  assert.match($(w, "src-protein").textContent, /Standard · 12 g\/Tag/, "Eiweiß-Ergebnis in der Zeile unter der Auswahl");
  assert.match($(w, "rx-chip").getAttribute("aria-label"), /800 ml\/Tag · Wasser oder Tee \(ungesüßt\) zwischen den Mahlzeiten: ca\. \d × \d+ ml/);
  assert.equal($(w, "set-mctshare").value, "10"); assert.ok(!$(w, "mct-rule-row").hidden, "Regel nur mit MCT");
  // Abwiegen: Tages-Check = Portion × Mahlzeiten, unabhängig von der Zubereitungsmenge; Waage-Tabelle folgt der Menge
  {
    let c = openRecipe(w, "Hendl & Brokkoli");
    const dayKcal = numDe(dayTiles(c).querySelector(".dstat .v").textContent);
    assert.ok(Math.abs(dayKcal - 5 * kcalOf(c)) <= 3, "Tag = 5 × Portion: " + dayKcal);
    assert.match(dayTiles(c).textContent, /kcal\/Tag · Ziel 700/);
    // „1 Tag“: jede Zeile der Waage-Tabelle = 5 × Mahlzeit
    fire(w, c.querySelector('.seg-portion button[data-scale="tag"]'));
    c = $(w, "detail-content");
    const mealRows = c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row:not(.sum)");
    const dayRows = c.querySelectorAll(".pane[data-pane=abwiegen] .ing-list.kitchen .ing-row:not(.sum)");
    assert.equal(dayRows.length, mealRows.length);
    const gramsOf = (tr) => parseFloat(tr.querySelector("input").value.replace(",", "."));
    for (let i = 0; i < mealRows.length; i++) assert.ok(Math.abs(gramsOf(dayRows[i]) - 5 * gramsOf(mealRows[i])) <= 0.3, "Zeile " + i);
    const pin = c.querySelector("#portion-input"); pin.value = "3"; fire(w, pin, "change");
    const c2 = $(w, "detail-content");
    assert.match(tagStatus(c2).textContent, /^Wie berechnet · 420 kcal für 3 Portionen/);
    assert.match(c2.querySelector(".pane[data-pane=abwiegen] .ph").textContent, /^Zum Abwiegen für 3 Portionen$/);
    fire(w, $(w, "detail-close"));
  }
  ri.value = "1:"; fire(w, ri, "input");            // unvollständige Eingabe ändert nichts
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5") || "{}").settings.ratio, 1.8);
  ri.value = "1"; fire(w, ri, "input");
  assert.match($(w, "rx-chip").getAttribute("aria-label"), /^1:1 /);
  let c = openRecipe(w, "Hendl & Brokkoli");
  assert.ok(Math.abs(ratioOf(c) - 1.0) <= 0.05);
  fire(w, $(w, "detail-close"));
  ri.value = "0,67"; fire(w, ri, "input"); fire(w, ri, "change");
  assert.equal(ri.value, "0,67");
  assert.match($(w, "ratio-hint").textContent, /0,67:1 heißt nur 0,67 g Fett je 1 g Eiweiß\+KH – weniger Fett als Eiweiß\+KH/);
  assert.ok($(w, "verordnung-summary").querySelector(".note.warn"), "Warnung über den Kennzahlen");
  ri.value = "1,5"; fire(w, ri, "input");
  assert.equal($(w, "ratio-hint"), null, "kein Hinweis bei Werten ab 1:1");
  assert.equal($(w, "verordnung-summary").querySelector(".note.warn"), null);
  ri.value = "1:1,5"; fire(w, ri, "input"); // alte Schreibweise wird weiterhin verstanden
  assert.match($(w, "rx-chip").getAttribute("aria-label"), /^0,67:1 /);
  assert.ok(Math.abs(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.ratio - 2 / 3) < 1e-9);
  c = openRecipe(w, "Compleat");
  assert.match(c.querySelector(".ratio-pill").textContent, /^0,6[67] : 1$/);
  fire(w, $(w, "detail-close"));
  ri.value = "1"; fire(w, ri, "input");
  // Backup sichern (Datei) und auf einem anderen Gerät laden
  let blob = null; w.URL.createObjectURL = (bl) => { blob = bl; return "blob:x"; }; w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () {};
  fire(w, $(w, "export-btn"));
  for (let i = 0; i < 20 && !blob; i++) await new Promise(r => setTimeout(r, 5));
  const json = await new Promise(res => { const rd = new w.FileReader(); rd.onload = () => res(rd.result); rd.readAsText(blob); });
  assert.equal($(w, "export-text"), null, "kein Backup als Text mehr");
  const w2 = boot(), fi = $(w2, "import-file");
  Object.defineProperty(fi, "files", { configurable: true, value: [new w2.File([json], "backup.json")] });
  fire(w2, fi, "change");
  const st2 = () => JSON.parse(w2.localStorage.getItem("ketoplaner.v5"));
  for (let i = 0; i < 50 && st2().settings.ratio !== 1; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(st2().settings.ratio, 1);
});

test("Tagesplan: Slots folgen der Mahlzeitenzahl, Picker setzt Rezept, Summen stimmen", () => {
  const w = boot({ settings: { mctShare: 0.1 } });
  fire(w, $(w, "tab-heute"));
  let hc = $(w, "heute-content");
  assert.equal(hc.querySelectorAll(".slot.empty-slot").length, 5);
  fire(w, hc.querySelector("[data-pick=\"0\"]"));
  assert.equal($(w, "picker-overlay").hidden, false);
  // Auswahl zeigt je Rezept kcal, Volumen der Mahlzeit, kcal/ml und Eiweiß (eigene Zeile)
  assert.ok([...w.document.querySelectorAll("#picker-list .pick-meta")].every(m => /kcal · (ca\.|▲) [\d.]+ ml · \d,\d kcal\/mlEiweiß/.test(m.textContent)), "Volumen und kcal/ml in der Auswahl");
  assert.ok(![...w.document.querySelectorAll("#picker-list .pick-meta")].some(m => /Rapsöl|Butter|KetoCal/.test(m.textContent)), "keine Fettbasis in der grauen Zeile der Auswahl");
  fire(w, [...w.document.querySelectorAll("#picker-list .pick-row")].find(b => /^Hendl & Brokkoli/.test(b.querySelector(".pick-name").textContent)));
  hc = $(w, "heute-content");
  assert.equal(hc.querySelectorAll(".slot:not(.empty-slot)").length, 1);
  const kcalTile = [...hc.querySelectorAll("#day-sums .dstat")][0].querySelector(".v").textContent;
  assert.ok(Math.abs(parseFloat(kcalTile) - 139) <= 2, "Tagessumme kcal: " + kcalTile);
  assert.match(ingText(hc.querySelector(".zp-row.slot")), / · Rapsöl [\d,]+ g · MCT-Öl 1,2 g$/, "Öl steht als normale Zutat am Ende der Zutatentabelle");
  assert.match(ingText(hc.querySelector(".zp-row.slot")), /^Hühnerbrust [\d,]+ g · Broccoli gekocht [\d,]+ g · Wasser [\d,]+ ml · /, "kurze Namen, roh/gekocht bleibt, Wasser in ml");
  // Eine Zeitleiste: Mahlzeiten mit Uhrzeit und „tauschen“; Werkzeugzeile mit Uhrzeiten, Drucken, Leeren; keine Emojis
  assert.ok(hc.querySelector(".zp-row.slot .zp-time") && hc.querySelector('.zp-row.slot [data-pick="0"]') && hc.querySelector("#zp-toggle") && hc.querySelector("#print-day") && hc.querySelector("#clear-day"));
  assert.equal(hc.querySelector(".zp-row.slot [data-pick]").textContent, "tauschen");
  assert.equal(hc.querySelector("[data-clear]"), null, "Leeren einer Mahlzeit steht im Auswahlfenster");
  assert.equal(hc.querySelectorAll(".tile.slot").length, 0, "keine doppelte Mahlzeitenliste mehr");
  // „tauschen“ → Auswahl „Rezept für 7:00“ mit „Leeren“ (rot) → Mahlzeit leer, Rückgängig stellt sie wieder her
  fire(w, hc.querySelector('.zp-row.slot [data-pick="0"]'));
  assert.equal($(w, "picker-title").textContent, "Rezept für 7:00");
  assert.equal($(w, "picker-clear").hidden, false);
  fire(w, $(w, "picker-clear"));
  assert.equal($(w, "picker-overlay").hidden, true);
  assert.equal($(w, "heute-content").querySelectorAll(".slot.empty-slot").length, 5, "Leeren leert die Zeile");
  assert.match($(w, "toast").textContent, /Mahlzeit 1 geleert/);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.equal($(w, "heute-content").querySelectorAll(".slot:not(.empty-slot)").length, 1, "Rückgängig");
  fire(w, $(w, "heute-content").querySelector('[data-pick="0"]')); fire(w, $(w, "picker-clear"));
  hc = $(w, "heute-content");
  fire(w, hc.querySelector('.empty-slot[data-pick="0"]'));
  assert.equal($(w, "picker-clear").hidden, true, "bei offener Mahlzeit kein Leeren");
  fire(w, $(w, "picker-close"));
  // Plan leeren ohne Rückfrage, mit Rückgängig
  fire(w, hc.querySelector('[data-pick="1"]'));
  fire(w, [...w.document.querySelectorAll("#picker-list .pick-row")].find(b => /^Hendl & Brokkoli/.test(b.querySelector(".pick-name").textContent)));
  w.confirm = () => { throw new Error("keine Rückfrage mehr"); };
  fire(w, $(w, "clear-day"));
  assert.equal($(w, "heute-content").querySelectorAll(".slot.empty-slot").length, 5, "geleert");
  assert.match($(w, "toast").textContent, /Tagesplan geleert/);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.equal($(w, "heute-content").querySelectorAll(".slot:not(.empty-slot)").length, 1, "Rückgängig stellt den Plan wieder her");
  // Mahlzeiten pro Tag: nur 3, 4 oder 5 wählbar
  assert.deepEqual([...w.document.querySelectorAll("#mahlzeiten-ctl button")].map(b => b.textContent), ["3", "4", "5"]);
  assert.equal($(w, "set-mahlzeiten"), null, "kein freies Zahlenfeld mehr");
  fire(w, w.document.querySelector('#mahlzeiten-ctl button[data-mahl="3"]'));
  assert.ok(w.document.querySelector('#mahlzeiten-ctl button[data-mahl="3"]').classList.contains("active"));
  assert.equal($(w, "heute-content").querySelectorAll(".slot").length, 3);
  assert.equal(w.document.querySelectorAll("#heute-content .zp-row.water").length, 3, "3 Mahlzeiten: zwei Pausen + Abendgabe");
  const vols = [...w.document.querySelectorAll("#heute-content .zp-row.meal:not(.empty-slot) .zp-vol")];
  vols.forEach(v => { const ml = numDe(v.firstChild.textContent.replace(/ ml.*/, "").replace(/[^\d,]/g, "")); assert.equal(v.classList.contains("big"), ml > 200 + 0.5, v.textContent); });
});

test("Flüssigkeit: Tagesmenge über das Verhältnis Kalorien : Flüssigkeit, wächst mit den Kalorien; Wasser zwischen den Mahlzeiten; Höchstdichte", () => {
  // Alte Einstellungen (eigene Tagesmenge, Modus „in den Mahlzeiten“) werden beim Start umgestellt
  const w = boot({ settings: { mctShare: 0, mahlzeiten: 4, weight: 8.5, kcal: 680, fluidMl: 850, wasserModus: "mahlzeit" } });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings;
  assert.ok(Math.abs(st().fluidRatio - 1.25) < 1e-9, "850 ml bei 680 kcal → 1 : 1,25");
  assert.equal(st().fluidMl, undefined); assert.equal(st().wasserModus, undefined);
  assert.equal($(w, "set-fluidratio").value, "1,25"); assert.equal($(w, "set-fluidday").value, "850");
  assert.equal($(w, "set-fluidratio").parentElement.querySelector(".unit.pre").textContent, "1 :");
  // keine eigenen Seiten und Schalter mehr
  ["wasser-modus-ctl", "set-dichte", "fluid-summary", "mct-share-ctl"].forEach(id => assert.equal($(w, id), null, id));
  assert.equal(w.document.querySelector('[data-vg="fluessigkeit"], [data-vg="oel"]'), null);
  // Ansicht: Tagesmenge ohne Verhältnis, Übersicht mit Wassergaben und Richtwert
  const vrow = [...$(w, "vo-view").querySelectorAll(".vo-row")].find(r => /Flüssigkeit pro Tag/.test(r.textContent));
  assert.equal(vrow.textContent, "Flüssigkeit pro Tagwächst mit den Kalorien850 ml");
  assert.match(fact(w, "verordnung-summary", "gabe"), /^Wasser oder Teeca\. 4 × \d+ mlungesüßt, zwischen den Mahlzeiten/);
  assert.match(fact(w, "verordnung-summary", "richtwert"), /^Richtwert Flüssigkeit850 mlnach Gewicht · 100 ml\/kg/);
  assert.match($(w, "rx-chip").getAttribute("aria-label"), /850 ml\/Tag · Wasser oder Tee \(ungesüßt\) zwischen den Mahlzeiten: ca\. \d × \d+ ml/);
  const volOf = (cc) => numDe([...cc.querySelectorAll(".pane[data-pane=mahlzeit] .dstat")].find(t => /Volumen/.test(t.textContent)).querySelector(".v").textContent.replace(/[^\d,.]/g, ""));
  // Rezept: Wasser bis etwa 1,5 kcal/ml verringert, Verhältnis Nahrung : Wasser sichtbar, Rest als Wassergaben
  let c = openRecipe(w, "Hendl & Erbsen");
  const water0 = kitchenRows(c)["Wasser"];
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .ratio-line").textContent, /^Fertig \d+ ml für 17\d kcal \(Nahrung \d+ g \+ Wasser \d+ ml\) – bei mehr Kalorien wächst alles im gleichen Verhältnis$/);
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .fluid-line").textContent, /Wasser so weit verringert, dass die Mahlzeit 1,5 kcal\/ml hat, der Rest der Tagesmenge kommt als Wassergaben/);
  assert.ok(Math.abs(171 / volOf(c) - 1.5) < 0.04, "ca. 1,5 kcal/ml: " + volOf(c));
  assert.match(rechnenText(c), /Mahlzeiten 4 × \d+ ml \+ 4 × \d+ ml Wasser oder Tee \(ungesüßt\) ca\. \d+ ml am Tag/);
  assert.ok(Math.abs(ratioOf(c) - 1.8) <= 0.02);
  fire(w, $(w, "detail-close"));
  // Kalorien steigern: Tagesmenge und Rezept-Wasser wachsen im gleichen Maß
  const k = $(w, "set-kcal"); k.value = "850"; fire(w, k, "input");
  assert.equal($(w, "set-fluidday").value, "1063", "850 kcal × 1,25");
  assert.equal($(w, "set-fluidratio").value, "1,25", "Verhältnis bleibt");
  c = openRecipe(w, "Hendl & Erbsen");
  assert.ok(Math.abs(kitchenRows(c)["Wasser"] / water0 - 1.25) < 0.03, water0 + " → " + kitchenRows(c)["Wasser"]);
  fire(w, $(w, "detail-close"));
  // Gemüsereicher Brei: Wasser nur bis zum Mindestwasser zum Pürieren (Annahme 30 ml, Küche änderbar)
  const portionWater = (cc) => +/Wasser (\d+) ml\)/.exec(cc.querySelector(".pane[data-pane=mahlzeit] .ratio-line").textContent)[1];
  c = openRecipe(w, "Hendl & Brokkoli");
  assert.equal(portionWater(c), 30);
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .fluid-line").textContent, /Wasser verringert, aber mindestens 30 ml zum Pürieren \(Küche\)/);
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .ing-list").textContent, /mindestens zum Pürieren/);
  fire(w, $(w, "detail-close"));
  // Milchreis-Glas mit Streichgenuss: wird ohne Wasser gegeben – keine Wasser-Zeile, obwohl dichter als 1,5 kcal/ml
  // kcal/ml steht in der Rezeptliste und in der Detailansicht unter „Volumen“
  assert.ok(tiles(w).every(t => /kcal · \d+ ml · \d,\d kcal\/ml/.test(t.querySelector(".tile-stats").textContent)), "kcal/ml in jeder Kachel");
  assert.match(tiles(w).find(t => /^Milchreis & Streich/.test(t.querySelector(".tile-name").textContent)).querySelector(".tile-stats").textContent, / 2,2 kcal\/mlEiweiß/);
  c = openRecipe(w, "Milchreis & Streichgenuss");
  assert.equal([...c.querySelectorAll(".pane[data-pane=mahlzeit] .dstat .l")].find(l => /Volumen/.test(l.textContent)).textContent, "Volumen · 2,2 kcal/ml");
  assert.deepEqual(Object.keys(kitchenRows(c)), ["SPAR Natur*pur Bio-Milchreis", "Streichgenuss (Schärdinger)"]);
  assert.equal(portionWater(c), 0);
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .fluid-line").textContent, /zum Löffeln, ohne Wasser zubereitet, der Rest der Tagesmenge kommt als Wassergaben/);
  fire(w, $(w, "detail-close"));
  assert.equal($(w, "set-brei-wasser").placeholder, "30");
  const bw = $(w, "set-brei-wasser"); bw.value = "45"; fire(w, bw, "input");
  assert.equal(st().breiWasserMin, 45);
  c = openRecipe(w, "Hendl & Brokkoli"); assert.equal(portionWater(c), 45); fire(w, $(w, "detail-close"));
  assert.match($(w, "kitchen-own").textContent, /Brei mindestens 45 ml Wasser/);
  bw.value = ""; fire(w, bw, "input"); assert.equal(st().breiWasserMin, undefined);
  // Tagesmenge eintippen → Verhältnis; Verhältnis („1:1“) eintippen → Tagesmenge
  const fd = $(w, "set-fluidday"); fd.value = "1000"; fire(w, fd, "input");
  assert.ok(Math.abs(st().fluidRatio - 1000 / 850) < 1e-9); assert.equal($(w, "set-fluidratio").value, "1,18");
  const fr = $(w, "set-fluidratio"); fr.value = "1:1"; fire(w, fr, "input");
  assert.equal(st().fluidRatio, 1); assert.equal($(w, "set-fluidday").value, "850");
  fr.value = "1:"; fire(w, fr, "input"); assert.equal(st().fluidRatio, 1, "unvollständige Eingabe ändert nichts");
  // Kalorien senken → unter dem Richtwert nach Gewicht: gelber Hinweis (Ansicht und Bearbeiten)
  assert.ok($(w, "fluid-low-edit").hidden);
  k.value = "600"; fire(w, k, "input");
  assert.ok(!$(w, "fluid-low-edit").hidden);
  assert.match($(w, "fluid-low-edit").textContent, /^Flüssigkeit liegt unter dem Richtwert nach Gewicht \(850 ml\)/);
  assert.ok($(w, "vo-view").querySelector(".note.attn.fluid-low"));
  // „Richtwert 850“ wie „Vorschlag“ bei den Kalorien: setzt die Tagesmenge auf den Richtwert, Hinweis und Link verschwinden
  assert.ok(!$(w, "reset-fluidday").hidden); assert.equal($(w, "reset-fluidday").textContent, "Richtwert 850");
  fire(w, $(w, "reset-fluidday"));
  assert.equal($(w, "set-fluidday").value, "850"); assert.ok(Math.abs(st().fluidRatio - 850 / 600) < 1e-9);
  assert.ok($(w, "fluid-low-edit").hidden); assert.ok($(w, "reset-fluidday").hidden);
  assert.equal($(w, "vo-view").querySelector(".note.attn.fluid-low"), null);
  // Energiedichte: Compleat & KetoCal hätte mit Rezept-Wasser > 2 kcal/ml – die App füllt bis 1,5 kcal/ml auf
  const w3 = boot({ settings: { mctShare: 0, mahlzeiten: 4, weight: 8.5, kcal: 750, ratio: 1.5 } });
  let c3 = openRecipe(w3, "Compleat & KetoCal");
  assert.ok(Math.abs(volOf(c3) - 188 / 1.5) <= 2, "Volumen ≈ 125 ml: " + volOf(c3));
  assert.match(c3.querySelector(".pane[data-pane=mahlzeit] .ing-list").textContent, /1,5 kcal\/ml/);
  assert.match(c3.querySelector(".pane[data-pane=mahlzeit]").textContent, /Wasser so weit erhöht, dass die Mahlzeit 1,5 kcal\/ml hat/);
  fire(w3, $(w3, "detail-close"));
  // Verordnung › Bearbeiten: Energie je ml Mahlzeit – leer = Vorschlag 1,5, eigener Wert mit Link zurück zum Vorschlag
  assert.equal($(w3, "set-kcalml").value, ""); assert.equal($(w3, "set-kcalml").placeholder, "1,5");
  assert.equal($(w3, "src-kcalml").textContent, "Vorschlag · Rest als Wassergaben"); assert.ok($(w3, "reset-kcalml").hidden);
  assert.match($(w3, "vo-view").textContent, /Energie je ml MahlzeitVorschlag · Rest als Wassergaben1,5 kcal\/ml/);
  const km = $(w3, "set-kcalml"); km.value = "1,2"; fire(w3, km, "input");
  assert.equal(JSON.parse(w3.localStorage.getItem("ketoplaner.v5")).settings.maxDichte, 1.2);
  assert.equal($(w3, "src-kcalml").textContent, "eigener Wert"); assert.ok(!$(w3, "reset-kcalml").hidden); assert.equal($(w3, "reset-kcalml").textContent, "Vorschlag 1,5");
  c3 = openRecipe(w3, "Compleat & KetoCal");
  assert.ok(Math.abs(volOf(c3) - 188 / 1.2) <= 3, "bei 1,2 kcal/ml ≈ 157 ml: " + volOf(c3));
  fire(w3, $(w3, "detail-close"));
  fire(w3, $(w3, "reset-kcalml"));
  assert.equal(JSON.parse(w3.localStorage.getItem("ketoplaner.v5")).settings.maxDichte, ""); assert.equal($(w3, "set-kcalml").value, ""); assert.ok($(w3, "reset-kcalml").hidden);
  // Ein früher eingestellter Wert gilt weiter
  const w4 = boot({ settings: { mctShare: 0, mahlzeiten: 4, weight: 8.5, kcal: 750, ratio: 1.5, maxDichte: 2 } });
  const c4 = openRecipe(w4, "Compleat & KetoCal");
  assert.ok(volOf(c4) >= 90 && volOf(c4) <= 100, "bei 2 kcal/ml ≈ 94 ml: " + volOf(c4));
  assert.equal(c4.querySelector(".ratio-pill").textContent, "1,50 : 1");
});

test("Heute → Zeitplan: Uhrzeiten aus erster und letzter Mahlzeit, Wasser in der Pausenmitte und vor dem Schlafen, Menge nach Tagesziel, Hinweise", () => {
  const plan = [0, 1, 2, 3].map(() => ({ key: "std:Compleat & KetoCal" }));
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0 }, dayPlan: plan });
  fire(w, $(w, "tab-heute"));
  let hc = $(w, "heute-content");
  assert.ok(hc.firstElementChild.classList.contains("zeitplan"), "Zeitplan steht oben");
  const times = () => [...$(w, "heute-content").querySelectorAll(".zp-row .zp-time")].map(e => e.textContent);
  assert.deepEqual(times(), ["7:00", "8:45", "10:30", "12:15", "14:00", "15:45", "17:30", "18:45", "20:00"]);
  assert.deepEqual([...hc.querySelectorAll(".zp-row")].slice(-2).map(r => r.textContent), ["18:45" + [...hc.querySelectorAll(".zp-row.water .zp-txt")].pop().textContent + "ändern", "20:00Schlafen"]);
  assert.match(hc.querySelector(".zp-row.water:nth-last-child(2) .zp-txt").textContent, /^Wasser oder Tee \(ungesüßt\) vor dem Schlafen\d+ ml · ca\. 10 min · Schlafen 20:00$/, "Abendgabe vor dem Schlafen (Schlafen dort nur in der knappsten Stufe sichtbar), danach eigene Zeile Schlafen");
  assert.equal(hc.querySelector(".zp-row.water .zp-sleep").title, "Schlafen 20:00");
  assert.equal($(w, "zp-erste").value, "07:00"); assert.equal($(w, "zp-letzte").value, "17:30"); assert.equal($(w, "zp-schlaf").value, "20:00");
  assert.ok(hc.querySelector(".zp-set").hidden, "Uhrzeiten eingeklappt");
  // Abstand kurz und in eigenem .dt-int (wird bei knapper Zeile als Ganzes ausgeblendet)
  assert.equal(hc.querySelector(".day-tools .dt-span").textContent, "7:00–17:30");
  assert.equal(hc.querySelector(".day-tools .dt-int").textContent, "· alle 3:30 h");
  const w45 = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, zpErste: "07:00", zpLetzte: "09:15", view: "heute" } });
  assert.equal(w45.document.querySelector(".day-tools .dt-int").textContent, "· alle 45 min", "unter einer Stunde in Minuten");
  const w238 = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 5, weight: 8.5, zpErste: "07:00", zpLetzte: "17:30", view: "heute" } });
  assert.equal(w238.document.querySelector(".day-tools .dt-int").textContent, "· alle 2:38 h");
  assert.deepEqual([...hc.querySelectorAll(".day-tools .tlink")].map(b => b.textContent), ["Uhrzeiten", "Drucken", "Leeren"]);
  fire(w, $(w, "zp-toggle"));
  hc = $(w, "heute-content");
  assert.ok(!hc.querySelector(".zp-set").hidden, "⏰ klappt die Uhrzeiten auf");
  const waters = [...hc.querySelectorAll(".zp-row.water .zp-wmeta")].map(e => e.textContent.replace(/ · Schlafen .*$/, ""));
  assert.equal(waters.length, 4, "3 Pausen + 1 Abendgabe");
  assert.ok(waters.every(x => x === waters[0] && /^\d+ ml · ca\. \d+ min$/.test(x)), waters.join(" | "));
  assert.match(hc.querySelector(".zp-row.meal").textContent, /^7:00Compleat & KetoCal125 ml · ca\. 25 min/, "Menge und Sondierdauer (≈ 5 ml/min)");
  assert.equal(hc.querySelector(".zp-row.meal .zp-warn"), null, "ohne Warnung keine Warnzeile");
  // kcal/Eiweiß je Mahlzeit nur, wenn Platz ist (Klasse „more“ von fitHeute; jsdom misst nicht → kompakt)
  assert.match(hc.querySelector(".zp-row.meal .zp-more").textContent, /^ · \d+ kcal · Eiweiß [\d,]+ g$/);
  const ingTxt = ingText(hc.querySelector(".zp-row.meal"));
  assert.match(ingTxt, /^Ketocal 3:1 [\d,]+ g · Compleat [\d,]+ g · Wasser [\d,]+ ml$/, ingTxt);
  assert.doesNotMatch(ingTxt, /,0 g/, "Gramm ohne „,0“");
  assert.ok(!/roomy|more|tight/.test(hc.querySelector(".zp-list").className), "ohne Messung bleibt es bei der Grundstufe");
  // Wassergaben zweizeilig wie die Mahlzeiten: Name, darunter grau Menge und Dauer (etwa 15 ml pro Minute, mindestens 5 Minuten)
  assert.match(hc.querySelector(".zp-row.water .zp-txt").textContent, /^Wasser oder Tee \(ungesüßt\)\d+ ml · ca\. \d+ min$/);
  assert.match(hc.querySelector(".zp-row.water .zp-time").textContent, /^\d+:\d\d$/);
  assert.equal(hc.querySelector(".zp-row.water .zp-wmin"), null, "keine Minuten mehr rechts");
  assert.equal(hc.querySelector(".zp-row.water .zp-wname").textContent, "Wasser oder Tee (ungesüßt)");
  assert.ok(hc.querySelector(".zp-row.water .zp-wname + .zp-wmeta"), "Menge und Dauer in der zweiten Zeile");
  const tot = numDe(fluidStat(w).querySelector(".v").textContent.replace(/[^\d.,]/g, ""));
  assert.ok(Math.abs(tot - 850) <= 10, "Tagessumme ≈ 850: " + tot);
  assert.equal(hc.querySelectorAll(".zeitplan .hint.warn").length, 0, "keine Warnung bei 3 h 30 min Abstand");
  // Letzte Mahlzeit früher → Abstand 2 h → Warnung
  let el = $(w, "zp-letzte"); el.value = "13:00"; fire(w, el, "change");
  assert.match($(w, "heute-content").querySelector(".zeitplan").textContent, /Nur 2 h Abstand/);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.zpLetzte, "13:00");
  // Letzte Mahlzeit spät → zu knapp vor dem Schlafen
  el = $(w, "zp-letzte"); el.value = "19:00"; fire(w, el, "change");
  assert.match($(w, "heute-content").querySelector(".zeitplan").textContent, /nur 1 h vor dem Schlafen/);
  // Ohne Schlafenszeit: keine Abendgabe, kein Mond
  el = $(w, "zp-schlaf"); el.value = ""; fire(w, el, "change");
  hc = $(w, "heute-content");
  assert.equal(hc.querySelectorAll(".zp-row.water").length, 3);
  assert.equal(hc.querySelectorAll(".zp-row.sleep").length, 0);
  assert.equal($(w, "zp-spuel"), null, "kein Spülen – der Schlauch wird abgenommen und separat gespült");
  assert.doesNotMatch($(w, "heute-content").textContent, /spül/i);
  // Ohne gewählte Rezepte: geschätzte Mengen, Tipp auf eine Mahlzeit öffnet die Rezeptwahl
  const w2 = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0 } });
  fire(w2, $(w2, "tab-heute"));
  const hz = $(w2, "heute-content");
  assert.match(hz.querySelector(".zp-row.meal").textContent, /^7:00Mahlzeit 1 · offenwählen$/);
  assert.match(hz.querySelector(".zp-row.meal").title, /Menge geschätzt: ca\. \d+ ml/, "geschätzte Menge im Tooltip");
  assert.match(fluidStat(w2).querySelector(".v").textContent, /^ca\. /, "offene Mahlzeiten geschätzt");
  fire(w2, hz.querySelector('.empty-slot[data-pick="1"]'));
  assert.equal($(w2, "picker-overlay").hidden, false);
});

test("Anpassen: Statuszeile mit Zurücksetzen – Fleisch nur in der Ansicht, MCT-Anteil gilt für alle Rezepte", () => {
  const w = boot({ settings: { mctShare: 0.1, mahlzeiten: 5 } });
  let c = openRecipe(w, "Hendl & Brokkoli");
  const st = () => c.querySelector(".pane[data-pane=anpassen] .portion-line").textContent;
  assert.match(st(), /^Wie im Rezept · Fleisch gilt nur in dieser Ansicht · der MCT-Anteil ist die Vorgabe für alle Rezepte$/);
  assert.deepEqual([...c.querySelectorAll(".pane[data-pane=anpassen] .overline")].map(o => o.textContent), ["Fleisch", "MCT-Anteil am Öl", "Standard-Rezept"]);
  assert.match(c.querySelector(".pane[data-pane=anpassen] .meat-swap .adj-text").textContent, /^Gilt nur für diese Ansicht/);
  assert.match(c.querySelector(".pane[data-pane=anpassen] .meat-swap.oil .adj-text").textContent, /^Gilt für alle Rezepte mit Öl, wie in der Verordnung/);
  // Fleisch tauschen → Statuszeile + ↺ wie im Rezept
  fire(w, c.querySelector('.meat-swap button[data-meat="rind"]')); c = $(w, "detail-content");
  assert.match(st(), /^Fleisch getauscht: Rind \(nur in dieser Ansicht\) · wie im Rezept$/);
  assert.ok([...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row")].some(r => /Rind/.test(r.textContent)), "Rind in der Tabelle");
  fire(w, c.querySelector(".meat-reset")); c = $(w, "detail-content");
  assert.match(st(), /^Wie im Rezept/);
  assert.ok([...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row")].some(r => /Hüh/.test(r.textContent)), "wieder Huhn");
  // MCT-Anteil ändern → gilt global (Vorgaben), Statuszeile nennt den Wert beim Öffnen, ↺ stellt ihn wieder her
  fire(w, c.querySelector('.meat-swap button[data-mcts="30"]')); c = $(w, "detail-content");
  assert.match(st(), /^MCT-Anteil 30 % statt 10 % – gilt für alle Rezepte \(Vorgaben\) · zurück auf 10 %$/);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.mctShare, 0.3);
  fire(w, c.querySelector(".mct-reset")); c = $(w, "detail-content");
  assert.match(st(), /^Wie im Rezept/);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.mctShare, 0.1);
  // Neu öffnen mit 30 %: dann ist 30 % der Bezug (nichts zum Zurücksetzen)
  fire(w, c.querySelector('.meat-swap button[data-mcts="30"]'));
  fire(w, $(w, "detail-close"));
  c = openRecipe(w, "Hendl & Brokkoli");
  assert.match(st(), /^Wie im Rezept/);
});

test("Overlays frieren den Hintergrund ein (body.modal-open) und geben ihn beim Schließen wieder frei", () => {
  const w = boot({ settings: { mctShare: 0 } });
  const body = w.document.body;
  let c = openRecipe(w, "Hendl & Zucchini");
  assert.ok(body.classList.contains("modal-open"));
  fire(w, c.querySelector("button[data-open-rec]")); // Geschwister-Rezept öffnet die Ansicht erneut – bleibt gesperrt
  assert.ok(body.classList.contains("modal-open"));
  fire(w, $(w, "detail-close"));
  assert.ok(!body.classList.contains("modal-open"), "nach dem Schließen frei");
  assert.equal(body.style.top, "");
  // Detail → Editor: Detail schließt, Editor hält die Sperre; Editor schließen gibt frei
  c = openRecipe(w, "Hendl & Zucchini");
  fire(w, c.querySelector("#edit-btn"));
  assert.ok($(w, "detail-overlay").hidden && !$(w, "compose-overlay").hidden);
  assert.ok(body.classList.contains("modal-open"), "Editor hält die Sperre");
  fire(w, $(w, "compose-close"));
  assert.ok(!body.classList.contains("modal-open"));
});

test("Wassergaben: gleichen die Mahlzeiten aus; vergangene bleiben, der Rest verteilt sich auf die offenen; eigene Menge; Neu aufteilen", () => {
  const w = boot({
    settings: { kcal: 752, ratio: 1.5, mahlzeiten: 4, weight: 9.2, mctShare: 0, view: "heute" },
    dayPlan: ["Compleat & KetoCal", "KetoCal & Pre Apta", "HiPP Hühnchen & Öl", "Compleat & KetoCal"].map(n => ({ key: "std:" + n })),
  });
  const rows = () => [...w.document.querySelectorAll("#heute-content .zp-row.water")];
  const gifts = () => rows().map(r => parseInt(r.querySelector(".zp-wmeta").textContent, 10));
  const done = () => rows().map(r => r.classList.contains("done"));
  const log = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.giftLog;
  const note = () => w.document.querySelector("#heute-content .gift-note");
  const pick = (i, name) => {
    fire(w, w.document.querySelector('#heute-content [data-pick="' + i + '"]'));
    fire(w, [...w.document.querySelectorAll("#picker-list .pick-row")].find(b => b.querySelector(".pick-name").textContent.startsWith(name)));
  };
  const setGift = (k, v) => { fire(w, rows()[k]); $(w, "gift-in").value = String(v); fire(w, $(w, "gift-ok")); };
  // Morgens, ähnliche Mahlzeiten: fast gleichmäßig, nichts festgehalten
  assert.deepEqual(gifts(), [135, 135, 130, 135]); assert.deepEqual(done(), [false, false, false, false]);
  assert.equal(log(), undefined); assert.equal(note(), null);
  assert.match($(w, "day-sums").querySelector(".dstat:nth-child(3)").title, /^Mahlzeiten \d+ ml \+ Wasser 535 ml$/);
  // Ausgleich: nach einer Mahlzeit mit viel Flüssigkeit (Milchreis & Öl um 14:00) ist die Gabe kleiner; gleiche Mahlzeit,
  // gleiche Gabe – auch vor dem Schlafen. Das ist die Vorgabe – kein Hinweis, nichts festgehalten.
  pick(2, "Milchreis & Öl");
  assert.deepEqual(gifts(), [135, 135, 105, 135]); assert.equal(note(), null); assert.equal(log(), undefined);
  assert.match($(w, "day-sums").querySelector(".dstat:nth-child(3)").title, /^Mahlzeiten \d+ ml \+ Wasser 510 ml$/);
  // … und nach einer mit wenig Flüssigkeit (gelöffelter Milchreis um 7:00) größer
  pick(0, "Milchreis & Streichgenuss");
  assert.deepEqual(gifts(), [165, 135, 105, 135]);
  pick(0, "Compleat & KetoCal");
  assert.deepEqual(gifts(), [135, 135, 105, 135]);
  // Kopfzeile nennt den Durchschnitt mit „ca.“, weil die Gaben nicht alle gleich groß sind
  assert.match($(w, "rx-chip").getAttribute("aria-label"), /zwischen den Mahlzeiten: ca\. 4 × 125 ml/);
  // 13:00 (App wird zurückgeholt): die Gaben um 8:45 und 12:15 sind vorbei und werden festgehalten
  w.__planNowMin = 13 * 60; fire(w, w.document, "visibilitychange");
  assert.deepEqual(done(), [true, true, false, false]);
  assert.deepEqual(log().ml, [135, 135, null, null]);
  assert.equal(note(), null, "entspricht noch der Vorgabe – kein Hinweis");
  // Auch die vergangenen Mahlzeiten (7:00 und 10:30) stehen grau, die kommenden nicht
  const mealsDone = () => [...w.document.querySelectorAll("#heute-content .zp-row.meal")].map(r => r.classList.contains("done"));
  assert.deepEqual(mealsDone(), [true, true, false, false]);
  assert.match(rows()[0].querySelector(".zp-wmeta").textContent, /^135 ml · ca\. 10 min$/, "vergangene Gabe zeigt die Dauer wie die Mahlzeiten");
  // Eine vergangene Mahlzeit ändert sich nachträglich (10:30 war der gelöffelte Milchreis): die Gabe um 12:15 ist schon
  // gegeben und bleibt bei 135 ml (Vorgabe wären 165), nur die zwei offenen Gaben nehmen den Rest auf
  pick(1, "Milchreis & Streichgenuss");
  assert.deepEqual(gifts(), [135, 135, 120, 150]);
  assert.match(note().textContent, /^Vergangene und eigene Mengen bleiben, der Rest ist auf die 2 offenen Gaben verteilt\. Neu aufteilen$/);
  // Eigene Menge für die Gabe um 15:45: Tipp auf die Zeile, 150 ml – die letzte Gabe bekommt den Rest
  fire(w, rows()[2]);
  assert.equal($(w, "gift-in").value, "120");
  $(w, "gift-in").value = "150"; fire(w, $(w, "gift-ok"));
  assert.deepEqual(gifts(), [135, 135, 150, 115]);
  assert.ok(rows()[2].classList.contains("own")); assert.deepEqual(log().own, [false, false, true, false]);
  // … und wieder zurück in die Verteilung: „zurücksetzen“ rechts in der Zeile (oder im Mengenfeld)
  assert.deepEqual(rows().map(r => r.querySelector(".slot-act").textContent), ["ändern", "ändern", "zurücksetzen", "ändern"]);
  fire(w, rows()[2].querySelector("[data-gift-reset]"));
  assert.deepEqual(gifts(), [135, 135, 120, 150]);
  setGift(2, 150);
  fire(w, rows()[2]); fire(w, $(w, "gift-own-reset"));
  assert.deepEqual(gifts(), [135, 135, 120, 150]);
  // Auch eine vergangene Gabe lässt sich berichtigen (es wurden nur 100 ml gegeben)
  setGift(0, 100);
  assert.deepEqual(gifts(), [100, 135, 135, 165]);
  // Neu aufteilen: alles wieder nach der Vorgabe auf alle vier Gaben (ausgleichend)
  fire(w, $(w, "gift-reset"));
  assert.deepEqual(gifts(), [135, 165, 105, 135]); assert.equal(note(), null);
  assert.deepEqual(done(), [true, true, false, false]);
  // Eigene Menge für die letzte Gabe: die andere offene bekommt den Rest
  setGift(3, 80);
  assert.deepEqual(gifts(), [135, 165, 155, 80]);
  // Abends, wenn alles vorbei ist, zeigt der Plan schon den nächsten Tag: nichts festgehalten, alles nach der Vorgabe –
  // auch wenn man jetzt für morgen alle Mahlzeiten neu einplant; eine eigene Menge gilt dann für morgen
  w.__planNowMin = 21 * 60; fire(w, w.document, "visibilitychange");
  assert.deepEqual(done(), [false, false, false, false]); assert.deepEqual(mealsDone(), [false, false, false, false]);
  assert.deepEqual(gifts(), [135, 165, 105, 135]); assert.equal(note(), null);
  setGift(0, 100);
  assert.deepEqual(gifts(), [100, 175, 115, 145]);
  { const t = new Date(); t.setDate(t.getDate() + 1); assert.equal(log().day, t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-" + String(t.getDate()).padStart(2, "0")); }
  fire(w, rows()[0].querySelector("[data-gift-reset]"));
  assert.deepEqual(gifts(), [135, 165, 105, 135]);
  // Neuer Tag (anderes Datum im Merkzettel): alles wieder offen und nach der Vorgabe
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5")); st.settings.giftLog = { day: "2000-01-01", sig: "525,735,945,1125", ml: [100, 100, null, 80], own: [false, false, false, true] };
  const w2 = boot(st);
  assert.deepEqual([...w2.document.querySelectorAll("#heute-content .zp-row.water")].map(r => parseInt(r.querySelector(".zp-wmeta").textContent, 10)), [135, 165, 105, 135]);
});

test("Erinnerungen stumm schalten: Glocke im Tagesplan, leerer Plan an den Dienst, bleibt stumm bis zum Wiedereinschalten", async () => {
  const posts = [];
  const pre = (win) => {
    // Gerät, das Push kann und angemeldet ist; der Dienst wird mitgeschnitten
    const sub = { endpoint: "https://push.example/abc", toJSON: () => ({ endpoint: "https://push.example/abc", keys: { p256dh: "x", auth: "y" } }) };
    Object.defineProperty(win.navigator, "serviceWorker", { value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => sub } }), addEventListener() {}, register: async () => ({}) }, configurable: true });
    win.PushManager = function () {}; win.Notification = { permission: "granted", requestPermission: async () => "granted" };
    win.fetch = async (url, opt) => { posts.push({ url: String(url), body: opt && opt.body ? JSON.parse(opt.body) : null }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
  };
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const syncs = () => posts.filter(p => /\/api\/sync$/.test(p.url));
  const plan = { dayPlan: ["Compleat & KetoCal", "Compleat & KetoCal", "Compleat & KetoCal", "Compleat & KetoCal"].map(n => ({ key: "std:" + n })) };
  // Ohne eingeschaltete Erinnerungen: keine Glocke
  const w0 = boot(Object.assign({ settings: { mahlzeiten: 4, view: "heute" } }, plan), pre);
  assert.equal($(w0, "push-mute"), null);
  // Mit Erinnerungen: Glocke links in der Werkzeugzeile, nicht stumm
  const w = boot(Object.assign({ settings: { mahlzeiten: 4, view: "heute", pushOn: true } }, plan), pre);
  let bell = $(w, "push-mute");
  assert.ok(bell && !bell.classList.contains("muted")); assert.equal(bell.getAttribute("aria-pressed"), "false");
  assert.equal(w.document.querySelector("#heute-content .mute-note"), null);
  assert.deepEqual([...w.document.querySelectorAll("#heute-content .day-tools .tlink")].map(b => b.textContent), ["Erinnerungen stumm schalten", "Uhrzeiten", "Drucken", "Leeren"]);
  // Stumm: der Dienst bekommt sofort einen leeren Plan, der Tagesplan zeigt es gelb
  fire(w, bell); await wait(30);
  assert.equal(syncs().length, 1); assert.deepEqual(syncs()[0].body.items, []);
  bell = $(w, "push-mute");
  assert.ok(bell.classList.contains("muted")); assert.equal(bell.getAttribute("aria-pressed"), "true");
  assert.equal(w.document.querySelector("#heute-content .mute-note").textContent, "Erinnerungen auf diesem Gerät stumm");
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.pushMute, true);
  assert.match($(w, "push-status").textContent, /^Stumm geschaltet/);
  // Bleibt stumm – auch nach einer Planänderung und nach dem Neustart der App geht nichts hinaus
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  const w2 = boot(st, pre); await wait(1000);
  assert.ok($(w2, "push-mute").classList.contains("muted"));
  assert.ok(syncs().every(p => p.body.items.length === 0), "stumm: nie Erinnerungen an den Dienst");
  // Wieder einschalten: der aktuelle Plan geht hinaus (4 Mahlzeiten + 4 Gaben)
  const before = syncs().length;
  fire(w2, $(w2, "push-mute")); await wait(30);
  assert.equal(syncs().length, before + 1); assert.equal(syncs()[before].body.items.length, 8);
  assert.ok(!$(w2, "push-mute").classList.contains("muted"));
  assert.equal(w2.document.querySelector("#heute-content .mute-note"), null);
  assert.equal(JSON.parse(w2.localStorage.getItem("ketoplaner.v5")).settings.pushMute, undefined);
  // „stumm“ ist eine Einstellung nur dieses Geräts (wird nicht abgeglichen)
  assert.match(CODE, /SYNC_LOCAL_SETTINGS = \[[^\]]*"pushMute"/);
});

test("Milchreis & Öl: behält sein Wasser (sonst zu dick zum Sondieren), wird nicht auf 1,5 kcal/ml verringert", () => {
  const w = boot({ settings: { kcal: 752, ratio: 1.5, mahlzeiten: 4, mctShare: 0 } });
  const c = openRecipe(w, "Milchreis & Öl");
  // Blatt Tag = 4 Portionen: je Mahlzeit 76,5 g Milchreis, 15 g Rapsöl, 60 ml Wasser
  assert.deepEqual(kitchenRows(c), { "SPAR Natur*pur Bio-Milchreis": 306, "Rapsöl": 60, "Wasser": 240 });
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .ratio-line").textContent, /Wasser 60 ml\)/);
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .fluid-line").textContent, /Wasser wie im Rezept – weniger wäre zu dick zum Sondieren/);
  assert.ok(Math.abs(ratioOf(c) - 1.5) <= 0.02);
});

test("Zum Löffeln: eigene Gruppe, kein Wasser dazu, Tagesplan ohne Sondierdauer, eigene Rezepte über das Häkchen im Editor", () => {
  const w = boot({
    settings: { mctShare: 0, mahlzeiten: 4, view: "rezepte" },
    savedRecipes: [{ key: "cus:1", name: "Erdäpfelpüree", gabe: "loeffel", items: [{ food: "Kartoffel gekocht", grams: 40 }, { food: "Butter", grams: 10 }, { food: "Wasser", grams: 20 }] }],
    dayPlan: [{ key: "std:Milchreis & Streichgenuss" }, { key: "std:Milchreis & Öl" }, { key: null }, { key: null }],
  });
  // Gruppe „Zum Löffeln“ mit dem Standard-Rezept und dem eigenen; Kachel trägt den Hinweis
  clickChip(w, "Zum Löffeln");
  assert.deepEqual(tileNames(w).sort(), ["Erdäpfelpüree", "Milchreis & Streichgenuss"]);
  assert.ok(tiles(w).every(t => /zum Löffeln/.test(t.querySelector(".tile-badge").textContent)));
  clickChip(w, "Alle");
  assert.ok(!/zum Löffeln/.test(tiles(w).find(t => /^Milchreis & Öl/.test(t.querySelector(".tile-name").textContent)).querySelector(".tile-badge").textContent));
  // Detail: Hinweis im Kopf, Blatt Kochen ohne Spritzen und Sieb
  let c = openRecipe(w, "Milchreis & Streichgenuss");
  assert.match(c.querySelector(".dh-tags").textContent, /zum Löffeln/);
  const kochen = switchDetailTab(w, "zubereitung").querySelector(".pane[data-pane=zubereitung]");
  assert.match(kochen.querySelector(".fill-tiles").textContent, /LöffelGabe/);
  assert.ok(!/Spritzen|Sieb/.test(kochen.textContent));
  fire(w, $(w, "detail-close"));
  // Eigenes Löffel-Rezept: Wasser bleibt wie im Rezept (wird nicht auf 1,5 kcal/ml verdünnt)
  c = openRecipe(w, "Erdäpfelpüree");
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .fluid-line").textContent, /zum Löffeln, Wasser wie im Rezept, der Rest der Tagesmenge kommt als Wassergaben/);
  const volL = numDe([...c.querySelectorAll(".pane[data-pane=mahlzeit] .dstat")].find(t => /Volumen/.test(t.textContent)).querySelector(".v").textContent.replace(/[^\d,.]/g, ""));
  assert.ok(175 / volL > 1.6, "nicht verdünnt: " + volL + " ml");
  // Editor: Häkchen ist gesetzt; abwählen und speichern macht daraus wieder ein Sondenrezept
  fire(w, c.querySelector("#edit-btn"));
  const cb = $(w, "compose-content").querySelector("#compose-loeffel");
  assert.equal(cb.checked, true);
  cb.checked = false; fire(w, cb, "change");
  fire(w, $(w, "compose-content").querySelector("#compose-save"));
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).savedRecipes[0].gabe, undefined);
  cb.checked = true; fire(w, cb, "change");
  fire(w, $(w, "compose-content").querySelector("#compose-save"));
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).savedRecipes[0].gabe, "loeffel");
  fire(w, $(w, "compose-close"));
  // Tagesplan: Löffel-Mahlzeit ohne Sondierdauer, Sondenmahlzeit wie bisher
  w.document.querySelector('.tabbar [data-view="heute"]').click();
  const vols = [...w.document.querySelectorAll("#heute-content .zp-row.meal:not(.empty-slot) .zp-vol")].map(v => v.textContent);
  assert.match(vols[0], /^\d+ ml · zum Löffeln/); assert.ok(!/min/.test(vols[0]));
  assert.match(vols[1], /^\d+ ml · ca\. \d+ min/);
});

test("Kochen: Garzeiten-Hinweis nur bei gekochten Gerichten, nicht bei Angerührtem", () => {
  const w = boot({ settings: { mctShare: 0, mahlzeiten: 4 } });
  let c = openRecipe(w, "Compleat & KetoCal"); // öffnet mit 1 Tag = 4 Portionen
  assert.doesNotMatch(c.querySelector(".pane[data-pane=zubereitung]").textContent, /Garzeiten/);
  fire(w, $(w, "detail-close"));
  c = openRecipe(w, "Hendl & Brokkoli");
  assert.match(c.querySelector(".pane[data-pane=zubereitung]").textContent, /Garzeiten gelten für eine Portion/);
});

test("Editor (eigenes Rezept) im Detail-Layout: Kopf mit Name, zwei Blätter, Kacheln/Tabelle wie Mahlzeit, Speichern aus der Aktionsleiste", () => {
  const w = boot({ settings: { mctShare: 0, kcal: 700, mahlzeiten: 5 } });
  fire(w, $(w, "compose-btn"));
  const c = $(w, "compose-content");
  assert.ok(!$(w, "compose-overlay").hidden);
  assert.equal(c.querySelectorAll("#compose-pages > .pane").length, 2);
  assert.ok(c.querySelector(".detail-head #compose-name"), "Name im Kopf");
  assert.ok(c.querySelector("#compose-actions #compose-save"), "Speichern in der Aktionsleiste");
  // Zutat wählen → Ergebnisblatt wie Mahlzeit: Statuszeile, vier Kacheln, Tabelle mit Fettzeile
  const sel = c.querySelector("#compose-rows .food-select"); sel.value = "Hühnerbrust ohne Haut"; fire(w, sel, "change");
  const res = c.querySelector(".pane[data-pane=mahlzeit]");
  assert.match(res.querySelector(".portion-line").textContent, /^Wie berechnet · 140 kcal je Mahlzeit · Fett für 1,8:1 berechnet$/);
  assert.equal(res.querySelectorAll(".detail-tiles .dstat").length, 4);
  assert.match(res.querySelectorAll(".detail-tiles .dstat")[0].textContent, /140.*kcal · Ziel 140/);
  assert.match(res.querySelector(".ing-row.fatrow").textContent, /Schlagobers.*stellt das Verhältnis ein/);
  assert.match(c.querySelector("#compose-meta").textContent, /1,80 : 1.*140 kcal je Portion/);
  // Speichern braucht einen Namen (Kopf)
  const nm = c.querySelector("#compose-name"); nm.value = "Mein Hendl"; fire(w, nm, "input");
  fire(w, c.querySelector("#compose-save"));
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  assert.equal(st.savedRecipes.length, 1); assert.equal(st.savedRecipes[0].name, "Mein Hendl");
  assert.ok(st.savedRecipes[0].items.some(it => /Schlagobers/.test(it.food)));
  fire(w, $(w, "compose-close"));
  assert.ok(tileNames(w).includes("Mein Hendl"), "eigenes Rezept in der Liste");
});

test("Pille: Tipp öffnet die Vorgaben, zweiter Tipp führt zurück zur vorigen Ansicht", () => {
  const w = boot({ settings: { view: "rezepte" } });
  const chip = $(w, "rx-chip");
  fire(w, chip);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.view, "vorgaben");
  assert.ok(!$(w, "view-vorgaben").hidden && $(w, "view-rezepte").hidden);
  assert.ok(chip.classList.contains("back"), "Pille zeigt den Zurück-Zustand");
  assert.match(chip.title, /Zurück zu Rezepte/);
  fire(w, chip);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.view, "rezepte");
  assert.ok(!$(w, "view-rezepte").hidden && $(w, "view-vorgaben").hidden);
  assert.ok(!chip.classList.contains("back"));
  // Von Heute aus: zurück nach Heute; über die Leiste gewechselt → Pille öffnet nur, kein Zurück
  fire(w, $(w, "tab-heute")); fire(w, chip); fire(w, chip);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.view, "heute");
  fire(w, w.document.querySelector('.tabbar button[data-view="vorgaben"]'));
  assert.ok(!chip.classList.contains("back"), "über die Leiste geöffnet: kein Zurück");
  fire(w, chip);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.view, "vorgaben", "bleibt in den Vorgaben");
});

test("Darstellung: Hell/Dunkel-Schalter unter Vorgaben – auto folgt dem Gerät, hell/dunkel erzwingen per data-theme", () => {
  const w = boot({ settings: { view: "vorgaben" } });
  const root = w.document.documentElement;
  assert.equal(root.getAttribute("data-theme"), null, "auto: kein Attribut");
  assert.ok(w.document.querySelector('#theme-ctl button[data-theme="auto"]').classList.contains("active"));
  fire(w, w.document.querySelector('#theme-ctl button[data-theme="dark"]'));
  assert.equal(root.getAttribute("data-theme"), "dark");
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.theme, "dark");
  assert.ok(w.document.querySelector('#theme-ctl button[data-theme="dark"]').classList.contains("active"));
  assert.ok([...w.document.querySelectorAll('meta[name="theme-color"]')].every(m => m.getAttribute("content") === "#1c1a16"));
  // Neustart übernimmt die Wahl; „Wie das Gerät“ entfernt das Attribut wieder
  const w2 = boot(JSON.parse(w.localStorage.getItem("ketoplaner.v5")));
  assert.equal(w2.document.documentElement.getAttribute("data-theme"), "dark");
  fire(w2, w2.document.querySelector('#theme-ctl button[data-theme="auto"]'));
  assert.equal(w2.document.documentElement.getAttribute("data-theme"), null);
});

test("Detail: nach unten wischen schließt die Ansicht (nicht bei kurzem oder seitlichem Wisch)", async () => {
  const w = boot({ settings: { mctShare: 0 } });
  const touch = (el, type, x, y) => { const ev = new w.Event(type, { bubbles: true }); ev.touches = [{ clientX: x, clientY: y }]; ev.changedTouches = ev.touches; el.dispatchEvent(ev); };
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  let c = openRecipe(w, "Hendl & Brokkoli");
  const head = c.querySelector(".detail-head");
  // kurzer Wisch: bleibt offen
  touch(head, "touchstart", 100, 50); await wait(320); touch(head, "touchmove", 100, 90); touch(head, "touchend", 100, 90); await wait(220);
  assert.ok(!$(w, "detail-overlay").hidden, "kurzer Wisch schließt nicht");
  // seitlicher Wisch (Blätterwechsel): bleibt offen
  touch(head, "touchstart", 100, 50); await wait(320); touch(head, "touchmove", 260, 80); touch(head, "touchend", 260, 80); await wait(220);
  assert.ok(!$(w, "detail-overlay").hidden, "seitlicher Wisch schließt nicht");
  // langer Wisch nach unten: schließt
  touch(head, "touchstart", 100, 50); await wait(320); touch(head, "touchmove", 105, 200); touch(head, "touchend", 105, 200); await wait(220);
  assert.ok($(w, "detail-overlay").hidden, "langer Wisch nach unten schließt");
  // Wisch auf der Tabelle (nicht am Kopf) schließt ebenfalls – überall auf der Karte
  c = openRecipe(w, "Hendl & Brokkoli");
  const tbl = c.querySelector(".pane[data-pane=mahlzeit] .ing-list");
  touch(tbl, "touchstart", 100, 300); touch(tbl, "touchmove", 100, 500); touch(tbl, "touchend", 100, 500); await wait(220);
  assert.ok($(w, "detail-overlay").hidden, "Wisch auf dem Inhalt schließt auch");
});

test("Liste: seitliches Ziehen im Rezeptbereich wechselt die Gruppe (links = nächste, rechts = vorige), senkrecht nicht, kein Klick nach dem Zug", async () => {
  const w = boot({ settings: { mctShare: 0, filter: "favoriten" }, favorites: ["std:Hendl & Brokkoli"] }); // Favoriten ist die Gruppe nach „Alle“
  const list = $(w, "recipe-list");
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const ptr = (type, x, y, target) => (target || list).dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
  // Zug in drei Schritten; der Wechsel läuft nach dem Loslassen als Übergang durch (alte Liste hinaus, neue herein)
  const drag = async (x1, y1, x2, y2) => { ptr("pointerdown", x1, y1); ptr("pointermove", (x1 + x2) / 2, (y1 + y2) / 2); ptr("pointermove", x2, y2); ptr("pointerup", x2, y2); await wait(450); };
  const activeChip = () => w.document.querySelector("#filter-bar .chip.active").textContent.trim();
  const stored = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.filter;
  assert.equal(activeChip(), "Favoriten");
  // Während des Ziehens: Markierung springt wie bei den Detail-Reitern ab halbem Weg um, kein Überblenden
  ptr("pointerdown", 300, 400); ptr("pointermove", 240, 402);
  // … und die Nachbargruppe steht schon als zweite Fläche neben der Liste, beide 1:1 mitgezogen
  const peek = $(w, "recipe-peek");
  assert.ok(peek, "Nachbargruppe wird beim Ziehen gerendert");
  const heads = [...peek.querySelectorAll(".group-head")].map(h => h.textContent);
  // Favoriten stehen bei jeder Gruppe oben; daneben nur die Nachbargruppe
  const groupHeads = heads.filter(h => !/Favoriten/.test(h));
  assert.ok(groupHeads.length >= 1 && groupHeads.every(h => /Geflügel/.test(h)), "zweite Fläche zeigt nur die Nachbargruppe (und die Favoriten): " + heads.join(", "));
  assert.ok(peek.querySelectorAll(".tile").length >= 5, "Kacheln in der zweiten Fläche");
  assert.equal(list.style.transform, "translateX(-60px)");
  assert.equal(peek.style.transform, "translateX(284px)", "Nachbarfläche eine Seitenbreite (320 + 24 Spalt) daneben");
  assert.equal(activeChip(), "Favoriten", "unter halbem Weg bleibt die Markierung");
  assert.ok(!w.document.querySelector("#filter-bar .chip.hl"), "kein Überblenden der Chips");
  ptr("pointermove", 100, 402);
  assert.equal(activeChip(), "Geflügel", "über halbem Weg springt die Markierung um");
  assert.equal(stored(), "favoriten", "gespeichert wird erst beim Loslassen");
  ptr("pointermove", 250, 402);
  assert.equal(activeChip(), "Favoriten", "zurückziehen nimmt die Markierung zurück");
  ptr("pointermove", 100, 402);
  ptr("pointerup", 100, 402); await wait(450);
  assert.equal(activeChip(), "Geflügel"); assert.equal(stored(), "gefluegel");
  assert.equal($(w, "recipe-peek"), null, "zweite Fläche nach dem Wechsel wieder weg");
  assert.equal(list.style.transform, "", "Liste steht wieder in Ruhelage");
  // weiter nach links → nächste Gruppe
  await drag(300, 400, 100, 400);
  assert.equal(activeChip(), "Rind & Schwein");
  // nach rechts ziehen → vorige Gruppe
  await drag(100, 400, 300, 395);
  assert.equal(activeChip(), "Geflügel");
  // senkrechtes Ziehen (Scrollen) wechselt nicht, kurzer Zug auch nicht
  await drag(200, 300, 210, 500);
  await drag(200, 300, 170, 300);
  assert.equal(activeChip(), "Geflügel");
  assert.equal($(w, "recipe-peek"), null, "zweite Fläche nach kurzem Zug wieder weg");
  // nach rechts: Favoriten, dann „Alle“ – am Anfang bleibt „Alle“ stehen
  await drag(100, 400, 300, 400);
  assert.equal(activeChip(), "Favoriten");
  await drag(100, 400, 300, 400);
  assert.equal(activeChip(), "Alle");
  await drag(100, 400, 300, 400);
  assert.equal(activeChip(), "Alle");
  // Nach einem Zug öffnet der folgende Klick auf eine Kachel kein Rezept; ein normaler Tipp danach schon
  const tile = () => tiles(w)[0];
  ptr("pointerdown", 300, 400, tile()); ptr("pointermove", 200, 400, tile()); ptr("pointerup", 100, 400, tile()); await wait(450);
  assert.equal(activeChip(), "Favoriten");
  fire(w, tile());
  assert.ok($(w, "detail-overlay").hidden, "Klick nach dem Zug wird geschluckt");
  fire(w, tile());
  assert.ok(!$(w, "detail-overlay").hidden, "normaler Tipp öffnet");
});

test("Detail → „Für heute“: Rezept für alle, nur freie oder eine Mahlzeit übernehmen, Meldung mit Rückgängig und Ansehen", () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0 }, dayPlan: [{ key: "std:KetoCal & Pre Apta" }, { key: null }, { key: null }, { key: null }] });
  const plan = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5")).dayPlan.map(s => s.key);
  let c = openRecipe(w, "Compleat & KetoCal");
  // Fußleiste: „Für heute einplanen“ und runde Knöpfe Editor · Drucken · Favorit (Beschriftung für Screenreader)
  assert.ok($(w, "today-btn") && $(w, "edit-btn"));
  assert.equal($(w, "today-btn").textContent, "Für heute einplanen");
  assert.deepEqual([...c.querySelectorAll("#detail-actions .round-btn .vh")].map(e => e.textContent), ["Editor", "Drucken", "Favorit"]);
  fire(w, $(w, "today-btn"));
  let sh = $(w, "today-sheet");
  assert.ok(sh, "Auswahl klappt auf");
  const opts = [...sh.querySelectorAll("[data-today]")].map(b => b.dataset.today);
  assert.deepEqual(opts, ["all", "free", "0", "1", "2", "3"]);
  assert.match(sh.textContent, /Alle 4 Mahlzeiten.*ersetzt den bisherigen Plan.*Nur freie Mahlzeiten \(3\).*7:00 · Mahlzeit 1KetoCal & Pre Apta.*10:30 · Mahlzeit 2frei/);
  // Nur freie: Mahlzeit 1 bleibt
  fire(w, sh.querySelector('[data-today="free"]'));
  assert.equal($(w, "today-sheet"), null, "Auswahl schließt");
  assert.deepEqual(plan(), ["std:KetoCal & Pre Apta", "std:Compleat & KetoCal", "std:Compleat & KetoCal", "std:Compleat & KetoCal"]);
  assert.match($(w, "toast").textContent, /Compleat & KetoCal für 3 freie Mahlzeiten übernommen/);
  // Rückgängig stellt den vorherigen Plan her
  fire(w, [...$(w, "toast").querySelectorAll(".toast-btn")].find(b => b.textContent === "Rückgängig"));
  assert.deepEqual(plan(), ["std:KetoCal & Pre Apta", null, null, null]);
  // Alle Mahlzeiten
  fire(w, $(w, "today-btn")); fire(w, $(w, "today-sheet").querySelector('[data-today="all"]'));
  assert.deepEqual(plan(), [0, 1, 2, 3].map(() => "std:Compleat & KetoCal"));
  // Einzelne Mahlzeit ersetzen; schon gesetzte ist mit ✓ markiert, „nur freie“ fehlt, wenn nichts frei ist
  c = openRecipe(w, "KetoCal & Pre Apta");
  fire(w, $(w, "today-btn")); sh = $(w, "today-sheet");
  assert.equal(sh.querySelector('[data-today="free"]'), null);
  fire(w, sh.querySelector('[data-today="2"]'));
  assert.deepEqual(plan(), ["std:Compleat & KetoCal", "std:Compleat & KetoCal", "std:KetoCal & Pre Apta", "std:Compleat & KetoCal"]);
  assert.match($(w, "toast").textContent, /für Mahlzeit 3 \(14:00\) übernommen/);
  fire(w, $(w, "today-btn"));
  assert.match($(w, "today-sheet").querySelector('[data-today="2"]').textContent, /Mahlzeit 3 ✓/);
  // Klick daneben schließt die Auswahl
  fire(w, $(w, "detail-overlay")); assert.equal($(w, "today-sheet"), null);
  // Ansehen: Detail zu, Heute offen, Zeitleiste zeigt die Rezepte
  fire(w, $(w, "today-btn")); fire(w, $(w, "today-sheet").querySelector('[data-today="0"]'));
  fire(w, [...$(w, "toast").querySelectorAll(".toast-btn")].find(b => b.textContent === "Ansehen"));
  assert.ok($(w, "detail-overlay").hidden); assert.ok(!$(w, "view-heute").hidden);
  assert.match($(w, "heute-content").querySelector(".zp-row.meal").textContent, /^7:00.*KetoCal & Pre Apta/);
});

test("Kochen: Öl wird nicht mitpüriert, letzter Schritt rührt das Öl in jede Portion; Eiweiß über dem Doppelten wird markiert", () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0.1 } });
  // In keinem gekochten Rezepttext steht Öl beim Pürieren
  const recs = new Function(read("recipes.js") + "; return RECIPES_SONDE;")().filter(r => !r.angeruehrt);
  recs.forEach(r => ["zubereitung", "thermomix", "varoma"].forEach(k => {
    if (r[k]) assert.doesNotMatch(r[k], /Rapsöl|Olivenöl/, r.name + " / " + k);
  }));
  let c = openRecipe(w, "Hendl & Brokkoli");
  c = switchDetailTab(w, "zubereitung");
  const steps = [...c.querySelectorAll(".pane[data-pane=zubereitung] .steps li")].map(li => li.textContent);
  assert.match(steps[steps.length - 1], /^Abfüllen und in jede Portion Rapsöl [\d,]+ g \+ MCT-Öl [\d,]+ g gründlich einrühren\.$/);
  assert.ok(steps.some(s => /Dämpfwasser NICHT abgießen.*zusammen mit den gedämpften Zutaten 30–40 Sek/.test(s)), steps.join(" | "));
  assert.match(c.querySelector(".pane[data-pane=zubereitung] .portion-line").textContent, /Öl gesamt Raps \d+ g \+ MCT \d+ g/);
  // Mahlzeit: Eiweiß ~3× Ziel → ▲ im Warnkasten; Volumen mit Öl wie im Zeitplan
  const mz = c.querySelector(".pane[data-pane=mahlzeit]");
  assert.match(mz.querySelector(".note.warn").textContent, /^▲ Eiweiß [\d,]+-mal so hoch wie das Ziel/);
  assert.doesNotMatch(mz.textContent, /ohne Öl/);
  fire(w, $(w, "detail-close"));
  // Rezeptliste: ↑ am Eiweiß
  assert.ok(tiles(w).some(t => /Eiweiß [\d,]+ g · hoch/.test(t.textContent) && t.querySelector(".prot-high")));
  // Angerührt: kein zusätzlicher Öl-Schritt (Text sagt es selbst)
  c = openRecipe(w, "HiPP Hühnchen & Öl"); c = switchDetailTab(w, "zubereitung");
  assert.doesNotMatch(c.querySelector(".pane[data-pane=zubereitung]").textContent, /in jede Portion/);
  assert.match(c.querySelector(".pane[data-pane=zubereitung]").textContent, /Rapsöl( \+ MCT-Öl)? gründlich einrühren/);
  assert.doesNotMatch(c.textContent, /vor dem Füttern/, "kein „vor dem Füttern“ mehr");
});

test("Drucken: Vorschau in der App statt neuem Fenster, mit Zurück und Drucken (iPhone-App)", () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0 }, dayPlan: [0, 1, 2, 3].map(() => ({ key: "std:Compleat & KetoCal" })) });
  let opened = 0, printed = 0; w.open = () => { opened++; return null; }; w.print = () => { printed++; };
  fire(w, $(w, "tab-heute"));
  fire(w, $(w, "print-day"));
  const ov = $(w, "print-overlay");
  assert.ok(ov && !ov.hidden, "Vorschau offen"); assert.equal(opened, 0, "kein neues Fenster");
  const root = $(w, "print-sheet").shadowRoot;
  // Küchenzettel: A6-Karte, groß Uhrzeit · Mahlzeit · ml, darunter Rezept, Dauer und Zutaten
  const kz = root.querySelector(".kz"); assert.ok(kz, "Küchenzettel");
  // A6 im linken oberen Viertel von A4 (zweimal falten), endet 2,5 cm über der Falzkante; ohne Datum
  assert.match(root.querySelector("style").textContent, /\.kz\{position:absolute;left:0;top:0;width:105mm;height:123\.5mm/);
  assert.ok($(w, "print-sheet").classList.contains("bleed") && !$(w, "print-sheet").classList.contains("landscape"), "Vorschau A4 hoch, randlos");
  assert.match(w.document.getElementById("print-page-style").textContent, /@page\{size:A4 portrait;margin:0\}/, "Druck randlos im Hochformat");
  assert.equal(kz.querySelector(".kz-h .ti b").textContent, "Tagesplan");
  assert.equal(kz.querySelector(".kz-h .rx .pill").textContent, "Verhältnis 1,5:1", "Verhältnis oben rechts, kein Datum");
  assert.equal(kz.querySelector(".kz-h .rx small").textContent, "750 kcal · 850 ml pro Tag");
  assert.ok(root.querySelector(".kz-fold.v") && root.querySelector(".kz-fold.h"), "Falzlinien");
  const first = kz.querySelector(".r.me");
  assert.equal(first.querySelector(".t").textContent, "7:00"); assert.equal(first.querySelector(".w .n").textContent, "Compleat & KetoCal", "Rezeptname statt „Mahlzeit 1“");
  assert.match(first.querySelector(".m").textContent, /^\d+ ml$/);
  assert.match(first.querySelector(".w .d").textContent, /^\d+ min$/, "Dauer beim Rezept");
  const wa = kz.querySelector(".r.wa"); assert.match(wa.querySelector(".d").textContent, /^\d+ min$/, "Dauer auch beim Wasser");
  // Zutaten: jedes Rezept einmal, mit allen Uhrzeiten
  const rbs = [...kz.querySelectorAll(".rb")];
  assert.equal(rbs.length, 1, "4 × Compleat & KetoCal → ein Rezeptblock");
  assert.match(rbs[0].querySelector(".rn").textContent, /^Compleat & KetoCal 7:00 · \d+:\d\d · \d+:\d\d · \d+:\d\d$/);
  const z1 = [...rbs[0].querySelectorAll(".z .i")].map(i => i.querySelector("span").textContent + " | " + i.querySelector("b").textContent.replace(/\s/g, " "));
  assert.ok(/^Ketocal 3:1 \| [\d,]+ g$/.test(z1[0]) && /^Compleat \| [\d,]+ g$/.test(z1[1]), z1.join(", "));
  assert.ok(kz.querySelectorAll(".r.wa").length >= 3, "Wassergaben"); assert.ok(kz.querySelector(".r.sl"), "Schlafen");
  assert.ok(!root.querySelector("table") && !/Tagessummen|Verordnung/.test(root.textContent), "keine A4-Tabellen und Summen mehr");
  assert.doesNotMatch(root.querySelector("style").textContent, /(^|[}\s])body\s*\{|@page/, "Druckstil berührt die App nicht");
  assert.ok(w.document.body.classList.contains("printing"));
  fire(w, $(w, "print-go")); assert.equal(printed, 1, "Drucken ruft den Druckdialog");
  fire(w, $(w, "print-back"));
  assert.ok(ov.hidden, "Zurück schließt die Vorschau"); assert.ok(!w.document.body.classList.contains("printing"));
  assert.ok(!w.document.body.classList.contains("modal-open"), "Seite wieder scrollbar");
  // Rezept-Ausdruck aus der Detailansicht: Vorschau liegt über dem Rezept, Zurück führt ins Rezept
  const c = openRecipe(w, "Compleat & KetoCal");
  fire(w, [...c.querySelectorAll("#detail-actions .btn")].find(b => /Drucken/.test(b.textContent)));
  assert.ok(!ov.hidden); assert.match($(w, "print-sheet").shadowRoot.textContent, /Compleat & KetoCal.*Verhältnis.*Zutaten/);
  assert.match($(w, "print-sheet").shadowRoot.querySelector(".rx").textContent, /^Verhältnis [\d,]+:1 · /, "Kennzeile ohne Fettbasis, beginnt mit dem Verhältnis");
  assert.equal($(w, "print-sheet").shadowRoot.querySelector("h1 .name-suffix"), null, "Sondennahrung ohne Zusatz");
  assert.ok(!$(w, "print-sheet").classList.contains("bleed"), "Rezept wieder mit Seitenrand");
  assert.match(w.document.getElementById("print-page-style").textContent, /size:A4 portrait/);
  fire(w, $(w, "print-back"));
  assert.ok(ov.hidden); assert.ok(!$(w, "detail-overlay").hidden, "Rezept bleibt offen");
  // Titel wie in der App: Name groß, „· mit KetoCal“ klein in .name-suffix
  fire(w, $(w, "detail-close"));
  const c2 = openRecipe(w, "Hendl & Karfiol · mit KetoCal");
  fire(w, [...c2.querySelectorAll("#detail-actions .btn")].find(b => /Drucken/.test(b.textContent)));
  const h1 = $(w, "print-sheet").shadowRoot.querySelector("h1");
  assert.equal(h1.firstChild.textContent, "Hendl & Karfiol");
  assert.equal(h1.querySelector(".name-suffix").textContent, " · mit KetoCal");
  fire(w, $(w, "print-back"));
});

test("Teilen: PDF aus der Druckvorschau wird erzeugt und ans Teilen-Menü übergeben (Fallback: Download)", async () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0.1 }, dayPlan: [0, 1, 2, 3].map(i => ({ key: i === 2 ? "std:Hendl & Brokkoli" : "std:Compleat & KetoCal" })) });
  // PDF-Bibliothek wie in der App laden
  if (!w.TextEncoder) { w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder; } // im Browser vorhanden, jsdom liefert sie nicht
  w.eval(read("vendor/jspdf.umd.min.js")); w.eval(read("vendor/jspdf.plugin.autotable.min.js"));
  assert.ok(w.jspdf && w.jspdf.jsPDF, "jsPDF geladen");
  let shared = null;
  Object.defineProperty(w.navigator, "canShare", { value: (d) => !!(d && d.files && d.files.length), configurable: true });
  Object.defineProperty(w.navigator, "share", { value: async (d) => { shared = d; }, configurable: true });
  fire(w, $(w, "tab-heute")); fire(w, $(w, "print-day"));
  fire(w, $(w, "print-share"));
  await new Promise(r => setTimeout(r, 50));
  assert.ok(shared && shared.files && shared.files[0], "Teilen-Menü bekommt eine Datei");
  // Küchenzettel: gleiche Reihenfolge wie Heute, Öl als normale Zutat am Ende, kein „vor dem Füttern“
  const ps = w.document.getElementById("print-sheet").shadowRoot;
  const meals = [...ps.querySelectorAll(".r.me")];
  assert.equal(meals.length, 4);
  assert.equal(meals[2].querySelector(".w .n").textContent, "Hendl & Brokkoli");
  const blocks = [...ps.querySelectorAll(".rb")];
  assert.deepEqual(blocks.map(b => b.querySelector(".rn b").textContent), ["Compleat & KetoCal", "Hendl & Brokkoli"], "jedes Rezept nur einmal");
  assert.doesNotMatch(ps.textContent, /Mahlzeit \d/);
  const ing = [...blocks[1].querySelectorAll(".z .i span")].map(i => i.textContent);
  assert.ok(/Hühnerbrust/.test(ing[0]) && /Rapsöl/.test(ing[ing.length - 2]) && /MCT-Öl/.test(ing[ing.length - 1]), ing.join(", "));
  assert.doesNotMatch(ps.textContent, /vor dem Füttern/, "kein „Öl vor dem Füttern“ im Ausdruck");
  const f = shared.files[0];
  assert.match(f.name, /^Tagesplan \d{4}-\d{2}-\d{2}\.pdf$/); assert.equal(f.type, "application/pdf");
  const buf = Buffer.from(await new Promise(res => { const fr = new w.FileReader(); fr.onload = () => res(fr.result); fr.readAsArrayBuffer(f); }));
  assert.equal(buf.slice(0, 5).toString(), "%PDF-", "echtes PDF"); assert.ok(buf.length > 3000, "PDF-Größe " + buf.length);
  // Rezept-Ausdruck → Dateiname = Rezeptname
  fire(w, $(w, "print-back"));
  const c = openRecipe(w, "Hendl & Brokkoli");
  fire(w, [...c.querySelectorAll("#detail-actions .btn")].find(b => /Drucken/.test(b.textContent)));
  shared = null; fire(w, $(w, "print-share")); await new Promise(r => setTimeout(r, 50));
  assert.equal(shared.files[0].name, "Hendl & Brokkoli.pdf");
});

test("iPhone als Home-Bildschirm-App: „Drucken“ öffnet das PDF im Teilen-Menü (iOS ignoriert dort window.print)", async () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0 } });
  if (!w.TextEncoder) { w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder; }
  w.eval(read("vendor/jspdf.umd.min.js")); w.eval(read("vendor/jspdf.plugin.autotable.min.js"));
  let printed = 0, shared = null; w.print = () => { printed++; };
  Object.defineProperty(w.navigator, "canShare", { value: () => true, configurable: true });
  Object.defineProperty(w.navigator, "share", { value: async (d) => { shared = d; }, configurable: true });
  Object.defineProperty(w.navigator, "userAgent", { value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15", configurable: true });
  const c = openRecipe(w, "Hendl & Brokkoli");
  fire(w, [...c.querySelectorAll("#detail-actions .btn")].find(b => /Drucken/.test(b.textContent)));
  // In Safari (nicht installiert): normaler Druckdialog
  fire(w, $(w, "print-go")); await new Promise(r => setTimeout(r, 50));
  assert.equal(printed, 1); assert.equal(shared, null);
  // Als Home-Bildschirm-App: PDF ins Teilen-Menü, kein window.print, Hinweis auf „Drucken“
  Object.defineProperty(w.navigator, "standalone", { value: true, configurable: true });
  fire(w, $(w, "print-go")); await new Promise(r => setTimeout(r, 50));
  assert.equal(printed, 1, "window.print nicht aufgerufen");
  assert.equal(shared.files[0].name, "Hendl & Brokkoli.pdf");
  assert.match(w.document.body.textContent, /Im Teilen-Menü auf „Drucken“ tippen/);
});

test("Drucken aus dem Editor: Vorschau öffnet sich ohne Fehler, Öl als letzter Schritt", () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0 } });
  const c = openRecipe(w, "Hendl & Karotte");
  fire(w, c.querySelector("#edit-btn"));
  const pb = [...w.document.querySelectorAll("#compose-actions .btn")].find(b => /Drucken/.test(b.textContent));
  assert.ok(pb, "Drucken im Editor"); fire(w, pb);
  assert.ok(!$(w, "print-overlay").hidden, "Vorschau offen");
  assert.match($(w, "print-sheet").shadowRoot.textContent, /Zutaten.*Zubereitung/);
});

test("Druckvorschau zoomen: zwei Finger auseinander vergrößert, Doppeltippen wechselt zwischen 2,5-fach und Seitenbreite", async () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0 }, dayPlan: [0, 1, 2, 3].map(() => ({ key: "std:Compleat & KetoCal" })) });
  fire(w, $(w, "tab-heute")); fire(w, $(w, "print-day"));
  const ov = $(w, "print-overlay"), sc = ov.querySelector(".print-scroll"), sheet = $(w, "print-sheet");
  const touch = (type, pts, changed) => { const ev = new w.Event(type, { bubbles: true, cancelable: true }); ev.touches = pts; ev.changedTouches = changed || pts; sc.dispatchEvent(ev); return ev; };
  const zoomOf = () => parseFloat((sheet.style.transform.match(/scale\(([\d.]+)\)/) || [0, "1"])[1]); // Verkleinern/Vergrößern per transform
  const z0 = zoomOf();
  // Pinch: Abstand 100 → 200 px
  const ev = touch("touchstart", [{ clientX: 100, clientY: 200 }, { clientX: 200, clientY: 200 }]);
  assert.ok(ev.defaultPrevented, "die App übernimmt das Zwei-Finger-Zoomen");
  touch("touchmove", [{ clientX: 50, clientY: 200 }, { clientX: 250, clientY: 200 }]);
  touch("touchend", [], [{ clientX: 250, clientY: 200 }]);
  assert.ok(Math.abs(zoomOf() / z0 - 2) < 0.02, "doppelt so groß: " + zoomOf() + " statt " + z0);
  assert.ok(ov.classList.contains("zoomed"));
  // Doppeltippen: zurück auf Seitenbreite
  const tap = () => { touch("touchstart", [{ clientX: 150, clientY: 300 }]); touch("touchend", [], [{ clientX: 150, clientY: 300 }]); };
  tap(); tap();
  assert.ok(Math.abs(zoomOf() - z0) < 0.002, "zurück auf Seitenbreite"); assert.ok(!ov.classList.contains("zoomed"));
  await new Promise(r => setTimeout(r, 400));
  tap(); tap();
  assert.ok(Math.abs(zoomOf() / z0 - 2.5) < 0.02, "Doppeltippen vergrößert 2,5-fach");
  // Nicht kleiner als Seitenbreite, nicht größer als 4-fach
  touch("touchstart", [{ clientX: 100, clientY: 200 }, { clientX: 300, clientY: 200 }]); touch("touchmove", [{ clientX: 195, clientY: 200 }, { clientX: 205, clientY: 200 }]); touch("touchend", [], []);
  assert.ok(Math.abs(zoomOf() - z0) < 0.002, "Untergrenze Seitenbreite");
  // Neues Öffnen beginnt wieder bei Seitenbreite
  fire(w, $(w, "print-back")); fire(w, $(w, "print-day"));
  assert.ok(Math.abs(zoomOf() - z0) < 0.002);
});

test("Öl-Erkennung: „Thunfisch in Öl“ ist eine Zutat, kein Öl zum Einrühren", () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0.1 }, dayPlan: [{ key: "std:Thunfisch & Zucchini" }, { key: null }, { key: null }, { key: null }] });
  fire(w, $(w, "tab-heute"));
  const ing = ingText($(w, "heute-content").querySelector(".zp-row.meal"));
  assert.match(ing, /^Thunfisch in Öl [\d,]+ g · /, ing);
  assert.match(ing, / · Rapsöl [\d,]+ g · MCT-Öl [\d,]+ g$/, "Öle am Ende");
  let c = openRecipe(w, "Thunfisch & Zucchini"); c = switchDetailTab(w, "zubereitung");
  assert.doesNotMatch(c.textContent, /Thunfisch in Öl \(Dose, abgetropft\) · einrühren/);
  assert.doesNotMatch(c.textContent, /in jede Portion[^.]*Thunfisch/);
});

test("Detailansicht: nach unten wischen schließt – auf jedem Blatt, nur wenn oben, nicht waagrecht und nicht im Eingabefeld", async () => {
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, mctShare: 0.1 } });
  const touch = (el, type, x, y) => {
    const ev = new w.Event(type, { bubbles: true, cancelable: true });
    const t = [{ clientX: x, clientY: y, target: el }];
    Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : t });
    Object.defineProperty(ev, "changedTouches", { value: t });
    el.dispatchEvent(ev);
  };
  const drag = (el, dx, dy) => { touch(el, "touchstart", 100, 100); touch(el, "touchmove", 100 + dx / 2, 100 + dy / 2); touch(el, "touchmove", 100 + dx, 100 + dy); touch(el, "touchend", 100 + dx, 100 + dy); };
  const wait = () => new Promise(r => setTimeout(r, 220));
  const ov = $(w, "detail-overlay");
  for (const pane of ["mahlzeit", "abwiegen", "anpassen", "zubereitung"]) {
    const c = openRecipe(w, "Hendl & Brokkoli");
    const target = c.querySelector(".pane[data-pane=" + pane + "]").firstElementChild;
    drag(target, 0, 150); await wait();
    assert.ok(ov.hidden, "Blatt " + pane + ": nach unten gewischt → geschlossen");
  }
  let c = openRecipe(w, "Hendl & Brokkoli");
  const pz = c.querySelector(".pane[data-pane=zubereitung]");
  drag(pz.firstElementChild, 150, 20); await wait();
  assert.ok(!ov.hidden, "waagrecht blättert nur");
  pz.scrollTop = 80; Object.defineProperty(pz, "scrollTop", { value: 80, configurable: true });
  pz.style.overflowY = "auto";
  drag(pz.firstElementChild, 0, 150); await wait();
  assert.ok(!ov.hidden, "Blatt nicht ganz oben → erst scrollen");
  const inp = c.querySelector(".pane[data-pane=mahlzeit] input");
  assert.ok(inp, "Gramm-Feld vorhanden");
  inp.focus(); drag(inp, 0, 150); await wait(); assert.ok(!ov.hidden, "im gerade bearbeiteten Feld wird nicht gezogen");
  inp.blur(); drag(inp, 0, 150); await wait(); assert.ok(ov.hidden, "über ein Gramm-Feld ziehen schließt (Feld nicht in Bearbeitung)");
  c = openRecipe(w, "Hendl & Brokkoli");
  drag(c.querySelector(".detail-head") || c.firstElementChild, 0, 40); await wait();
  assert.ok(!ov.hidden, "kurzer, langsamer Zug springt zurück");
});

test("Audit: Rundung verfälscht kcal nicht, unpassende Rezepte im Tagesplan markiert, Leeren mit Rückgängig, Pille sofort aktuell", () => {
  // Rundung: kleine Mengen (Compleat bei 3:1) werden nicht grob gerundet – kcal bleiben beim Ziel
  let w = boot({ settings: { kcal: 680, weight: 8.5, mctShare: 0, ratio: 3, mahlzeiten: 5 } });
  let c = openRecipe(w, "Compleat & KetoCal");
  const kcal = parseFloat(c.querySelector(".pane[data-pane=mahlzeit] .dstat .v").textContent);
  assert.ok(Math.abs(kcal - 136) <= 5, "kcal je Mahlzeit nahe 136: " + kcal);
  // Rezept, das die Verordnung nicht erreicht: markiert, nicht in den Summen
  w = boot({ settings: { kcal: 750, weight: 8.5, mctShare: 0, ratio: 1.5, mahlzeiten: 4 }, dayPlan: [{ key: "std:Marille (Obstbrei, mit KetoCal)" }, { key: "std:Compleat & KetoCal" }, { key: null }, { key: null }] });
  fire(w, $(w, "tab-heute"));
  const hc = $(w, "heute-content");
  const bad = hc.querySelector(".bad-slot");
  assert.ok(bad, "unpassendes Rezept markiert");
  {
    assert.match(bad.textContent, /passt nicht zu 1,5 : 1/);
    assert.match(bad.textContent, /wählen$/);
    assert.ok(!bad.querySelector(".zp-ing"), "keine (unangepassten) Gramm");
    assert.match($(w, "day-sums").querySelector(".dstat").textContent, /^188 \/ 750 kcal$/, "Summen nur für die passende Mahlzeit");
    assert.match($(w, "day-sums").querySelector(".dstat").title, /Ziel 188 kcal für 1 geplante Mahlzeit/);
  }
  // „Leeren“ (im Auswahlfenster) entfernt mit „Rückgängig“; die Kopf-Pille rechnet sofort neu
  w = boot({ settings: { kcal: 750, weight: 8.5, mctShare: 0, ratio: 1.5, mahlzeiten: 4 }, dayPlan: [0, 1, 2, 3].map(i => ({ key: i === 1 ? "std:Hendl & Brokkoli" : "std:Compleat & KetoCal" })) });
  fire(w, $(w, "tab-heute"));
  const pill0 = $(w, "rx-chip").getAttribute("aria-label");
  fire(w, $(w, "heute-content").querySelector('.zp-row.slot [data-pick="1"]')); fire(w, $(w, "picker-clear"));
  assert.equal($(w, "heute-content").querySelectorAll(".slot.empty-slot").length, 1);
  assert.notEqual($(w, "rx-chip").getAttribute("aria-label"), pill0, "Pille zeigt die neue Wassermenge");
  assert.match($(w, "rx-chip").getAttribute("aria-label"), /Wasser oder Tee \(ungesüßt\) zwischen den Mahlzeiten: ca\. \d × \d+ ml/, "ca., solange eine Mahlzeit geschätzt ist");
  assert.match($(w, "toast").textContent, /Mahlzeit 2 geleert/);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.equal($(w, "heute-content").querySelectorAll(".slot.empty-slot").length, 0, "Rückgängig");
  assert.equal($(w, "rx-chip").getAttribute("aria-label"), pill0);
});

test("Audit: Öl-Erkennung, Schlafen vor der letzten Mahlzeit, Suche in einer Gruppe, Service Worker lädt alles vor", () => {
  const w = boot({ settings: { kcal: 750, weight: 8.5, mctShare: 0, ratio: 1.5, mahlzeiten: 4, zpSchlaf: "17:00" } });
  fire(w, $(w, "tab-heute"));
  assert.match($(w, "heute-content").textContent, /Schlafen liegt vor der letzten Mahlzeit/);
  // Suche läuft über alle Rezepte, auch wenn eine Gruppe gewählt ist; leeres Suchfeld → wieder die Gruppe
  fire(w, w.document.querySelector('.tabbar button[data-view="rezepte"]'));
  const chip = [...w.document.querySelectorAll("#filter-bar .chip")].find(b => /Rind/.test(b.textContent));
  if (chip) {
    fire(w, chip);
    const sb = $(w, "recipe-search"); sb.value = "hendl"; fire(w, sb, "input");
    const names = () => [...$(w, "recipe-list").querySelectorAll(".tile-name")].map(t => t.textContent);
    const active = () => w.document.querySelector("#filter-bar .chip.active").textContent;
    assert.ok(names().length > 0 && names().every(n => /Hendl/i.test(n)), "Treffer aus Geflügel, obwohl Rind gewählt ist");
    assert.equal(active(), "Alle", "während der Suche ist „Alle“ markiert");
    sb.value = ""; fire(w, sb, "input");
    assert.match(active(), /Rind/, "Suchfeld leer → wieder die gewählte Gruppe");
    assert.ok(names().every(n => !/Hendl/.test(n)));
    // Gruppe antippen während einer Suche beendet die Suche
    sb.value = "zucchini"; fire(w, sb, "input");
    fire(w, [...w.document.querySelectorAll("#filter-bar .chip")].find(b => /Fisch/.test(b.textContent)));
    assert.equal(sb.value, ""); assert.match(active(), /Fisch/);
  }
  // Service Worker: alle versionierten Dateien in der Vorladeliste, Kopie vor dem asynchronen Cachen
  const sw = read("sw.js"), html = read("index.html");
  (html.match(/(?:href|src)="([^"]+\?v=[^"]+)"/g) || []).forEach(m => { const u = m.replace(/^(?:href|src)="/, "").replace(/"$/, ""); assert.ok(sw.indexOf('"./' + u + '"') !== -1, "vorgeladen: " + u); });
  assert.doesNotMatch(sw, /c\.put\(req, r\.clone\(\)\)/, "clone() nicht erst im then()");
});

test("Erinnerungsdienst (push-worker): Verschlüsselung nach RFC 8291, VAPID-Signatur, pünktlich genau einmal, abgelaufene Abos entfernt", async () => {
  const crypto = require("crypto");
  const W = await import("data:text/javascript;base64," + Buffer.from(read("push-worker/worker.js")).toString("base64"));
  const ua = crypto.createECDH("prime256v1"); ua.generateKeys();
  const auth = crypto.randomBytes(16);
  const sub = { endpoint: "https://web.push.apple.com/test", keys: { p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } };
  // eigene Entschlüsselung (unabhängig vom Worker-Code)
  const decrypt = (body) => {
    const b = Buffer.from(body), salt = b.subarray(0, 16), idlen = b[20], asPub = b.subarray(21, 21 + idlen), ct = b.subarray(21 + idlen);
    const ecdh = ua.computeSecret(asPub);
    const ikm = Buffer.from(crypto.hkdfSync("sha256", ecdh, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPub]), 32));
    const cek = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
    const nonce = Buffer.from(crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    const d = crypto.createDecipheriv("aes-128-gcm", cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
    const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    assert.equal(plain[plain.length - 1], 2, "Abschluss-Begrenzer"); return plain.subarray(0, plain.length - 1).toString();
  };
  const msg = JSON.stringify({ title: "🍽️ Mahlzeit 2 · 10:30", body: "Hendl & Brokkoli · ≈ 217 ml" });
  assert.equal(decrypt(await W.encryptPayload(sub, msg)), msg);
  const kv = new Map(), env = { PUSH_KV: { get: async (k, t) => kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } } };
  const hdr = await W.vapidAuth(env, sub.endpoint), m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(hdr);
  assert.ok(m, hdr);
  const claims = JSON.parse(Buffer.from(m[2], "base64url"));
  assert.equal(claims.aud, "https://web.push.apple.com"); assert.match(claims.sub, /^https:\/\//);
  const pub = await crypto.webcrypto.subtle.importKey("raw", Buffer.from(m[4], "base64url"), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert.ok(await crypto.webcrypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, Buffer.from(m[3], "base64url"), Buffer.from(m[1] + "." + m[2])), "VAPID gültig signiert");
  // Ablauf: anmelden → zur fälligen Minute genau eine Nachricht (auch eine verpasste Runde wird nachgeholt)
  const sent = []; const origFetch = global.fetch;
  global.fetch = async (url, opt) => { sent.push(decrypt(opt.body)); return { status: 201 }; };
  try {
    const post = (path, data) => W.handle(new Request("https://w.dev" + path, { method: "POST", body: JSON.stringify(data) }), env);
    const r = await post("/api/sync", { subscription: sub, tz: "Europe/Vienna", items: [{ at: "10:25", title: "M2", body: "B", tag: "m2" }, { at: "12:10", title: "W2", body: "115 ml", tag: "w2" }] });
    assert.equal(r.status, 200);
    const wien = (h, mi) => new Date(Date.UTC(2026, 9, 5, h - 2, mi)); // Oktober: Wien = UTC+2
    await W.tick(env, wien(10, 24)); assert.equal(sent.length, 0, "noch nicht fällig");
    await W.tick(env, wien(10, 25)); assert.equal(sent.length, 1); assert.match(sent[0], /"title":"M2"/);
    await W.tick(env, wien(10, 26)); assert.equal(sent.length, 1, "nicht doppelt");
    await W.tick(env, wien(12, 11)); assert.equal(sent.length, 2, "verpasste Runde nachgeholt");
    await W.tick(env, wien(10, 25 + 1440)); assert.equal(sent.length, 3, "am nächsten Tag wieder");
    global.fetch = async () => ({ status: 410 });
    await W.tick(env, wien(12, 10 + 1440));
    assert.deepEqual(JSON.parse(kv.get("index")), [], "abgelaufenes Abo entfernt");
    const bad = await post("/api/sync", { subscription: { endpoint: "http://x" }, items: [] });
    assert.equal(bad.status, 400, "ungültige Anmeldung abgelehnt");
  } finally { global.fetch = origFetch; }
});

test("Erinnerungen in den Vorgaben: Karte mit Optionen, ohne Push-Fähigkeit ein klarer Hinweis statt Einschalten", () => {
  const w = boot({ settings: { kcal: 750, weight: 8.5, mahlzeiten: 4, view: "vorgaben" } });
  assert.ok($(w, "push-card"), "Karte vorhanden");
  assert.ok($(w, "push-meals").checked && $(w, "push-water").checked, "Mahlzeiten und Wasser standardmäßig an");
  // Segment „Mahlzeiten · Wasser · beides · keine“ setzt dieselben zwei Einstellungen wie früher die Häkchen
  const kind = () => [...w.document.querySelectorAll("#push-kind .active")].map(b => b.dataset.kind).join();
  assert.equal(kind(), "both");
  for (const [k, m, wa] of [["meals", true, false], ["water", false, true], ["none", false, false], ["both", true, true]]) {
    fire(w, w.document.querySelector('#push-kind [data-kind="' + k + '"]'));
    const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings;
    assert.deepEqual([st.pushMeals, st.pushWater, kind()], [m, wa, k], "Segment " + k);
  }
  const wOld = boot({ settings: { kcal: 750, weight: 8.5, mahlzeiten: 4, view: "vorgaben", pushMeals: false, pushWater: true } });
  assert.equal(wOld.document.querySelector("#push-kind .active").dataset.kind, "water", "alte Einstellung „nur Wasser“ bleibt");
  assert.equal($(w, "push-lead").value, "5", "5 min vorher");
  assert.match($(w, "push-status").textContent, /kann keine Push-Nachrichten|Home-Bildschirm|Online-Version/);
  assert.ok($(w, "push-toggle").disabled, "ohne Push-Fähigkeit nicht einschaltbar");
  assert.match(read("sw.js"), /addEventListener\("push"/, "Service Worker zeigt Push-Nachrichten an");
  assert.match(read("sw.js"), /notificationclick/, "Tipp öffnet die App");
});

test("Bedarf schätzen: Schofield × Krick-Faktoren, 60–70 % und Referenz gesunder Kinder; Alter aus dem Geburtsdatum, ändert die Verordnung nicht", () => {
  const iso = (monthsAgo) => { const t = new Date(); t.setDate(1); t.setMonth(t.getMonth() - monthsAgo); return t.getFullYear() + "-" + String(t.getMonth() + 1).padStart(2, "0") + "-01"; };
  const w = boot({ settings: { kcal: 750, weight: 8.5, ratio: 1.5, mahlzeiten: 4, view: "vorgaben" } });
  assert.match($(w, "bd-out").textContent, /Geburtsdatum eintragen/);
  const b = $(w, "bd-birth"); b.value = iso(26); fire(w, b, "change");
  assert.match($(w, "bd-age").textContent, /^2 J [12] M$/, "Alter läuft automatisch: " + $(w, "bd-age").textContent);
  let t = $(w, "bd-out").textContent;
  // Mädchen, 8,5 kg, < 3 J: Grundumsatz 58,317 × 8,5 − 31,1 = 464,6; liegt viel 1,15 · normal 1,0 · Zunahme 5 g/Tag → 559
  assert.match(t, /Krick-Formel \(1992\): 559 kcal \(66\/kg\) – Schätzung für euer Kind aus Gewicht, Alter und Geschlecht, bei „liegt viel“ und normaler Muskelspannung/, t);
  assert.match(t, /ESPGHAN-Leitlinie \(2017\): 411–480 kcal – Faustregel für Kinder, die nicht gehen: 60–70\s% von gesunden Kindern/);
  assert.match(t, /FAO\/WHO \(2004\): 685 kcal \(81\/kg\) – Bedarf gesunder Kinder gleichen Alters/);
  assert.match(t, /Keine feste Empfehlung/);
  assert.match(t, /Eiweiß 1,5 g\/kg ausreichend/);
  // Bewegung „geht“, Spannung „erhöht“ → 464,6 × 1,1 × 1,3 + 25 = 689
  const m = $(w, "bd-mobil"); m.value = "geht"; fire(w, m, "change");
  const to = $(w, "bd-tonus"); to.value = "erhoeht"; fire(w, to, "change");
  assert.match($(w, "bd-out").textContent, /Krick-Formel \(1992\): 689 kcal/);
  assert.match($(w, "bd-out").textContent, /FAO\/WHO \(2004\): 685 kcal/);
  assert.doesNotMatch($(w, "bd-out").textContent, /ESPGHAN/, "geht: keine Faustregel für Kinder, die nicht gehen");
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.kcal, 750, "Verordnung unverändert");
  // Eigener Wert 750 bleibt; der Vorschlag daneben bleibt nach Gewicht (8,5 × 80 = 680) – die Schätzung ändert ihn nicht
  assert.match($(w, "reset-kcal").textContent, /Vorschlag 680/);
  // kurz vor dem 3. Geburtstag: Hinweis auf den Formelwechsel
  b.value = iso(34); fire(w, b, "change");
  assert.match($(w, "bd-out").textContent, /Am 3\. Geburtstag wechselt die Formel/);
  // sehr niedrige Verordnung → Hinweis zu Vitaminen und Mineralstoffen
  const k = $(w, "set-kcal"); k.value = "400"; fire(w, k, "input");
  assert.match($(w, "bd-out").textContent, /Verordnung unter 70 % von Gleichaltrigen/);
});

test("Bedarf schätzen ändert die Verordnung nicht von selbst – „Krick-Schätzung übernehmen“ mit Rückgängig", () => {
  const iso = (mo) => { const n = new Date(); const b = new Date(n.getFullYear(), n.getMonth() - mo, Math.min(n.getDate(), 28)); return b.getFullYear() + "-" + String(b.getMonth() + 1).padStart(2, "0") + "-" + String(b.getDate()).padStart(2, "0"); };
  const w = boot({ settings: { kcal: "", kcalMin: "", weight: 8.5, ratio: 1.5, mahlzeiten: 4, view: "vorgaben" } });
  // ohne Geburtsdatum: 80 kcal/kg
  assert.equal(shown(w, "set-kcal"), "680");
  assert.match($(w, "src-kcal").textContent, /Vorschlag · 80 kcal\/kg/);
  const b = $(w, "bd-birth"); b.value = iso(26); fire(w, b, "change");
  // mit Geburtsdatum: Vorschlag und Minimum bleiben nach Gewicht; der Bereich laut Schätzungen wird nur angezeigt
  assert.equal(shown(w, "set-kcal"), "680");
  assert.match($(w, "src-kcal").textContent, /Vorschlag · 80 kcal\/kg/);
  assert.equal(shown(w, "set-kcalmin"), "600");
  assert.match(fact(w, "verordnung-summary", "bereich"), /^Bereich laut Schätzungen410–690kcal\/Tag · ESPGHAN–FAO\/WHO/);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.kcal || "", "", "kein eigener Wert gespeichert");
  // Übernehmen: Mädchen, liegt viel, normal → Krick 559 ≈ 560
  const ap = $(w, "bd-apply"); assert.ok(ap, "Knopf zum Übernehmen"); assert.match(ap.textContent, /560 kcal/);
  fire(w, ap);
  assert.equal(shown(w, "set-kcal"), "560");
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.kcal, 560);
  assert.ok(!$(w, "bd-apply"), "übernommen – Knopf weg");
  const undo = [...w.document.querySelectorAll("#toast button")].find(x => /Rückgängig/.test(x.textContent));
  fire(w, undo);
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.kcal || "", "", "Rückgängig stellt den Vorschlag wieder her");
  assert.equal(shown(w, "set-kcal"), "680");
});


test("Geräte-Abgleich: verschlüsselt über den Dienst, Koppeln per Code, jüngere Einstellung gewinnt, Lokales bleibt lokal", async () => {
  const W = await import("data:text/javascript;base64," + Buffer.from(read("push-worker/worker.js")).toString("base64"));
  const kv = new Map(), env = { PUSH_KV: { get: async (k, t) => kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } } };
  // Dienst direkt: Konflikt bei veralteter Revision, Kopplungs-Code nur einmal abrufbar
  const call = async (p, body) => { const r = await W.handle(new Request("https://dienst.test" + p, { method: "POST", body: JSON.stringify(body) }), env); return { status: r.status, j: await r.json() }; };
  const hid = "a".repeat(64);
  assert.deepEqual((await call("/api/state/get", { id: hid })).j, { rev: 0 });
  assert.equal((await call("/api/state/put", { id: hid, baseRev: 0, data: "x" })).j.rev, 1);
  const cf = await call("/api/state/put", { id: hid, baseRev: 0, data: "y" });
  assert.equal(cf.status, 409); assert.equal(cf.j.rev, 1); assert.equal(cf.j.data, "x");
  assert.equal((await call("/api/state/get", { id: "kurz" })).status, 400, "ungültige Adresse");
  await call("/api/pair/put", { id: hid, blob: "b" });
  assert.equal((await call("/api/pair/get", { id: hid })).j.blob, "b");
  assert.equal((await call("/api/pair/get", { id: hid })).status, 404, "Code nur einmal verwendbar");
  kv.clear();

  // Zwei Geräte, beide reden über fetch mit demselben Dienst
  const device = (stored) => boot(stored, (w) => {
    Object.defineProperty(w, "crypto", { value: require("crypto").webcrypto, configurable: true });
    w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
    w.fetch = (url, opts) => W.handle(new Request(url, opts), env);
  });
  const settle = async (w, pred, what) => { for (let i = 0; i < 100; i++) { if (pred()) return; await new Promise(r => setTimeout(r, 20)); } assert.fail("Zeitüberschreitung: " + what + " · " + $(w, "sync-status").textContent); };
  const A = device({ settings: { weight: 8.5, ratio: 1.5, mahlzeiten: 4, view: "vorgaben", pushUrl: "https://dienst.test" }, favorites: ["std:Hendl & Brokkoli"] });
  const B = device({ settings: { weight: 12, ratio: 2, mahlzeiten: 5, view: "heute", pushUrl: "https://dienst.test" } });
  try {
    assert.match($(A, "sync-status").textContent, /Ausgeschaltet/);
    assert.ok($(A, "sync-code-btn").hidden && !$(A, "sync-enable").hidden);
    const rev = () => { const e = [...kv.entries()].find(([k]) => k.indexOf("st:") === 0); return e ? JSON.parse(e[1]).rev : 0; };
    const meta = (w) => JSON.parse(w.localStorage.getItem("ketoplaner.sync") || "null");
    fire(A, $(A, "sync-enable"));
    await settle(A, () => rev() === 1 && meta(A) && meta(A).at, "A eingeschaltet");
    assert.match($(A, "sync-status").textContent, /Eingeschaltet/);
    const stored = [...kv.entries()].find(([k]) => k.indexOf("st:") === 0);
    assert.ok(stored, "Stand beim Dienst gespeichert");
    assert.doesNotMatch(stored[1], /Hendl|weight|8\.5/, "beim Dienst nur verschlüsselt");
    // Code erzeugen und auf B eingeben
    fire(A, $(A, "sync-code-btn"));
    await settle(A, () => !$(A, "sync-code").hidden, "Code angezeigt");
    const code = $(A, "sync-code").querySelector(".sync-code").textContent;
    assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    $(B, "sync-join-code").value = code.toLowerCase();
    fire(B, $(B, "sync-join"));
    await settle(B, () => meta(B) && meta(B).at, "B verbunden");
    assert.match($(B, "sync-status").textContent, /Eingeschaltet/);
    const sB = () => JSON.parse(B.localStorage.getItem("ketoplaner.v5"));
    const sA = () => JSON.parse(A.localStorage.getItem("ketoplaner.v5"));
    assert.equal(sB().settings.weight, 8.5, "B übernimmt den gemeinsamen Stand");
    assert.equal(sB().settings.ratio, 1.5); assert.equal(sB().settings.mahlzeiten, 4);
    assert.deepEqual(sB().favorites, ["std:Hendl & Brokkoli"]);
    assert.equal(sB().settings.view, "heute", "Ansicht bleibt je Gerät");
    // B ändert das Gewicht, A ändert gleichzeitig die Mahlzeiten → beides bleibt erhalten
    const wB = $(B, "set-weight"); wB.value = "9"; fire(B, wB, "input");
    const r0 = rev();
    fire(B, $(B, "sync-now"));
    await settle(B, () => rev() > r0 && !meta(B).dirty, "B hochgeladen");
    fire(A, A.document.querySelector('#mahlzeiten-ctl button[data-mahl="3"]'));
    fire(A, $(A, "sync-now"));
    await settle(A, () => sA().settings.weight === 9, "A bekommt das Gewicht von B");
    assert.equal(sA().settings.mahlzeiten, 3, "eigene Änderung von A bleibt");
    fire(B, $(B, "sync-now"));
    await settle(B, () => sB().settings.mahlzeiten === 3, "B bekommt die Mahlzeiten von A");
    assert.equal(sB().settings.weight, 9);
    assert.equal($(B, "set-weight").value, "9", "Anzeige auf B aktualisiert");
    // Code ist verbraucht
    const C = device({ settings: { pushUrl: "https://dienst.test" } });
    try {
      $(C, "sync-join-code").value = code; fire(C, $(C, "sync-join"));
      await settle(C, () => /Code unbekannt/.test(C.document.body.textContent), "Hinweis bei verbrauchtem Code");
      assert.match($(C, "sync-status").textContent, /Ausgeschaltet/);
    } finally { await new Promise(r => setTimeout(r, 100)); C.close(); }
    // Ausschalten wirkt nur lokal
    fire(B, $(B, "sync-off"));
    assert.match($(B, "sync-status").textContent, /Ausgeschaltet/);
    assert.equal(sB().settings.weight, 9, "Daten bleiben auf dem Gerät");
    assert.equal(meta(B), null);
  } finally { await new Promise(r => setTimeout(r, 300)); A.close(); B.close(); }
});

test("Vorgaben: Liste mit Unterseiten; Verordnung gesperrt bis „Bearbeiten“, Abbrechen stellt her, Speichern mit Rückgängig", () => {
  const w = boot({ settings: { view: "vorgaben", weight: 8, ratio: 1.8, mahlzeiten: 5, mctShare: 0.1, kcal: "", kcalMin: "" } });
  const d = w.document;
  assert.equal($(w, "vg-list").hidden, false);
  assert.deepEqual([...d.querySelectorAll("#vg-list .vg-name")].map(e => e.textContent), ["Verordnung", "Wachstum", "Lebensmittel und Rezepte", "Küche", "Erinnerungen und Daten"]);
  assert.equal($(w, "vgs-verordnung").textContent, "1,8 : 1 · 640 kcal · 800 ml · MCT 10 %");
  // Unterseite öffnen und zurück
  fire(w, d.querySelector('[data-vg="kueche"]'));
  assert.equal($(w, "vg-list").hidden, true);
  assert.equal(d.querySelector('[data-vgpage="kueche"]').hidden, false);
  fire(w, d.querySelector('[data-vgpage="kueche"] [data-vgback]'));
  assert.equal($(w, "vg-list").hidden, false);
  // Verordnung: Ansicht gesperrt, Werte mit Herkunft
  fire(w, d.querySelector('[data-vg="verordnung"]'));
  assert.equal($(w, "vo-editbox").hidden, true, "Felder erst nach „Bearbeiten“");
  assert.match($(w, "vo-view").textContent, /Verhältnis \(Fett : Eiweiß \+ KH\)1,8 : 1/, "ohne Untertitel „Verordnung“");
  assert.match($(w, "vo-view").textContent, /Kalorien pro TagVorschlag · 80 kcal\/kg640 kcalFlüssigkeit pro Tagwächst mit den Kalorien800 ml/);
  assert.match($(w, "vo-view").textContent, /MCT-Anteil am ÖlRest Rapsöl · Verhältnis wird gehalten10 %/);
  // Bearbeiten → Feld ändern → Abbrechen stellt den alten Stand her
  fire(w, $(w, "vo-edit"));
  assert.equal($(w, "vo-editbox").hidden, false); assert.equal($(w, "vo-view").hidden, true);
  const k = $(w, "set-kcal"); k.value = "700"; fire(w, k, "input");
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.kcal, 700, "wirkt sofort (Kennzahlen rechnen mit)");
  fire(w, $(w, "vo-cancel"));
  assert.equal($(w, "vo-editbox").hidden, true);
  assert.notEqual(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.kcal, 700, "Abbrechen: alter Stand");
  assert.match($(w, "vo-view").textContent, /640 kcal/);
  // Bearbeiten → ändern → Speichern → Meldung mit Rückgängig
  fire(w, $(w, "vo-edit"));
  const k2 = $(w, "set-kcal"); k2.value = "720"; fire(w, k2, "input");
  fire(w, $(w, "vo-save"));
  assert.match($(w, "vo-view").textContent, /720 kcal/);
  assert.match($(w, "toast").textContent, /Verordnung gespeichert/);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.match($(w, "vo-view").textContent, /640 kcal/, "Rückgängig");
  // Bedarf schätzen ist eine Unterseite der Verordnung
  fire(w, d.querySelector('[data-vgpage="verordnung"] [data-vg="bedarf"]'));
  assert.equal($(w, "bedarf-card").hidden, false);
  // Pille im Kopf öffnet Vorgaben › Verordnung
  fire(w, d.querySelector('.tabbar button[data-view="rezepte"]'));
  fire(w, $(w, "rx-chip"));
  assert.equal(d.querySelector('[data-vgpage="verordnung"]').hidden, false);
});

test("Tagesplan: Mahlzeiten anordnen (Alt+↑/↓ wie Ziehen) – andere rücken nach, Uhrzeiten bleiben, Rückgängig", () => {
  const plan = [{ key: "std:Hendl & Zucchini" }, { key: "std:Ei & Spinat" }, { key: null }, { key: "std:Lachs & Brokkoli" }];
  const w = boot({ settings: { kcal: 750, ratio: 1.5, mahlzeiten: 4, weight: 8.5, view: "heute" }, dayPlan: plan });
  const keys = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5")).dayPlan.map(s => s.key);
  const row = (i) => w.document.querySelector('#heute-content .zp-row.slot[data-open="' + i + '"]');
  const times = () => [...w.document.querySelectorAll("#heute-content .zp-row.slot .zp-time")].map(e => e.textContent);
  const t0 = times();
  const key = (el, k) => el.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, altKey: true, bubbles: true }));
  key(row(0), "ArrowDown");
  assert.deepEqual(keys(), ["std:Ei & Spinat", "std:Hendl & Zucchini", null, "std:Lachs & Brokkoli"], "Mahlzeit 1 eine nach unten");
  assert.deepEqual(times(), t0, "Uhrzeiten gehören zu den Plätzen");
  assert.match(w.document.querySelector(".toast").textContent, /Mahlzeit verschoben – jetzt um /);
  [...w.document.querySelectorAll(".toast button")].find(b => /Rückgängig/.test(b.textContent)).click();
  assert.deepEqual(keys(), plan.map(s => s.key), "Rückgängig stellt die Reihenfolge wieder her");
  key(row(3), "ArrowUp");
  assert.deepEqual(keys(), ["std:Hendl & Zucchini", "std:Ei & Spinat", "std:Lachs & Brokkoli", null], "auch auf einen leeren Platz");
  key(row(0), "ArrowUp");
  assert.equal(keys()[0], "std:Hendl & Zucchini", "über den ersten Platz hinaus passiert nichts");
});

test("Eigene Lebensmittel: anlegen, im Editor und als Fett wählbar, umbenennen zieht Rezepte mit, Löschen gesperrt solange verwendet", () => {
  const w = boot({ settings: { mctShare: 0, kcal: 700, mahlzeiten: 5, view: "vorgaben" } });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  const put = (id, v) => { const e = $(w, id); e.value = v; fire(w, e, "input"); };
  assert.match($(w, "vgs-lebensmittel").textContent, /keine eigenen Lebensmittel/);
  // anlegen: Mandelmus als Fett
  fire(w, $(w, "cf-add")); assert.ok(!$(w, "cf-form").hidden);
  put("cf-name", "Mandelmus"); put("cf-eiweiss", "21"); put("cf-fett", "55,5"); put("cf-kh", "7");
  assert.equal($(w, "cf-kcal").placeholder, "612", "kcal-Vorschlag aus 4/9/4");
  $(w, "cf-fat").checked = true;
  fire(w, $(w, "cf-save"));
  assert.deepEqual(st().customFoods, [{ name: "Mandelmus", kategorie: "Eigene", eiweiss: 21, fett: 55.5, kh: 7, fat: true }]);
  assert.match($(w, "cf-list").textContent, /Mandelmus.*E 21,0 · F 55,5 · KH 7,0 g · 612 kcal/);
  // doppelter Name und unsinnige Werte werden abgelehnt
  fire(w, $(w, "cf-add")); put("cf-name", "butter"); put("cf-fett", "80"); fire(w, $(w, "cf-save"));
  assert.match($(w, "cf-msg").textContent, /gibt es schon/); assert.ok($(w, "cf-msg").classList.contains("warn"));
  put("cf-name", "Nussmischung"); put("cf-eiweiss", "50"); put("cf-fett", "60"); fire(w, $(w, "cf-save"));
  assert.match($(w, "cf-msg").textContent, /nicht mehr als 100 g/);
  fire(w, $(w, "cf-cancel")); assert.ok($(w, "cf-form").hidden);
  // im Editor: als Zutat (eigene Gruppe) und als Fett zum Ausgleich
  fire(w, $(w, "compose-btn"));
  const c = $(w, "compose-content");
  const sel = c.querySelector("#compose-rows .food-select");
  assert.equal(sel.querySelector("optgroup").label, "Eigene Lebensmittel");
  assert.ok([...c.querySelectorAll("#compose-fats .food-select option")].some(o => o.value === "Mandelmus"), "als Fett wählbar");
  sel.value = "Hühnerbrust ohne Haut"; fire(w, sel, "change");
  const fs = c.querySelector("#compose-fats .food-select"); fs.value = "Mandelmus"; fire(w, fs, "change");
  assert.match(c.querySelector(".ing-row.fatrow").textContent, /Mandelmus.*stellt das Verhältnis ein/);
  const nm = c.querySelector("#compose-name"); nm.value = "Hendl mit Mandel"; fire(w, nm, "input");
  fire(w, c.querySelector("#compose-save")); fire(w, $(w, "compose-close"));
  assert.ok(st().savedRecipes[0].items.some(it => it.food === "Mandelmus"));
  // umbenennen: das eigene Rezept rechnet mit dem neuen Namen weiter
  fire(w, $(w, "cf-list").querySelector('[data-cf="Mandelmus"]'));
  put("cf-name", "Mandelmus weiß"); fire(w, $(w, "cf-save"));
  assert.ok(st().savedRecipes[0].items.some(it => it.food === "Mandelmus weiß") && !st().savedRecipes[0].items.some(it => it.food === "Mandelmus"));
  // löschen gesperrt, solange das Rezept (bzw. der Entwurf) es verwendet
  fire(w, $(w, "cf-list").querySelector("[data-cf]")); fire(w, $(w, "cf-del"));
  assert.match($(w, "cf-msg").textContent, /Wird in „Hendl mit Mandel“.*verwendet/);
  assert.equal(st().customFoods.length, 1, "nicht gelöscht");
});

test("Rezepte ausblenden (Standard) und löschen (eigene): ohne Rückfrage, mit Rückgängig, Liste zum Einblenden", () => {
  const w = boot({ settings: { mctShare: 0, kcal: 700, mahlzeiten: 5, view: "rezepte" }, favorites: ["std:Hendl & Brokkoli"],
    savedRecipes: [{ key: "cus:1", name: "Mein Brei", items: [{ food: "Hühnerbrust ohne Haut", grams: 20 }, { food: "Karfiol gekocht", grams: 40 }, { food: "Butter", grams: 8 }] }],
    dayPlan: [{ key: "cus:1" }, { key: "std:Hendl & Brokkoli" }, { key: null }, { key: null }, { key: null }] });
  w.confirm = () => { throw new Error("keine Rückfrage"); };
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  const names = () => tiles(w).map(t => t.querySelector(".tile-name").textContent);
  // Standard-Rezept ausblenden (Blatt Anpassen)
  let c = openRecipe(w, "Hendl & Brokkoli");
  fire(w, c.querySelector("#hide-btn"));
  assert.ok(!names().includes("Hendl & Brokkoli"), "nicht mehr in der Liste");
  assert.deepEqual(st().hiddenRecipes, ["std:Hendl & Brokkoli"]);
  assert.match($(w, "recipe-list").textContent, /1 Rezept ist ausgeblendet/);
  assert.match($(w, "hidden-list").textContent, /Hendl & Brokkoli/);
  assert.equal(st().dayPlan[1].key, "std:Hendl & Brokkoli", "Tagesplan bleibt");
  fire(w, $(w, "hidden-list").querySelector("[data-unhide]"));
  assert.ok(names().includes("Hendl & Brokkoli") && st().hiddenRecipes.length === 0, "wieder eingeblendet");
  // eigenes Rezept löschen und zurückholen
  c = openRecipe(w, "Mein Brei");
  fire(w, c.querySelector("#del-btn"));
  assert.ok(!names().includes("Mein Brei")); assert.equal(st().savedRecipes.length, 0); assert.equal(st().dayPlan[0].key, null);
  assert.match($(w, "toast").textContent, /„Mein Brei“ gelöscht/);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.ok(names().includes("Mein Brei")); assert.equal(st().dayPlan[0].key, "cus:1", "Rückgängig stellt auch den Tagesplan her");
  // Kurzmenü per Rechtsklick (Finger: langes Drücken)
  const t = tiles(w).find(x => x.querySelector(".tile-name").textContent === "Hendl & Erbsen");
  t.dispatchEvent(new w.MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  assert.ok(!$(w, "action-overlay").hidden); assert.match($(w, "action-overlay").textContent, /Hendl & Erbsen.*Ausblenden/);
  fire(w, $(w, "action-overlay").querySelector("[data-act]"));
  assert.ok($(w, "action-overlay").hidden && !names().includes("Hendl & Erbsen"));
});

test("Backup und Abgleich: eigene Lebensmittel und ausgeblendete Rezepte werden geprüft übernommen", () => {
  const w = boot({ customFoods: [{ name: " Leinöl ", fett: 99.9, eiweiss: -1, fat: 1 }, { name: "" }, "kaputt", { name: "leinöl", fett: 5 }], hiddenRecipes: ["std:Hendl & Erbsen", 7] });
  const st = JSON.parse(w.localStorage.getItem("ketoplaner.v5") || "{}");
  assert.ok(!tiles(w).some(t => t.querySelector(".tile-name").textContent === "Hendl & Erbsen"), "ausgeblendet");
  w.document.querySelector('[data-vg="lebensmittel"]').click();
  assert.match($(w, "cf-list").textContent, /Leinöl.*E 0,0 · F 99,9/);
  assert.equal($(w, "cf-list").querySelectorAll("[data-cf]").length, 1, "doppelte und kaputte Einträge verworfen");
});

test("Tausch: Fleisch (Huhn, Pute, Rind, Schwein, Kalb) und Fisch, Mengen laut Diätologie / nach Eiweiß / eigene, eigene Lebensmittel", () => {
  const w = boot({ settings: { mctShare: 0, kcal: 700, mahlzeiten: 5, ratio: 1.8 },
    customFoods: [{ name: "Hirschfilet", kategorie: "Fleisch", eiweiss: 22.8, fett: 2, kh: 0, swap: "fleisch", swapGrams: 25 }] });
  let c = openRecipe(w, "Hendl & Brokkoli");
  const seg = () => [...c.querySelectorAll('.pane[data-pane=anpassen] .meat-swap:not(.oil) button[data-meat]')].map(b => b.textContent);
  assert.deepEqual(seg(), ["Huhn", "Pute", "Rind", "Schwein", "Kalb", "Hirschfilet"]);
  const txt = c.querySelector(".pane[data-pane=anpassen] .meat-swap .adj-text").textContent;
  assert.match(txt, /so viel entspricht 20 g Huhn\): Pute 18 g · Rind 30 g laut Diätologie/);
  assert.match(txt, /Hirschfilet 25 g eigene Werte/);
  assert.match(txt, /Schwein 21 g · Kalb 22 g nach Eiweiß berechnet\./);
  // Kalb wählen: Kalbfleisch in Tabelle und Zubereitung, Verhältnis bleibt
  fire(w, c.querySelector('.meat-swap button[data-meat="kalb"]')); c = $(w, "detail-content");
  assert.match(c.querySelector(".pane[data-pane=anpassen] .portion-line").textContent, /^Fleisch getauscht: Kalb/);
  assert.ok([...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row")].some(r => /Kalbsschnitzelfleisch/.test(r.textContent)));
  assert.match(c.querySelector(".pane[data-pane=zubereitung]").textContent, /Kalbfleisch/);
  assert.ok(Math.abs(ratioOf(c) - 1.8) <= 0.02);
  // Fisch-Rezept: eigene Gruppe Fisch, kein Fleisch
  fire(w, $(w, "detail-close"));
  c = openRecipe(w, "Seelachs & Karotte");
  assert.equal(c.querySelector(".pane[data-pane=anpassen] .meat-swap .overline").textContent, "Fisch");
  assert.deepEqual(seg(), ["Seelachs", "Kabeljau", "Forelle", "Lachs", "Scholle"]);
  // Fisch wird gegen Fisch getauscht: Bezugsgröße 20 g Seelachs, nicht Huhn
  assert.match(c.querySelector(".pane[data-pane=anpassen] .meat-swap .adj-text").textContent, /so viel entspricht 20 g Seelachs\): Kabeljau \d+ g/);
  fire(w, c.querySelector('.meat-swap button[data-meat="lachs"]')); c = $(w, "detail-content");
  assert.ok([...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row")].some(r => /Lachsfilet/.test(r.textContent)));
  assert.match(c.querySelector(".pane[data-pane=zubereitung]").textContent, /Lachs und Karotten klein schneiden/);
  fire(w, $(w, "detail-close"));
  // Vorgaben: Tabelle mit Herkunft; eigener Wert gilt sofort, ↺ zurück
  w.document.querySelector('.tabbar [data-view="vorgaben"]').click();
  w.document.querySelector('[data-vg="lebensmittel"]').click();
  const row = (k) => $(w, "swap-table").querySelector('[data-swap="' + k + '"]');
  assert.equal(row("rind").placeholder, "30"); assert.equal(row("schwein").placeholder, "21"); assert.equal(row("seelachs"), null, "Seelachs ist Bezugsgröße");
  const heads = [...$(w, "swap-table").querySelectorAll(".swap-head")].map(h => h.textContent);
  assert.deepEqual(heads, ["Fleisch≙ 20 g Huhn", "Fisch≙ 20 g Seelachs"]);
  assert.match(row("schwein").closest(".swap-row").textContent, /nach Eiweiß berechnet/);
  row("schwein").value = "24"; fire(w, row("schwein"), "change");
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.swapGrams.schwein, 24);
  assert.match(row("schwein").closest(".swap-row").textContent, /eigener Wert/);
  fire(w, $(w, "swap-table").querySelector('[data-swreset="schwein"]'));
  assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.swapGrams, undefined);
});

test("Werte prüfen: Lebensmittelwerte in der Tabelle ändern, Rezepte rechnen damit, Standard / Alle auf Standard mit Rückgängig", () => {
  const w = boot({ settings: { mctShare: 0, kcal: 700, mahlzeiten: 5, view: "vorgaben" } });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  w.document.querySelector('[data-vg="lebensmittel"]').click();
  assert.equal($(w, "werte-list").closest("details"), null, "Liste dauerhaft sichtbar");
  const box = $(w, "werte-list");
  const row = (n) => [...box.querySelectorAll("tr")].find(r => r.firstElementChild && r.firstElementChild.textContent.trim().startsWith(n));
  // Rezept vorher: Butter-Menge in „Hendl & Zucchini · mit KetoCal“
  const butterG = () => { w.document.querySelector('.tabbar [data-view="rezepte"]').click(); const c = openRecipe(w, "Hendl & Zucchini · mit KetoCal"); const g = kitchenRows(c)["Butter"]; fire(w, $(w, "detail-close")); w.document.querySelector('.tabbar [data-view="vorgaben"]').click(); return g; };
  const g0 = butterG();
  // Zeile antippen → Felder in der Tabelle, Standard als Platzhalter
  fire(w, row("Butter"));
  const ed = box.querySelector("tr.editing");
  assert.ok(ed && /Butter/.test(ed.textContent));
  const inp = (k) => box.querySelector('input[data-k="' + k + '"]');
  assert.equal(inp("fett").placeholder, "82,0"); assert.equal(inp("kcal100").placeholder, "743");
  assert.match(box.querySelector("tr.edit-row").textContent, /Gilt für \d+ Rezepte/);
  // Fett ändern: kcal-Vorschlag folgt, große Abweichung → Hinweis
  inp("fett").value = "50"; fire(w, inp("fett"), "input");
  assert.equal(inp("kcal100").placeholder, "455");
  assert.match($(w, "wt-msg").textContent, /Fett weicht um mehr als ein Drittel vom Standard ab/);
  inp("fett").value = "83"; fire(w, inp("fett"), "input");
  assert.ok($(w, "wt-msg").hidden, "kleine Abweichung ohne Hinweis");
  fire(w, box.querySelector('[data-wact="save"]'));
  assert.deepEqual(st().foodOverrides, { "Butter": { fett: 83 } });
  assert.match($(w, "toast").textContent, /„Butter“ geändert – gilt für \d+ Rezepte/);
  assert.match(row("Butter").textContent, /geändert/); assert.ok(row("Butter").querySelector("td.chg"));
  assert.match($(w, "vgs-lebensmittel").textContent, /1 Wert geändert/);
  assert.ok(butterG() < g0, "mehr Fett je 100 g → weniger Butter im Rezept");
  // Standardwert eintippen = nichts geändert; ungültige Eingabe abgelehnt
  fire(w, row("Rapsöl")); inp("eiweiss").value = "abc"; fire(w, box.querySelector('[data-wact="save"]'));
  assert.match($(w, "wt-msg").textContent, /nur Zahlen/);
  inp("eiweiss").value = "0"; fire(w, box.querySelector('[data-wact="save"]'));
  assert.deepEqual(Object.keys(st().foodOverrides), ["Butter"]);
  // einzeln zurücksetzen, Rückgängig, alle zurücksetzen
  fire(w, box.querySelector('[data-wreset="Butter"]'));
  assert.deepEqual(st().foodOverrides, {});
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.deepEqual(st().foodOverrides, { "Butter": { fett: 83 } });
  fire(w, box.querySelector("[data-wall]"));
  assert.deepEqual(st().foodOverrides, {});
  assert.equal(butterG(), g0, "wieder wie vorher");
  // Backup-Prüfung verwirft Unsinn
  const w2 = boot({ foodOverrides: { "Butter": { fett: "x", eiweiss: 1 }, "Gibt es nicht": { fett: 5 }, "Rapsöl": "kaputt" } });
  w2.document.querySelector('[data-vg="lebensmittel"]').click();
  const b2 = [...$(w2, "werte-list").querySelectorAll("tr")].find(r => r.firstElementChild && /^Butter/.test(r.firstElementChild.textContent));
  assert.match(b2.textContent, /geändert/); assert.equal(b2.children[1].textContent, "1,0", "gültiger Wert übernommen");
  assert.equal(b2.children[2].textContent, "82,0", "ungültiger Wert verworfen → Standard");
  assert.match($(w2, "vgs-lebensmittel").textContent, /1 Wert geändert/, "unbekannte Namen und kaputte Einträge zählen nicht");
});

test("Desktop ab 1100 px: Tagesplan mit Rezept-Panel (nächste Mahlzeit, angetippte, Mahlzeit tauschen) und „Heute“ in der linken Spalte", () => {
  const w = boot({ settings: { view: "heute", weight: 8, ratio: 1.5, mahlzeiten: 4, kcal: 650, mctShare: 0 },
    dayPlan: [{ key: "std:Compleat & KetoCal" }, { key: "std:Hendl & Zucchini (mit KetoCal)" }, { key: "std:Compleat & KetoCal" }, { key: "std:Lachs & Brokkoli" }] }, (win) => {
    win.matchMedia = () => ({ matches: true, addEventListener() {}, addListener() {} });
    const RD = win.Date; // 9:40 Uhr
    win.Date = class extends RD { constructor(...a) { if (a.length) super(...a); else super(2026, 9, 6, 9, 40); } static now() { return new RD(2026, 9, 6, 9, 40).getTime(); } };
  });
  try {
    const ov = $(w, "detail-overlay"), title = () => ov.querySelector(".detail-head .title").textContent;
    const sel = () => [...w.document.querySelectorAll("#heute-content .zp-row.slot.sel")].map(r => r.dataset.open);
    assert.equal(ov.parentElement.id, "hp-panel"); assert.equal(ov.hidden, false);
    assert.match(title(), /^Hendl & Zucchini/); assert.deepEqual(sel(), ["1"]);
    assert.equal(ov.querySelector(".dh-when").textContent, "Nächste Mahlzeit · 10:30");
    assert.ok($(w, "slot-swap-btn") && !$(w, "today-btn"), "Mahlzeit tauschen statt Für heute einplanen");
    // linke Spalte: Verordnung bleibt, darunter „Heute“ ohne Tagesbilanz rechts
    const side = $(w, "side-heute");
    assert.equal(side.hidden, false); assert.match(side.textContent, /4 von 4 geplant/);
    assert.deepEqual([...side.querySelectorAll(".side-row span")].map(s => s.textContent), ["Verhältnis", "Kalorien", "Eiweiß", "Flüssigkeit"]);
    assert.equal(w.document.querySelector(".dk-bilanz"), null);
    assert.match($(w, "side-rx").textContent, /Kalorien am Tag/);
    // andere Mahlzeit antippen → Panel zeigt sie; „Mahlzeit tauschen“ öffnet die Auswahl für diese Uhrzeit
    fire(w, w.document.querySelector('#heute-content .zp-row.slot[data-open="3"]'));
    assert.match(title(), /^Lachs & Brokkoli/); assert.deepEqual(sel(), ["3"]);
    assert.equal(ov.querySelector(".dh-when").textContent, "Mahlzeit um 17:30");
    fire(w, $(w, "slot-swap-btn"));
    assert.equal($(w, "picker-overlay").hidden, false); assert.equal($(w, "picker-title").textContent, "Rezept für 17:30");
    fire(w, $(w, "picker-close"));
    // Rezepte: Panel dort, linke Spalte ohne „Heute“; zurück im Tagesplan wieder die nächste Mahlzeit
    w.document.querySelector('.side-nav [data-view="rezepte"]').click();
    assert.equal(ov.parentElement.id, "rz-panel"); assert.equal(side.hidden, true);
    assert.ok($(w, "today-btn") && !ov.querySelector(".dh-when"));
    w.document.querySelector('.side-nav [data-view="heute"]').click();
    assert.equal(ov.parentElement.id, "hp-panel"); assert.match(title(), /^Hendl & Zucchini/); assert.deepEqual(sel(), ["1"]);
  } finally { w.close(); }
});

test("Rezept aus dem Tagesplan als Fenster (Handy / schmal): Uhrzeit im Kopf, „Mahlzeit tauschen“ öffnet die Auswahl", () => {
  const w = boot({ settings: { view: "heute", weight: 8, ratio: 1.5, mahlzeiten: 4, kcal: 650, mctShare: 0 },
    dayPlan: [{ key: "std:Compleat & KetoCal" }, { key: "std:Hendl & Zucchini (mit KetoCal)" }, { key: null }, { key: null }] });
  fire(w, w.document.querySelector('#heute-content .zp-row.slot[data-open="1"]'));
  const ov = $(w, "detail-overlay");
  assert.equal(ov.hidden, false); assert.equal(ov.querySelector(".dh-when").textContent, "Mahlzeit um 10:30");
  assert.ok(!$(w, "today-btn"));
  fire(w, $(w, "slot-swap-btn"));
  assert.equal(ov.hidden, true, "Fenster schließt");
  assert.equal($(w, "picker-overlay").hidden, false); assert.equal($(w, "picker-title").textContent, "Rezept für 10:30");
  // aus Rezepte geöffnet bleibt es „Für heute einplanen“
  fire(w, $(w, "picker-close"));
  w.document.querySelector('.tabbar [data-view="rezepte"]').click();
  openRecipe(w, "Hendl & Zucchini · mit KetoCal");
  assert.ok($(w, "today-btn") && !ov.querySelector(".dh-when"));
});

test("Eine Mahlzeit im Tagesplan für sich ändern: Gramm und Fleisch nur für diese Uhrzeit, ↺ zurück zum Rezept, wandert beim Verschieben mit", () => {
  const w = boot({ settings: { view: "heute", weight: 8, ratio: 1.8, mahlzeiten: 4, kcal: 700, mctShare: 0 },
    dayPlan: [{ key: "std:Compleat & KetoCal" }, { key: "std:Hendl & Zucchini" }, { key: "std:Compleat & KetoCal" }, { key: null }] });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  const row = (i) => w.document.querySelector('#heute-content .zp-row.slot[data-open="' + i + '"]');
  const ing = (i, re) => { const r = [...row(i).querySelectorAll(".zp-ing *")].find(e => e.children.length === 0 && re.test(e.textContent)); return r && r.parentElement.textContent; };
  const g0 = ing(0, /Compleat/);
  // Compleat um 14:00 (Platz 3) öffnen und eine Menge ändern
  fire(w, row(2));
  let c = $(w, "detail-content");
  assert.match(c.querySelector(".dh-when").textContent, /^Mahlzeit um /);
  assert.match(c.querySelector(".foot-hint").textContent, /Änderungen gelten nur für die Mahlzeit um/);
  const inp = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row")].find(r => /Compleat/.test(r.textContent)).querySelector("input.g-edit");
  inp.value = String(Math.round(parseFloat(inp.value.replace(",", ".")) * 1.2)); fire(w, inp, "change");
  assert.ok(st().dayPlan[2].portion > 1.1, "Faktor bei dieser Mahlzeit"); assert.deepEqual(st().portion, {}, "nichts beim Rezept");
  assert.equal(ing(0, /Compleat/), g0, "7:00 unverändert");
  assert.notEqual(ing(2, /Compleat/), g0, "14:00 geändert");
  assert.match(row(2).querySelector(".zp-name").textContent, /· eigene Menge/);
  c = $(w, "detail-content");
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .portion-line").textContent, /gilt nur für .*↺ zurück zum Rezept/);
  // ↺ zurück zum Rezept, mit Rückgängig
  fire(w, c.querySelector(".slot-reset"));
  assert.equal(st().dayPlan[2].portion, undefined); assert.equal(ing(2, /Compleat/), g0);
  [...w.document.querySelectorAll(".toast button")].find(b => /Rückgängig/.test(b.textContent)).click();
  assert.ok(st().dayPlan[2].portion > 1.1, "Rückgängig holt die Änderung zurück");
  fire(w, $(w, "detail-close"));
  // Fleisch nur für diese Mahlzeit tauschen: bleibt im Plan, Name „· mit Pute“, Zutat Putenbrust
  fire(w, row(1)); c = $(w, "detail-content");
  fire(w, c.querySelector('.meat-swap button[data-meat="pute"]'));
  assert.equal(st().dayPlan[1].meat, "pute");
  assert.match(row(1).querySelector(".zp-name").textContent, /Hendl & Zucchini · mit Pute/);
  assert.match(row(1).querySelector(".zp-ing").textContent, /Putenbrust/);
  c = $(w, "detail-content");
  assert.match(c.querySelector(".pane[data-pane=anpassen] .adj-text").textContent, /^Gilt nur für die Mahlzeit um/);
  fire(w, $(w, "detail-close"));
  // Aus Rezepte geöffnet: das Rezept wie gewohnt (Huhn, Standardmenge)
  w.document.querySelector('.tabbar [data-view="rezepte"]').click();
  c = openRecipe(w, "Hendl & Zucchini");
  assert.ok(!c.querySelector(".dh-when")); assert.ok(c.querySelector('.meat-swap button[data-meat="huhn"]').classList.contains("active"));
  fire(w, $(w, "detail-close"));
  // Verschieben: die Änderungen wandern mit; anderes Rezept wählen lässt sie fallen
  w.document.querySelector('.tabbar [data-view="heute"]').click();
  row(1).dispatchEvent(new w.KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
  assert.equal(st().dayPlan[2].meat, "pute"); assert.equal(st().dayPlan[1].portion > 1.1, true);
  fire(w, row(2).querySelector("[data-pick]"));
  fire(w, [...w.document.querySelectorAll("#picker-list [data-key]")].find(b => b.dataset.key !== "std:Hendl & Zucchini"));
  assert.equal(st().dayPlan[2].meat, undefined, "anderes Rezept: eigene Änderungen fallen weg");
});

test("Tagesplan-Plätze mit eigenen Änderungen überstehen Laden und Backup; kaputte Werte werden verworfen", () => {
  const w = boot({ settings: { view: "heute", weight: 8, ratio: 1.8, mahlzeiten: 3, kcal: 700, mctShare: 0 },
    dayPlan: [{ key: "std:Hendl & Zucchini", meat: "pute", portion: 1.2, water: 40 }, { key: "std:Ei & Spinat", portion: -3, water: "viel", meat: 7 }, { key: null, meat: "pute" }] });
  w.document.querySelector('.tabbar [data-view="rezepte"]').click(); // speichert
  const dp = JSON.parse(w.localStorage.getItem("ketoplaner.v5")).dayPlan;
  // Frühere Wassermenge (ml je Portion) wird beim Start in ml je kcal umgerechnet: gleiche Menge, wächst künftig mit
  assert.deepEqual(Object.keys(dp[0]).sort(), ["key", "meat", "portion", "waterK"]);
  assert.deepEqual([dp[0].key, dp[0].meat, dp[0].portion], ["std:Hendl & Zucchini", "pute", 1.2]);
  assert.ok(Math.abs(dp[0].waterK * (700 / 3) * 1.2 - 40) < 0.5, "40 ml bei 280 kcal: " + dp[0].waterK);
  assert.deepEqual(dp[1], { key: "std:Ei & Spinat" }, "ungültige Werte fallen weg");
  assert.deepEqual(dp[2], { key: null }, "leerer Platz ohne Änderungen");
  w.document.querySelector('.tabbar [data-view="heute"]').click();
  assert.match(w.document.querySelector('#heute-content .zp-row.slot[data-open="0"] .zp-name').textContent, /· mit Pute · eigene Menge/);
});

test("Leere Vorschlagsfelder: Vorschlag grau als Platzhalter, nichts Neues gespeichert (MCT-Öl vom Etikett, Verdunstung)", () => {
  const w = boot({ settings: { weight: 8, view: "vorgaben" } });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings;
  // MCT-Öl vom Etikett steht jetzt unter Lebensmittel und Rezepte
  assert.ok(w.document.querySelector('[data-vgpage="lebensmittel"] #mct-oil-card #set-mct-fett'));
  assert.equal($(w, "set-mct-fett").value, ""); assert.equal($(w, "set-mct-fett").placeholder, "100");
  assert.equal($(w, "set-mct-kcal").value, ""); assert.equal($(w, "set-mct-kcal").placeholder, "830");
  const mk = $(w, "set-mct-kcal"); mk.value = "800"; fire(w, mk, "input"); assert.equal(st().mctKcal100, 800);
  const vd = $(w, "set-verdunstung");
  assert.equal(vd.value, ""); assert.equal(vd.placeholder, "150");
  vd.value = "0"; fire(w, vd, "input"); assert.equal(st().dampfVerdunstung, 0, "0 ist ein eigener Wert");
  assert.match($(w, "vgs-kueche").textContent, /Verdunstung 0 ml/);
  vd.value = ""; fire(w, vd, "input"); assert.equal(st().dampfVerdunstung, "");
  assert.match($(w, "vgs-kueche").textContent, /Verdunstung 150 ml/, "leer = Standard 150 ml");
});

test("PALETTE (Druck, PDF, Browserleiste) und die Farbvariablen in styles.css sind gleich – hell und dunkel", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "styles.css"), "utf8");
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "05-palette.js"), "utf8");
  const obj = (name) => new Function("return " + src.match(new RegExp("const " + name + " = (\\{[\\s\\S]*?\\});"))[1])();
  const cssName = (k) => "--" + k.replace(/([a-z])([A-Z])/g, "$1-$2").replace(/([a-z])(\d)/g, "$1-$2").toLowerCase(); // redBg → --red-bg, paper2 → --paper-2
  const vars = (block) => { const o = {}; for (const m of block.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})/g)) o[m[1]] = m[2].toLowerCase(); return o; };
  const light = vars(css.match(/:root \{[\s\S]*?\n\}/g).find(b => /--paper:/.test(b)));
  const dark = vars(css.match(/:root\[data-theme="dark"\] \{[\s\S]*?\n\}/)[0]);
  for (const [name, v] of [["PALETTE", light], ["PALETTE_DARK", dark]]) {
    const p = obj(name);
    assert.ok(Object.keys(p).length >= 11, name + " vollständig");
    for (const k of Object.keys(p)) assert.equal(p[k].toLowerCase(), v[cssName(k)], name + "." + k + " ≙ " + cssName(k));
  }
  // in src/ keine Hex-Farben außerhalb der Palette
  for (const f of fs.readdirSync(path.join(__dirname, "..", "src")).filter(f => f.endsWith(".js") && f !== "05-palette.js")) {
    const t = fs.readFileSync(path.join(__dirname, "..", "src", f), "utf8");
    assert.ok(!/#[0-9a-fA-F]{6}\b/.test(t), "Hex-Farbe in src/" + f);
  }
});

test("Eigene Wassermenge je Rezept: als Verhältnis gemerkt (wächst mit den Kalorien), alte ml-Werte werden umgerechnet", () => {
  const w = boot({ settings: { mctShare: 0, mahlzeiten: 5, kcal: 640, weight: 8 }, water: { "fam:Hendl & Karotte": 80 } });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  assert.deepEqual(st().water, {}, "alte ml-Werte umgerechnet");
  assert.ok(Math.abs(st().waterK["fam:Hendl & Karotte"] * 128 - 80) < 2, "ml je kcal: " + JSON.stringify(st().waterK));
  let c = openRecipe(w, "Hendl & Karotte");
  assert.ok(Math.abs(kitchenRows(c)["Wasser"] - 400) <= 5, "weiterhin ca. 80 ml je Portion: " + kitchenRows(c)["Wasser"]);
  fire(w, $(w, "detail-close"));
  c = openRecipe(w, "Hendl & Brokkoli");
  const win = [...c.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row")].find(r => /Wasser/.test(r.textContent)).querySelector("input");
  win.value = "70"; fire(w, win, "change");
  c = $(w, "detail-content");
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .ing-list").textContent, /eigener Wert/);
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .ratio-line").textContent, /Wasser 70 ml\) – bei mehr Kalorien wächst alles im gleichen Verhältnis$/);
  assert.match(c.querySelector(".pane[data-pane=mahlzeit] .fluid-line").textContent, /eigene Wassermenge, der Rest der Tagesmenge kommt als Wassergaben/);
  fire(w, $(w, "detail-close"));
  // Kalorien steigern: das eigene Wasser wächst mit (+25 %)
  const s2 = st(); s2.settings.kcal = 800;
  const w2 = boot(s2);
  const c2 = openRecipe(w2, "Hendl & Brokkoli");
  const w70 = [...c2.querySelectorAll(".pane[data-pane=mahlzeit] .ing-row")].find(r => /Wasser/.test(r.textContent)).querySelector("input").value;
  assert.ok(Math.abs(numDe(w70) - 87.5) <= 1, "70 ml × 1,25: " + w70);
});

test("Wachstum: Messung eintragen, WHO-Perzentile (Mädchen/Buben), Gewicht geht in die Verordnung, Bearbeiten, Löschen mit Rückgängig", async () => {
  const w = boot({ settings: { view: "vorgaben", weight: 8, bdBirth: "2024-01-01", bdSex: "w", mctShare: 0 } });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  fire(w, w.document.querySelector('[data-vg="wachstum"]'));
  assert.equal($(w, "wachstum-card").hidden, false);
  assert.equal($(w, "vgs-wachstum").textContent, "noch keine Messungen");
  assert.ok($(w, "gr-form").hidden, "Formular erst nach „+ Messung“");
  assert.ok($(w, "gr-chart").querySelector("svg.gc"), "WHO-Kurven auch ohne Messungen");
  assert.equal($(w, "gr-chart").querySelectorAll(".gc-p").length, 7, "Perzentilen 1, 3, 15, 50, 85, 97, 99");
  // Neue Messung am Geburtstag mit dem WHO-Median → Perzentile 50
  fire(w, $(w, "gr-add")); assert.ok(!$(w, "gr-form").hidden);
  $(w, "gr-date").value = "2024-01-01"; $(w, "gr-w").value = "3,2322"; $(w, "gr-h").value = "49,1477";
  fire(w, $(w, "gr-save"));
  assert.ok($(w, "gr-form").hidden);
  assert.equal(st().growth.length, 1); assert.equal(st().growth[0].w, 3.2322);
  assert.match($(w, "gr-facts").textContent, /^Zuletzt3,23 kg1\.1\.2024 · 0 TagePerzentile50WHO Mädchen · z 0,0$/);
  assert.equal(st().settings.weight, 3.2322, "zuletzt gemessenes Gewicht gilt in der Verordnung");
  assert.match($(w, "vo-view").textContent, /Körpergewichtzuletzt gewogen 1\.1\.2024 · Wachstum ›3,2 kg/);
  assert.match($(w, "toast").textContent, /Messung gespeichert/);
  // Länge: dieselbe Messung, Reiter „Länge“
  fire(w, w.document.querySelector('#gr-kind [data-gk="h"]'));
  assert.match($(w, "gr-facts").textContent, /49,1 cm.*Perzentile50/);
  // Buben haben andere Kurven: 49,1477 cm ist für einen Buben unter dem Median
  const sx = $(w, "gr-sex"); sx.value = "m"; fire(w, sx, "change");
  assert.equal(st().settings.bdSex, "m");
  assert.match($(w, "gr-facts").textContent, /WHO Buben · z -0,4/);
  sx.value = "w"; fire(w, sx, "change");
  // Spätere Messung: Liste neueste zuerst, Zusammenfassung in der Liste der Vorgaben
  fire(w, w.document.querySelector('#gr-kind [data-gk="w"]'));
  fire(w, $(w, "gr-add")); $(w, "gr-date").value = "2024-07-01"; $(w, "gr-w").value = "7,3"; $(w, "gr-hc").value = "42";
  fire(w, $(w, "gr-save"));
  assert.equal(st().settings.weight, 7.3);
  assert.match($(w, "gr-list").querySelector(".ms-row").textContent, /^1\.7\.20246 M7,30 kgPerzentile \d+$/);
  assert.equal($(w, "vgs-wachstum").textContent, "7,30 kg · 49,1 cm · 42,0 cm · 1.7.2024");
  // Prüfungen im Formular
  fire(w, $(w, "gr-add")); $(w, "gr-date").value = "2999-01-01"; $(w, "gr-w").value = "8";
  fire(w, $(w, "gr-save")); assert.match($(w, "gr-msg").textContent, /Zukunft/);
  $(w, "gr-date").value = "2024-08-01"; $(w, "gr-w").value = "800";
  fire(w, $(w, "gr-save")); assert.match($(w, "gr-msg").textContent, /Gewicht: bitte einen Wert zwischen 0,5 und 80 kg/);
  $(w, "gr-w").value = ""; fire(w, $(w, "gr-save")); assert.match($(w, "gr-msg").textContent, /mindestens einen Wert/);
  fire(w, $(w, "gr-cancel")); assert.equal(st().growth.length, 2);
  // Antippen einer Zeile markiert die Messung im Graphen (kein Formular, keine Knöpfe); noch einmal hebt die Auswahl auf
  fire(w, $(w, "gr-list").querySelector(".ms-row"));
  assert.ok($(w, "gr-form").hidden, "Antippen öffnet nicht das Formular");
  assert.ok($(w, "gr-list").querySelector(".ms-wrap").classList.contains("sel"));
  assert.match($(w, "gr-chart").querySelector(".gc-tip").textContent, /^1\.7\.2024 · 7,30 kg · P \d+$/);
  assert.ok($(w, "gr-chart").querySelector(".gc-sel") && $(w, "gr-chart").querySelector(".gc-ring"));
  fire(w, w.document.querySelector('#gr-kind [data-gk="hc"]')); // Auswahl bleibt beim Wechsel, wenn an dem Tag gemessen
  assert.match($(w, "gr-chart").querySelector(".gc-tip").textContent, /^1\.7\.2024 · 42,0 cm/);
  fire(w, w.document.querySelector('#gr-kind [data-gk="w"]'));
  fire(w, $(w, "gr-list").querySelector(".ms-row"));
  assert.equal($(w, "gr-chart").querySelector(".gc-tip"), null); assert.ok(!$(w, "gr-list").querySelector(".ms-wrap.sel"));
  // Bearbeiten (liegt hinter der Zeile: Wischen bzw. Darüberfahren) füllt das Formular; Gewicht ändern
  fire(w, $(w, "gr-list").querySelector("[data-ged]"));
  assert.equal($(w, "gr-form-title").textContent, "Messung vom 1.7.2024"); assert.equal($(w, "gr-w").value, "7,3"); assert.ok(!$(w, "gr-del").hidden);
  const box = $(w, "gr-list").querySelector(".ms-edit");
  assert.ok(box && box.contains($(w, "gr-form")), "Formular klappt in der Zeile auf"); assert.ok($(w, "gr-form-title").hidden);
  assert.match(box.querySelector(".ms-row").textContent, /^1\.7\.2024/); assert.ok($(w, "gr-chart").querySelector(".gc-tip"), "im Graphen markiert");
  fire(w, $(w, "gr-cancel")); assert.ok(!$(w, "gr-list").querySelector(".ms-edit")); assert.ok($(w, "gr-form").hidden);
  assert.ok(!$(w, "gr-list").contains($(w, "gr-form")), "Formular wieder oben");
  // Lange drücken (0,5 s) öffnet ebenfalls das Bearbeiten
  const touch = (type, el) => { const ev = new w.Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : [{ clientX: 50, clientY: 20 }] }); el.dispatchEvent(ev); };
  touch("touchstart", $(w, "gr-list").querySelector(".ms-row"));
  await new Promise(r => setTimeout(r, 560)); touch("touchend", $(w, "gr-list"));
  assert.ok($(w, "gr-list").querySelector(".ms-edit"), "langes Drücken → Bearbeiten");
  $(w, "gr-w").value = "7,4"; fire(w, $(w, "gr-save"));
  assert.equal(st().growth[1].w, 7.4); assert.equal(st().growth[1].hc, 42); assert.equal(st().settings.weight, 7.4);
  // Löschen direkt an der Zeile: das Gewicht davor gilt wieder; Rückgängig stellt beides her
  fire(w, $(w, "gr-list").querySelector("[data-gdel]"));
  assert.match($(w, "toast").textContent, /Messung vom 1\.7\.2024 gelöscht/);
  assert.equal(st().growth.length, 1); assert.equal(st().settings.weight, 3.2322);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.equal(st().growth.length, 2); assert.equal(st().settings.weight, 7.4);
  // … oder im Formular
  fire(w, $(w, "gr-list").querySelector("[data-ged]")); fire(w, $(w, "gr-del"));
  assert.equal(st().growth.length, 1); assert.match($(w, "toast").textContent, /Messung gelöscht/);
});

test("Wachstum: Messungen als Tabelle (CSV) – Strichpunkt, Dezimalkomma, Perzentilen, neueste zuerst", async () => {
  const w = boot({ settings: { view: "vorgaben", bdBirth: "2024-01-01", bdSex: "w" }, growth: [
    { id: "a", d: "2024-01-01", w: 3.2322, h: 49.1477 }, { id: "b", d: "2024-07-15", w: 7.3, hc: 42 }] });
  let blob = null; w.URL.createObjectURL = (b) => { blob = b; return "blob:x"; }; w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () {}; // kein Seitenwechsel in jsdom
  fire(w, w.document.querySelector('[data-vg="wachstum"]'));
  fire(w, $(w, "gr-csv"));
  for (let i = 0; i < 20 && !blob; i++) await new Promise(r => setTimeout(r, 5));
  const text = await new Promise(res => { const rd = new w.FileReader(); rd.onload = () => res(rd.result); rd.readAsText(blob); });
  const lines = text.replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(lines[0], "Datum;Alter;Gewicht (kg);Perzentile;Länge (cm);Perzentile;Kopfumfang (cm);Perzentile");
  assert.match(lines[1], /^15\.7\.2024;6 M;7,30;\d+;;;42,0;\d+$/);
  assert.equal(lines[2], "1.1.2024;0 Tage;3,232;50;49,148;50;;", "feinere Werte ohne Verlust (bis 3 Stellen)");
  assert.match($(w, "toast").textContent, /Tabelle gespeichert: wachstum-\d{4}-\d\d-\d\d\.csv/);
  // Rundreise: dieselbe Tabelle in ein leeres Gerät importieren → dieselben Messungen
  const w2 = boot({ settings: { view: "vorgaben", bdBirth: "2024-01-01" } });
  w2.TextDecoder = TextDecoder;
  let asked = ""; w2.confirm = (t) => { asked = t; return true; };
  fire(w2, w2.document.querySelector('[data-vg="wachstum"]'));
  const fi = $(w2, "gr-file");
  Object.defineProperty(fi, "files", { configurable: true, value: [new w2.File([text], "wachstum.csv")] });
  fire(w2, fi, "change");
  const st2 = () => JSON.parse(w2.localStorage.getItem("ketoplaner.v5"));
  for (let i = 0; i < 50 && !st2().growth.length; i++) await new Promise(r => setTimeout(r, 10));
  assert.match(asked, /^2 Gewichte, 1 Längen, 1 Kopfumfänge \(1\.1\.2024 – 15\.7\.2024\)\./);
  assert.deepEqual(st2().growth.map(e => [e.d, e.w, e.h, e.hc]), [["2024-01-01", 3.232, 49.148, undefined], ["2024-07-15", 7.3, undefined, 42]]);
});

test("Wachstum: CSV aus Excel importieren – Trenner, Datumsformate, Dezimalpunkt, Unplausibles, Zusammenführen; .xlsx wird erkannt", async () => {
  const w = boot({ settings: { view: "vorgaben", weight: 8 }, growth: [{ id: "x", d: "2025-03-01", w: 9, h: 75 }] });
  w.TextDecoder = TextDecoder;
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  let asked = "", warned = ""; w.confirm = (t) => { asked = t; return true; }; w.alert = (t) => { warned = t; };
  fire(w, w.document.querySelector('[data-vg="wachstum"]'));
  const fi = $(w, "gr-file");
  const load = async (parts, name) => {
    Object.defineProperty(fi, "files", { configurable: true, value: [new w.File(parts, name)] });
    asked = ""; warned = ""; fire(w, fi, "change");
    for (let i = 0; i < 50 && !asked && !warned; i++) await new Promise(r => setTimeout(r, 10));
  };
  // Excel (Windows): Tabulator, Windows-1252 (ä = 0xE4), Spalten in anderer Reihenfolge, Datum mit führender Null bzw. ISO
  const rows = "Kopfumfang (cm)\tDatum\tL\xe4nge (cm)\tGewicht (kg)\tAlter\r\n" +
    "44,5\t01.03.2025\t\t9,1\t1 J\r\n" +      // gleicher Tag wie vorhanden: Gewicht neu, Länge bleibt
    "\t2025-04-02\t76.5\t9.25\t\r\n" +         // Dezimalpunkt, ISO-Datum
    "\t5.5.25\t\t850\t\r\n" +                 // 850 kg: unplausibel
    "\t1.1.2999\t\t9\t\r\n" +                 // Zukunft
    "\tkein Datum\t\t9\t\r\n";
  await load([Uint8Array.from([...rows].map(c => c.charCodeAt(0)))], "Wachstum.csv");
  assert.equal(warned, "");
  assert.match(asked, /^2 Gewichte, 1 Längen, 1 Kopfumfänge \(1\.3\.2025 – 2\.4\.2025\)\.\nNicht übernommen: 3 Einträge/);
  assert.deepEqual(st().growth.map(e => [e.d, e.w, e.h, e.hc]), [["2025-03-01", 9.1, 75, 44.5], ["2025-04-02", 9.25, 76.5, undefined]]);
  assert.equal(st().settings.weight, 9.25, "letztes Gewicht in die Verordnung");
  assert.match($(w, "toast").textContent, /4 Werte übernommen/);
  // Felder in Anführungszeichen mit Komma als Trenner
  await load(['Datum,Gewicht\r\n"10.04.2025","9,4"\r\n'], "export.csv");
  assert.match(asked, /^1 Gewichte/); assert.equal(st().growth.find(e => e.d === "2025-04-10").w, 9.4);
  // Excel-Arbeitsmappe statt CSV → Hinweis, wie man richtig speichert
  await load([Uint8Array.from([0x50, 0x4B, 3, 4, 0, 0])], "Wachstum.xlsx");
  assert.match(warned, /Excel-Datei \(\.xlsx\).*CSV UTF-8/);
  // Tabelle ohne Datum-Spalte → nicht lesbar
  await load(["Gewicht;Länge\r\n9;80\r\n"], "x.csv");
  assert.match(warned, /lässt sich nicht lesen/);
});

test("Backup: sichern merkt sich den Zeitpunkt; gelbe Erinnerung nach der eingestellten Zeit (nur mit eigenen Daten)", async () => {
  const day = 864e5;
  // Ohne eigene Daten und ohne Backup: keine Erinnerung
  let w = boot({ settings: { view: "vorgaben" } });
  assert.ok($(w, "vg-backup").hidden); assert.match($(w, "vgs-app").textContent, /noch kein Backup/);
  // Mit Messungen, noch nie gesichert → Erinnerung mit Weg zur Seite
  w = boot({ settings: { view: "vorgaben" }, growth: [{ id: "a", d: "2025-05-01", w: 9 }] });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  assert.ok(!$(w, "vg-backup").hidden); assert.match($(w, "vg-backup").textContent, /Noch kein Backup gesichert\. Jetzt sichern ›/);
  fire(w, $(w, "vg-backup").querySelector("[data-vg-go]"));
  assert.equal(w.document.querySelector('[data-vgpage="app"]').hidden, false);
  assert.ok($(w, "backup-status").classList.contains("attn"));
  let blob = null; w.URL.createObjectURL = (b) => { blob = b; return "blob:x"; }; w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () {};
  fire(w, $(w, "export-btn"));
  for (let i = 0; i < 20 && !st().settings.backupAt; i++) await new Promise(r => setTimeout(r, 5));
  assert.ok(Math.abs(st().settings.backupAt - Date.now()) < 5000);
  assert.ok(blob && /application\/json/.test(blob.type));
  assert.match($(w, "toast").textContent, /Backup gespeichert: hamham-keto-backup-\d{4}-\d\d-\d\d\.json/);
  assert.ok($(w, "vg-backup").hidden); assert.match($(w, "vgs-app").textContent, /Backup heute/);
  assert.match($(w, "backup-status").textContent, /^Letztes Backup heute/); assert.ok(!$(w, "backup-status").classList.contains("attn"));
  // Vor 30 Tagen gesichert: Standard „nach 4 Wochen“ → Erinnerung; „nie“ → keine; „nach 2 Wochen“ bei 20 Tagen → wieder
  w = boot({ settings: { view: "vorgaben", backupAt: Date.now() - 30 * day }, growth: [{ id: "a", d: "2025-05-01", w: 9 }] });
  assert.match($(w, "vg-backup").textContent, /Letztes Backup vor 30 Tagen\./);
  assert.match($(w, "vgs-app").textContent, /Backup vor 30 Tagen/);
  const sel = $(w, "backup-remind"); assert.equal(sel.value, "28");
  sel.value = "0"; fire(w, sel, "change"); assert.ok($(w, "vg-backup").hidden);
  w = boot({ settings: { view: "vorgaben", backupAt: Date.now() - 20 * day, backupRemind: 14 } });
  assert.ok(!$(w, "vg-backup").hidden, "auch ohne Messungen, wenn schon einmal gesichert");
});

test("Wachstum: Zeitraum 6 Monate / 1 Jahr / Alles – Ausschnitt mit enger Werteachse, Wahl wird gemerkt", () => {
  // erfundene Messungen: monatlich ab Geburt bis heute (20 Monate)
  const iso = (t) => new Date(t).toISOString().slice(0, 10), now = Date.now(), M = 30.4375 * 864e5;
  const birth = iso(now - 20 * M), growth = [];
  for (let m = 0; m <= 20; m++) growth.push({ id: "m" + m, d: iso(now - (20 - m) * M), w: 3.3 + 0.38 * m });
  const w = boot({ settings: { view: "vorgaben", bdBirth: birth, bdSex: "w" }, growth });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  fire(w, w.document.querySelector('[data-vg="wachstum"]'));
  const pressed = () => [...w.document.querySelectorAll("#gr-range button")].filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.textContent);
  const xs = () => [...$(w, "gr-chart").querySelectorAll(".gc-tx")].map(t => +t.textContent);
  const ys = () => [...$(w, "gr-chart").querySelectorAll(".gc-ty")].map(t => parseFloat(t.textContent.replace(",", ".")));
  assert.deepEqual(pressed(), ["Alles"], "Standard: alles");
  assert.equal(Math.min(...xs()), 0); assert.equal(Math.min(...ys()), 2);
  assert.equal($(w, "gr-chart").querySelectorAll(".gc-dot").length, 21);
  fire(w, w.document.querySelector('#gr-range [data-gr="6"]'));
  assert.deepEqual(pressed(), ["6 Monate"]); assert.equal(st().settings.grRange, 6);
  assert.ok(Math.min(...xs()) >= 14 && Math.max(...xs()) <= 21, "nur die letzten Monate: " + xs());
  assert.ok(Math.min(...ys()) > 6 && Math.max(...ys()) < 14, "enge Werteachse: " + ys());
  assert.equal($(w, "gr-chart").querySelectorAll(".gc-dot").length, 6, "nur Messungen im Ausschnitt (antippbar)");
  fire(w, w.document.querySelector('#gr-kind [data-gk="h"]')); assert.deepEqual(pressed(), ["6 Monate"], "gilt für alle Reiter");
  fire(w, w.document.querySelector('#gr-range [data-gr="12"]'));
  assert.ok(Math.min(...xs()) >= 8, "1 Jahr: " + xs());
  // Wahl bleibt beim nächsten Öffnen
  const w2 = boot(st()); fire(w2, w2.document.querySelector('[data-vg="wachstum"]'));
  assert.equal(w2.document.querySelector('#gr-range [data-gr="12"]').getAttribute("aria-pressed"), "true");
});

test("Wasserkocher: Kurzanleitung unter „Kochen“ (Feinwaage, Stufe, Mengen) – kaltes Wasser nur wenn nötig, nach dem heißen", () => {
  const plan = [{ key: "std:Compleat & KetoCal" }, { key: "std:KetoCal & Pre Apta" }, { key: "std:HiPP Hühnchen & Öl" }, { key: null }, { key: null }];
  const w = boot({ settings: { kcal: 680, ratio: 1.8, mahlzeiten: 5, weight: 8.5, mctShare: 0 }, dayPlan: plan });
  const steps = (name) => { const c = openRecipe(w, name), ol = c.querySelector('.pane[data-pane="zubereitung"] ol.steps'); const t = ol ? [...ol.children].map(li => li.textContent.replace(/\u00a0/g, " ")) : []; fire(w, $(w, "detail-close")); return t; };
  // Compleat & KetoCal bei 1,8:1 (Spanne 30–38 °C): nie 45 °C (Pulver verklumpt) – 65 °C ohne kaltes Wasser passt
  let t = steps("Compleat & KetoCal");
  assert.equal(t[0], "Messglas auf die Feinwaage, Tara");
  // Reihenfolge: Pulver, heißes Wasser darauf, gleich verschließen und schütteln (löst am besten), dann Compleat, nochmal schütteln
  assert.match(t[1], /^Ketocal 3:1 \d+(,\d)? g einwiegen$/, "gleich nach dem Tara: ohne „Tara,“");
  assert.match(t[2], /^Wasserkocher 65 °C: 56 ml mit der Spritze abnehmen, ins Messglas$/);
  assert.equal(t[3], "Gleich verschließen und schütteln, bis sich das Pulver aufgelöst hat");
  assert.match(t[4], /^Tara, Compleat \d+(,\d)? g kalt dazu einwiegen$/);
  assert.equal(t[5], "Verschließen, nochmal schütteln");
  assert.match(t[6], /^Aufziehen, verabreichen – ca\. (3[0-8]) °C$/, "in der Spanne");
  assert.equal(t.length, 7, "kein kaltes Wasser, kein Hinweis zur Packung, keine Erklärsätze");
  // KetoCal & Pre Apta: kaltes Wasser nach dem heißen, erst ab 20 ml (nie 10 ml)
  t = steps("KetoCal & Pre Apta");
  assert.match(t[1], /^Ketocal 3:1 \d+(,\d)? g einwiegen$/); assert.match(t[2], /^Tara, Aptamil Pre \d+(,\d)? g einwiegen$/);
  assert.match(t[3], /^Wasserkocher 65 °C: \d+ ml mit der Spritze abnehmen, ins Messglas$/);
  assert.equal(t[4], "Gleich verschließen und schütteln, bis sich das Pulver aufgelöst hat");
  assert.match(t[5], /^Tara, [2-7][05] ml kaltes Wasser dazu einwiegen$/, "kaltes Wasser erst ab 20 ml, in 5-ml-Schritten");
  assert.equal(t[6], "Verschließen, nochmal schütteln");
  const ml = (x) => +(/(\d+) ml/.exec(x) || [])[1];
  assert.equal(ml(t[3]) + ml(t[5]), 69, "heiß + kalt = Wasser der Mahlzeit");
  assert.match(t[t.length - 1], /^Aufziehen, verabreichen – ca\. (3[0-8]) °C$/, "65 vor 85 °C, in der Spanne");
  fire(w, w.document.querySelector('[data-view="vorgaben"]')); fire(w, w.document.querySelector('[data-vg="kueche"]'));
  assert.ok($(w, "kitchen-reset").hidden, "ohne eigene Werte kein Zurücksetzen");
  assert.equal($(w, "set-kettle-min").placeholder, "60");
  assert.match($(w, "vgs-kueche").textContent, /Wasserkocher 65\/85\/100 °C/, "45 °C wird nie verwendet");
  // Wer 45 °C ausdrücklich zulässt (heiß mindestens 40 °C), bekommt die Stufe wieder angeboten
  const mn = $(w, "set-kettle-min"); mn.value = "40"; fire(w, mn, "input");
  assert.match($(w, "vgs-kueche").textContent, /Wasserkocher 45\/65\/85\/100 °C/);
  assert.match($(w, "kitchen-own").textContent, /heiß mindestens 40 °C/);
  mn.value = ""; fire(w, mn, "input"); assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.kettleMin, undefined);
  // Obergrenze anheben: 65 °C ganz ohne kaltes Wasser passt dann
  assert.ok(steps("KetoCal & Pre Apta").some(x => /kaltes Wasser/.test(x)));
  const hi = $(w, "set-kettle-hi"); hi.value = "41"; fire(w, hi, "input");
  assert.ok(!steps("KetoCal & Pre Apta").some(x => /kaltes Wasser/.test(x)), "bis 41 °C ohne kaltes Wasser");
  // Eigene Stufen
  const stp = $(w, "set-kettle-steps"); stp.value = "50 / 70 / 90"; fire(w, stp, "change");
  assert.equal(stp.value, "50, 70, 90"); assert.deepEqual(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.kettleSteps, [50, 70, 90]);
  assert.ok(steps("Compleat & KetoCal").some(x => /^Wasserkocher (70|90) °C/.test(x)), "50 °C liegt unter dem Mindestwert");
  assert.match($(w, "vgs-kueche").textContent, /Wasserkocher 70\/90 °C/);
  // Küche auf Standard zurücksetzen (mit Rückgängig)
  assert.ok(!$(w, "kitchen-reset").hidden); assert.match($(w, "kitchen-own").textContent, /^Eigene Werte: Stufen 50\/70\/90 °C, körperwarm 30–41 °C\.$/);
  fire(w, $(w, "kitchen-reset-btn"));
  let st = JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings;
  assert.equal(st.kettleSteps, undefined); assert.equal(st.kettleHi, undefined); assert.ok($(w, "kitchen-reset").hidden); assert.equal($(w, "set-kettle-hi").value, "");
  assert.match($(w, "toast").textContent, /Küche auf Standard zurückgesetzt/);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  st = JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings; assert.deepEqual(st.kettleSteps, [50, 70, 90]); assert.equal(st.kettleHi, 41);
  // HiPP-Gläschen: kein Wasserkocher, Rezepttext wie bisher
  assert.ok(!steps("HiPP Hühnchen & Öl").some(x => /Wasserkocher|Feinwaage/.test(x)));
  // Tagesplan in der App: Wasserkocher-Zeile unter den Zutaten angerührter Mahlzeiten (nicht bei HiPP)
  fire(w, $(w, "tab-heute"));
  const slots = [...$(w, "heute-content").querySelectorAll(".zp-row.slot")];
  assert.match(slots[0].querySelector(".zp-wk").textContent, /^Wasserkocher (70|90) °C/);
  assert.equal(slots[2].querySelector(".zp-wk"), null);
  // Gedruckter Tagesplan: vorne die Wasserkocher-Zeile, Rückseite „Zubereitung“ mit den Schritten
  fire(w, $(w, "print-day"));
  let root = $(w, "print-sheet").shadowRoot;
  const front = root.querySelector(".kz:not(.kz-how)"), back = root.querySelector(".kz.kz-how.kz2");
  assert.ok(front && back, "Vorder- und Rückseite");
  const blocks = [...front.querySelectorAll(".rb")], wk = (n) => { const b = blocks.find(x => x.querySelector(".rn b").textContent === n); return b && b.querySelector(".wk") ? b.querySelector(".wk").textContent : ""; };
  assert.match(wk("Compleat & KetoCal"), /^Wasserkocher (70|90) °C(: \d+ ml heiß \+ \d+ ml kalt)? → ca\. \d+ °C/);
  assert.equal(wk("HiPP Hühnchen & Öl"), "");
  const how = [...back.querySelectorAll(".st")].map(b => [b.querySelector(".rn b").textContent, [...b.querySelectorAll("li")].map(li => li.textContent)]);
  assert.deepEqual(how.map(h => h[0]), ["Compleat & KetoCal", "KetoCal & Pre Apta", "HiPP Hühnchen & Öl"]);
  assert.equal(how[0][1][0], "Messglas auf die Feinwaage, Tara"); assert.match(how[2][1][0], /^HiPP-Glas öffnen/);
  // Seiten anhaken: ohne Zubereitung nur der Tagesplan; nichts abhaken geht nicht; nur Zubereitung → links allein
  const opts = () => [...$(w, "print-overlay").querySelectorAll(".print-opts input[data-pi]")];
  assert.deepEqual(opts().map(x => x.checked), [true, true]);
  opts()[1].checked = false; fire(w, opts()[1], "change");
  root = $(w, "print-sheet").shadowRoot; assert.ok(root.querySelector(".kz.kz-how.off") && !root.querySelector(".kz:not(.kz-how).off")); assert.equal(JSON.parse(w.localStorage.getItem("ketoplaner.v5")).settings.printHow, false);
  opts()[0].checked = false; fire(w, opts()[0], "change"); assert.equal(opts()[0].checked, true, "mindestens eine Seite");
  opts()[1].checked = true; fire(w, opts()[1], "change"); opts()[0].checked = false; fire(w, opts()[0], "change");
  root = $(w, "print-sheet").shadowRoot; assert.ok(root.querySelector(".kz.kz-how.solo:not(.off)") && root.querySelector(".kz:not(.kz-how).off"), "nur Zubereitung");
  // die abgewählte Karte bleibt unsichtbar im Blatt, damit die Schrift gleich groß ist wie mit beiden Seiten
  assert.match(root.querySelector("style").textContent, /\.kz\.off\{visibility:hidden\}/);
});

test("Wachstum: ohne Geburtsdatum Hinweis statt Kurve; kaputte Messungen werden beim Laden verworfen", () => {
  const w = boot({ settings: { view: "vorgaben" }, growth: [{ id: "a", d: "2025-05-01", w: 9 }, { id: "b", d: "kein Datum", w: 9 }, { id: "c", d: "2025-06-01", w: 900 }, "x", { id: "d", d: "2025-07-01", h: 80, hc: "viel" }] });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  fire(w, w.document.querySelector('[data-vg="wachstum"]'));
  assert.match($(w, "gr-chart").textContent, /Geburtsdatum unten eintragen/);
  assert.match($(w, "gr-facts").textContent, /Perzentile–Geburtsdatum fehlt/);
  fire(w, w.document.querySelector('[data-vg="verordnung"]')); // speichert
  assert.deepEqual(st().growth, [{ id: "a", d: "2025-05-01", w: 9 }, { id: "d", d: "2025-07-01", h: 80 }]);
  // Geburtsdatum auf der Seite Wachstum = dasselbe wie unter „Bedarf schätzen“
  fire(w, w.document.querySelector('[data-vg="wachstum"]'));
  const b = $(w, "gr-birth"); b.value = "2024-01-15"; fire(w, b, "change");
  assert.equal(st().settings.bdBirth, "2024-01-15"); assert.equal($(w, "bd-birth").value, "2024-01-15");
  assert.ok($(w, "gr-chart").querySelector("svg.gc .gc-dot.last"));
});

test("Wachstum: Import einer *.growth-Datei (App „Growth“) – Kind, Geburtsdatum, Messreihen, Zusammenführen, Rückgängig", async () => {
  // Kleine Protobuf-Datei wie aus der App „Growth“ (erfundene Werte)
  const enc = []; // Hilfen zum Schreiben
  const varint = (n) => { const b = []; do { let c = n % 128; n = Math.floor(n / 128); if (n) c |= 128; b.push(c); } while (n); return b; };
  const key = (f, wt) => varint(f * 8 + wt);
  const dbl = (f, v) => { const a = new ArrayBuffer(8); new DataView(a).setFloat64(0, v, true); return key(f, 1).concat([...new Uint8Array(a)]); };
  const str = (f, s) => { const b = [...Buffer.from(s, "utf8")]; return key(f, 2).concat(varint(b.length), b); };
  const msg = (f, parts) => { const b = [].concat(...parts); return key(f, 2).concat(varint(b.length), b); };
  const day = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000;
  const entry = (iso, v) => msg(1, [str(1, "-id" + iso + v), dbl(2, 1.7e9), dbl(4, day(iso)), dbl(5, v)]);
  const series = (name, list) => msg(6, [str(1, name), msg(2, list.map(([d, v]) => entry(d, v)))]);
  const bytes = [].concat(
    msg(1, [key(1, 0), varint(2), key(2, 0), varint(1)]), str(2, "-root"),
    msg(3, [str(1, "-kid"), dbl(2, 1.7e9), str(4, "Testkind"), key(5, 0), varint(1), dbl(6, day("2024-03-10")), dbl(7, day("2024-03-12"))]),
    series("w-kg", [["2024-03-10", 3.1], ["2024-06-10", 6.05], ["2024-09-10", 7.62]]),
    series("h-cm", [["2024-03-10", 49], ["2024-09-10", 66.5]]),
    series("hc-cm", [["2024-09-10", 42.1]]),
    dbl(9, 1.78e9));
  const w = boot({ settings: { view: "vorgaben", weight: 8 }, growth: [{ id: "x", d: "2024-06-10", w: 6, hc: 40 }] });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  fire(w, w.document.querySelector('[data-vg="wachstum"]'));
  let asked = "";
  w.TextDecoder = TextDecoder; // jsdom hat keinen (alle Browser schon)
  w.confirm = (t) => { asked = t; return true; };
  const fi = $(w, "gr-file");
  Object.defineProperty(fi, "files", { configurable: true, value: [new w.File([new Uint8Array(bytes)], "Testkind.growth")] });
  fire(w, fi, "change");
  for (let i = 0; i < 50 && !st().growth.some(e => e.d === "2024-09-10"); i++) await new Promise(r => setTimeout(r, 10));
  assert.match(asked, /^Testkind: 3 Gewichte, 2 Längen, 1 Kopfumfänge \(10\.3\.2024 – 10\.9\.2024\), geboren 10\.3\.2024\./);
  assert.deepEqual(st().growth.map(e => [e.d, e.w, e.h, e.hc]), [
    ["2024-03-10", 3.1, 49, undefined], ["2024-06-10", 6.05, undefined, 40], ["2024-09-10", 7.62, 66.5, 42.1]], "gleicher Tag zusammengeführt, neuer Wert geht vor");
  assert.equal(st().settings.bdBirth, "2024-03-10"); assert.equal(st().settings.bdSex, "w");
  assert.equal(st().settings.weight, 7.62, "letztes Gewicht in die Verordnung");
  assert.match($(w, "toast").textContent, /6 Werte übernommen/);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.deepEqual(st().growth.map(e => e.d), ["2024-06-10"]); assert.equal(st().settings.weight, 8); assert.equal(st().settings.bdBirth, undefined);
  // Keine gültige Datei → Meldung, nichts geändert
  let warned = ""; w.alert = (t) => { warned = t; };
  Object.defineProperty(fi, "files", { configurable: true, value: [new w.File([new Uint8Array([1, 2, 3, 4, 5])], "x.growth")] });
  fire(w, fi, "change");
  for (let i = 0; i < 50 && !warned; i++) await new Promise(r => setTimeout(r, 10));
  assert.match(warned, /lässt sich nicht lesen/); assert.equal(st().growth.length, 1);
});

test("Wachstum: zweites Kind – nur Wachstum, eigene Messungen, Name, Umschalten, Entfernen mit Rückgängig, Abgleich und Backup", () => {
  // Erfundene Werte
  const w = boot({ settings: { view: "vorgaben", weight: 8, bdBirth: "2024-01-01", bdSex: "w", mctShare: 0 }, growth: [{ id: "a1", d: "2024-07-01", w: 7.3 }] });
  const st = () => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  fire(w, w.document.querySelector('[data-vg="wachstum"]'));
  assert.ok($(w, "gr-kidseg").hidden, "Umschalter erst ab dem zweiten Kind"); assert.ok($(w, "gr-kidnote").hidden); assert.ok($(w, "gr-kiddel-wrap").hidden);
  assert.equal($(w, "gr-name").placeholder, "Kind 1");
  // Zweites Kind anlegen: leere Seite, Hinweis, Name, Geburt, Geschlecht
  fire(w, $(w, "gr-kidadd"));
  assert.equal(st().kids.length, 1); assert.ok(st().settings.grKid);
  assert.ok(!$(w, "gr-kidseg").hidden); assert.ok(!$(w, "gr-kidnote").hidden); assert.ok(!$(w, "gr-kiddel-wrap").hidden);
  assert.deepEqual([...$(w, "gr-kidseg").querySelectorAll("button")].map(b => b.textContent), ["Kind 1", "Kind 2"]);
  assert.match($(w, "gr-list").textContent, /^Noch keine Gewichte/, "eigene, noch leere Messungen");
  const nm = $(w, "gr-name"); nm.value = "Zweites"; fire(w, nm, "input");
  const bi = $(w, "gr-birth"); bi.value = "2026-01-01"; fire(w, bi, "change");
  const sx = $(w, "gr-sex"); sx.value = "m"; fire(w, sx, "change");
  assert.deepEqual(st().kids.map(k => [k.name, k.birth, k.sex]), [["Zweites", "2026-01-01", "m"]]);
  assert.equal(st().settings.bdBirth, "2024-01-01", "erstes Kind unverändert"); assert.equal(st().settings.bdSex, "w");
  // Messung beim zweiten Kind: Perzentile nach Buben-Kurve, Gewicht geht NICHT in die Verordnung
  fire(w, $(w, "gr-add")); $(w, "gr-date").value = "2026-01-08"; $(w, "gr-w").value = "3,6"; fire(w, $(w, "gr-save"));
  assert.equal(st().kids[0].growth.length, 1); assert.equal(st().growth.length, 1);
  assert.equal(st().settings.weight, 7.3, "Verordnung rechnet weiter mit dem ersten Kind");
  assert.match($(w, "gr-facts").textContent, /^Zuletzt3,60 kg8\.1\.2026 · 7 TagePerzentile\d+WHO Buben/);
  assert.match($(w, "vgs-wachstum").textContent, /7,30 kg · 1\.7\.2024 · \+1 Kind$/);
  // Neugeborenes: „6 Monate“ und „1 Jahr“ zeigen die ersten 6 bzw. 12 Monate ab Geburt (vorher beide gleich)
  fire(w, w.document.querySelector('#gr-range [data-gr="6"]')); const x6 = $(w, "gr-chart").innerHTML;
  fire(w, w.document.querySelector('#gr-range [data-gr="12"]')); const x12 = $(w, "gr-chart").innerHTML;
  assert.notEqual(x6, x12, "1 Jahr zeigt mehr als 6 Monate");
  fire(w, w.document.querySelector('#gr-range [data-gr="0"]'));
  // Zurück zum ersten Kind
  fire(w, $(w, "gr-kidseg").querySelector('button[data-kid=""]'));
  assert.equal(st().settings.grKid, ""); assert.match($(w, "gr-facts").textContent, /^Zuletzt7,30 kg/); assert.equal($(w, "gr-birth").value, "2024-01-01");
  // Abgleich und Backup kennen die Kinder; kaputte Einträge werden beim Laden verworfen
  assert.match(CODE, /SYNC_PARTS = \[[^\]]*"kids"\]/, "Geräte-Abgleich gleicht die Kinder mit ab");
  const w2 = boot({ kids: [{ id: "kx1", name: "A", birth: "2026-01-01", sex: "m", growth: [{ d: "2026-01-08", w: 3.6 }, { d: "kaputt", w: 3 }] }, null, "x"] });
  assert.deepEqual(JSON.parse(w2.localStorage.getItem("ketoplaner.v5")).kids.length, 1);
  // Entfernen (mit Rückfrage bei Messungen) und Rückgängig
  fire(w, $(w, "gr-kidseg").querySelectorAll("button")[1]);
  fire(w, $(w, "gr-kiddel"));
  assert.equal(st().kids.length, 0); assert.ok($(w, "gr-kidseg").hidden);
  fire(w, $(w, "toast").querySelector(".toast-btn"));
  assert.equal(st().kids.length, 1); assert.equal(st().kids[0].growth.length, 1);
});

test("Geräte-Abgleich: kein Datenverlust zwischen App-Versionen – alte Version ohne „Kinder“, unbekannte Einheiten, automatische Sicherung", async () => {
  // Erfundene Werte
  const W = await import("data:text/javascript;base64," + Buffer.from(read("push-worker/worker.js")).toString("base64"));
  const kv = new Map(), env = { PUSH_KV: { get: async (k, t) => kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } } };
  const wc = require("crypto").webcrypto;
  const device = (stored, meta) => boot(stored, (w) => {
    Object.defineProperty(w, "crypto", { value: wc, configurable: true });
    w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
    w.fetch = (url, opts) => W.handle(new Request(url, opts), env);
    if (meta) w.localStorage.setItem("ketoplaner.sync", JSON.stringify(meta));
  });
  const settle = async (w, pred, what) => { for (let i = 0; i < 150; i++) { if (pred()) return; await new Promise(r => setTimeout(r, 20)); } assert.fail("Zeitüberschreitung: " + what + " · " + $(w, "sync-status").textContent); };
  const meta = (w) => JSON.parse(w.localStorage.getItem("ketoplaner.sync") || "null");
  const st = (w) => JSON.parse(w.localStorage.getItem("ketoplaner.v5"));
  // Stand beim Dienst lesen/schreiben wie ein Gerät (zum Nachstellen einer alten App-Version)
  const b64 = (u) => Buffer.from(u).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64 = (s) => new Uint8Array(Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64"));
  const entry = () => [...kv.entries()].find(([k]) => k.indexOf("st:") === 0);
  const aes = async (m) => wc.subtle.importKey("raw", unb64(m.key), "AES-GCM", false, ["encrypt", "decrypt"]);
  const serverRead = async (m) => { const e = JSON.parse(entry()[1]), [iv, ct] = e.data.split("."); return { rev: e.rev, s: JSON.parse(new TextDecoder().decode(await wc.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aes(m), unb64(ct)))) }; };
  const serverWrite = async (m, s) => {
    const [k, raw] = entry(), e = JSON.parse(raw), iv = wc.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await wc.subtle.encrypt({ name: "AES-GCM", iv }, await aes(m), new TextEncoder().encode(JSON.stringify(s))));
    e.rev += 1; e.data = b64(iv) + "." + b64(ct); kv.set(k, JSON.stringify(e)); return e.rev;
  };
  const kids = [{ id: "kt1", name: "Test", birth: "2026-01-01", sex: "m", growth: [{ id: "m1", d: "2026-01-08", w: 3.6 }] }];
  const A = device({ settings: { pushUrl: "https://dienst.test", view: "vorgaben" }, kids });
  let B = null;
  try {
    fire(A, $(A, "sync-enable"));
    await settle(A, () => meta(A) && meta(A).at && entry(), "A eingeschaltet");
    let srv = await serverRead(meta(A));
    assert.equal(srv.s.schema, 2, "Stand trägt die Schema-Version"); assert.equal(srv.s.units.kids.v.length, 1);
    assert.equal(meta(A).schema, 2);
    // Eine alte App-Version (kennt „kids“ noch nicht) hat den Stand ohne Kinder hochgeladen – und sich dabei den
    // Zeitstempel der Kinder gemerkt. Danach läuft auf diesem Gerät die neue Version mit noch leerem Kinder-Stand.
    const kidsTs = srv.s.units.kids.ts;
    delete srv.s.units.kids; delete srv.s.schema;
    const rev = await serverWrite(meta(A), srv.s);
    const oldLast = {}; Object.keys(srv.s.units).forEach(n => { oldLast[n] = JSON.stringify(srv.s.units[n].v); });
    const ts = {}; Object.keys(srv.s.units).forEach(n => { ts[n] = srv.s.units[n].ts; }); ts.kids = kidsTs;
    B = device({ settings: { pushUrl: "https://dienst.test", view: "vorgaben" } }, { key: meta(A).key, rev, ts, last: oldLast, dirty: false, at: 1 });
    await settle(B, () => meta(B).schema === 2, "B gleicht nach dem Update ab");
    srv = await serverRead(meta(A));
    assert.ok(!srv.s.units.kids || srv.s.units.kids.v.length === 1, "B schickt keinen leeren Kinder-Stand über die Daten von A");
    // A hat die Kinder weiterhin und schickt sie wieder hoch – der leere Stand von B überschreibt nichts
    fire(A, $(A, "sync-now"));
    await settle(A, () => !meta(A).dirty && meta(A).rev >= rev, "A gleicht ab");
    assert.equal(st(A).kids.length, 1, "Kinder auf A unverändert");
    fire(B, $(B, "sync-now"));
    await settle(B, () => st(B).kids.length === 1, "B bekommt die Kinder von A");
    assert.equal(st(B).kids[0].growth[0].w, 3.6);
    fire(A, $(A, "sync-now")); await new Promise(r => setTimeout(r, 300));
    assert.equal(st(A).kids.length, 1, "auch danach nichts verloren");
    // Einheit einer künftigen Version: wird nicht verworfen, sondern unverändert wieder mitgeschickt
    srv = await serverRead(meta(A));
    srv.s.units.zukunft = { ts: Date.now(), v: { a: 1 } };
    await serverWrite(meta(A), srv.s);
    const w0 = $(A, "set-weight"); w0.value = "7"; fire(A, w0, "input");
    fire(A, $(A, "sync-now"));
    await settle(A, () => !meta(A).dirty && meta(A).keep && meta(A).keep.zukunft, "A gleicht mit unbekannter Einheit ab");
    await new Promise(r => setTimeout(r, 100));
    srv = await serverRead(meta(A));
    assert.deepEqual(srv.s.units.zukunft.v, { a: 1 }, "unbekannte Einheit bleibt beim Dienst erhalten");
    assert.equal(srv.s.units["s:weight"].v, 7);
    // Stand einer neueren Schema-Version wird nicht überschrieben
    srv.s.schema = 99; const r99 = await serverWrite(meta(A), srv.s);
    const w1 = $(A, "set-weight"); w1.value = "7,5"; fire(A, w1, "input");
    fire(A, $(A, "sync-now"));
    await settle(A, () => /neuere App-Version/.test($(A, "sync-status").textContent), "Hinweis auf neuere Version");
    assert.equal(JSON.parse(entry()[1]).rev, r99, "nichts hochgeladen");
    // Automatische Sicherungen: vor dem Übernehmen gesichert, wiederherstellbar
    const snaps = JSON.parse(B.localStorage.getItem("ketoplaner.snaps") || "[]");
    assert.ok(snaps.length >= 1 && snaps.some(x => x.why === "vor dem Abgleich"));
    fire(B, B.document.querySelector('[data-vg="app"]'));
    assert.match($(B, "snap-list").textContent, /vor dem Abgleich/);
    assert.ok($(B, "snap-list").querySelector("button[data-snap]"));
  } finally { await new Promise(r => setTimeout(r, 300)); A.close(); if (B) B.close(); }
});
