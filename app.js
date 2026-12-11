"use strict";
/* Pivko 2026 shooting guide. Content is AES-GCM encrypted; the key comes from the password. */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const pad = (n, w) => String(n).padStart(w, "0");
const tc = t => Math.floor(t / 60) + ":" + pad((t % 60).toFixed(3), 6);
const s3 = t => t.toFixed(3);
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const darkMq = matchMedia("(prefers-color-scheme: dark)");
const wideMq = matchMedia("(min-width: 900px)");
const reducedMq = matchMedia("(prefers-reduced-motion: reduce)");
const KEY_STORE = "pivko:key", STATE_STORE = "pivko:state";

let KEY = null, M = null;
const state = { finals: {}, hidden: [], mode: "all", tab: "board", order: null, start: null };

/* ---------- Crypto ---------- */
const b64 = { to: b => btoa(String.fromCharCode(...new Uint8Array(b))), from: s => Uint8Array.from(atob(s), c => c.charCodeAt(0)) };
async function deriveKey(password) {
  const k = await (await fetch("c/k.json")).json();
  const salt = Uint8Array.from(k.salt.match(/../g), h => parseInt(h, 16));
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: k.iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
}
// A wrong key fails inside decrypt (OperationError); anything else is the network.
const isWrongKey = e => e && e.name === "OperationError";
async function openFile(name) {
  const res = await fetch(`c/${name}.bin`);
  if (!res.ok) throw new Error(`missing ${name}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(0, 12) }, KEY, buf.slice(12));
}
const urls = new Map();
function imgURL(name) {
  if (!urls.has(name)) {
    const p = openFile(name).then(b => URL.createObjectURL(new Blob([b], { type: "image/jpeg" })));
    p.catch(() => urls.delete(name)); // a failed load can be retried
    urls.set(name, p);
  }
  return urls.get(name);
}
function loadImg(img) {
  const box = img.parentElement;
  box.classList.remove("failed");
  $(".retry", box)?.remove();
  imgURL(img.dataset.enc).then(u => { img.src = u; }, () => {
    box.classList.add("failed");
    box.insertAdjacentHTML("beforeend", '<span class="retry" data-retry>Image didn\'t load. Tap to retry.</span>');
  });
}
const lazy = new IntersectionObserver(entries => {
  for (const e of entries) if (e.isIntersecting) { lazy.unobserve(e.target); loadImg(e.target); }
}, { rootMargin: "800px 400px" });
const encImg = (name, alt) => `<img data-enc="${name}" alt="${esc(alt)}">`;
function hydrate(root) { $$("img[data-enc]:not([src])", root).forEach(i => lazy.observe(i)); }

// Keep every encrypted file on the phone after unlock, so the guide works with no signal on set.
async function cacheForOffline() {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("sw.js");
    const files = ["./", "index.html", "app.js", "app.css", "c/m.bin", "c/k.json",
      "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css", "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js", ...M.shots.flatMap(s => [...s.keys, ...(s.frames || [])].map(k => `c/${k.img}.bin`)),
      ...M.scenes.filter(s => s.streetview).map(s => `c/${s.streetview}.bin`),
      ...M.scenes.flatMap(s => s.locations || []).filter(l => l.streetview).map(l => `c/${l.streetview}.bin`)];
    const cache = await caches.open("pivko-content");
    const have = new Set((await cache.keys()).map(r => r.url));
    await cache.addAll(files.filter(f => !have.has(new URL(f, location.href).href)));
  } catch {}
}

/* ---------- Unlock ---------- */
function showLock(message) {
  $("#lock").hidden = false;
  const err = $("#lockError");
  err.hidden = !message; err.textContent = message || "";
  $("#pw").focus();
}
async function start() {
  const stored = localStorage.getItem(KEY_STORE);
  if (stored) {
    try {
      KEY = await crypto.subtle.importKey("raw", b64.from(stored), "AES-GCM", false, ["decrypt"]);
      M = JSON.parse(new TextDecoder().decode(await openFile("m")));
      return boot();
    } catch (e) {
      if (isWrongKey(e)) { localStorage.removeItem(KEY_STORE); KEY = null; return showLock("The guide was updated. Enter the password again."); }
      return showLock("Can't reach the guide. Check your connection, then press Open."); // keep the stored key
    }
  }
  showLock();
}
$("#lockForm").addEventListener("submit", async e => {
  e.preventDefault();
  const btn = $("#unlockBtn"), err = $("#lockError");
  btn.disabled = true; btn.textContent = "Opening…"; err.hidden = true;
  const pw = $("#pw").value, stored = localStorage.getItem(KEY_STORE);
  try {
    if (!pw && !stored) throw { name: "Empty" };
    // After a connection error the stored key is still here: Open retries with it.
    KEY = pw ? await deriveKey(pw) : await crypto.subtle.importKey("raw", b64.from(stored), "AES-GCM", false, ["decrypt"]);
    M = JSON.parse(new TextDecoder().decode(await openFile("m")));
    if (pw && $("#remember").checked) localStorage.setItem(KEY_STORE, b64.to(await crypto.subtle.exportKey("raw", KEY)));
    boot();
  } catch (ex) {
    err.textContent = ex.name === "Empty" ? "Enter the password."
      : isWrongKey(ex) ? "Wrong password. Try again." : "Can't reach the guide. Check your connection and try again.";
    err.hidden = false;
    $("#pw").select();
  } finally { btn.disabled = false; btn.textContent = "Open"; }
});
$("#lockBtn").addEventListener("click", () => { localStorage.removeItem(KEY_STORE); location.reload(); });

/* ---------- State ---------- */
function loadState() {
  try { Object.assign(state, JSON.parse(localStorage.getItem(STATE_STORE)) || {}); } catch {}
  const h = new URLSearchParams(location.hash.slice(1));
  const picks = h.get("picks");
  if (picks) {
    const ids = new Set(picks.split(".")), before = { finals: { ...state.finals }, order: state.order };
    state.finals = {};
    for (const sc of outdoor()) { const l = sc.locations.find(l => ids.has(l.id)); if (l) state.finals[sc.n] = l.id; }
    const order = (h.get("order") || "").split(".").map(Number).filter(n => sceneOf(n)?.outdoor);
    state.order = order.length ? order : null;
    saveState();
    h.delete("picks"); h.delete("order");
    history.replaceState(null, "", location.pathname + (h.toString() ? "#" + h : ""));
    if (JSON.stringify(before) !== JSON.stringify({ finals: state.finals, order: state.order }))
      setTimeout(() => toast("Picks and route loaded from the shared link", () => { Object.assign(state, before); saveState(); refreshControls(); }), 300);
  }
  if (h.get("tab") === "course") state.tab = "course";
}
const saveState = () => localStorage.setItem(STATE_STORE, JSON.stringify({ finals: state.finals, hidden: state.hidden, mode: state.mode, order: state.order, start: state.start }));
const outdoor = () => M.scenes.filter(s => s.outdoor);
const sceneOf = n => M.scenes.find(s => s.n === n);
const ink = sc => (darkMq.matches ? sc.inkDark : sc.ink) || "currentColor";
// Route: the order the crew travels between final picks. Film order until someone changes it.
const routeOrder = () => {
  const film = outdoor().map(s => s.n), o = (state.order || []).filter(n => film.includes(n));
  return [...o, ...film.filter(n => !o.includes(n))];
};
const routeStops = () => routeOrder().filter(n => !state.hidden.includes(n) && state.finals[n]).map(n => locById(state.finals[n]));
const metres = (a, b) => { // haversine
  const r = Math.PI / 180, x = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(x));
};
const routeLength = () => { const p = [state.start, ...routeStops().map(s => s[1])].filter(Boolean); return p.slice(1).reduce((d, q, i) => d + metres(p[i], q), 0); };
// Shortest open path through the stops from a start point.
// ponytail: brute force, fine for the 5 outdoor scenes (120 orders); needs a heuristic past about 9 stops.
function shortest(stops, start) {
  let best = stops, bestD = Infinity;
  const walk = (rest, path, d, at) => {
    if (d >= bestD) return;
    if (!rest.length) { best = path; bestD = d; return; }
    rest.forEach((s, i) => walk(rest.filter((_, j) => j !== i), [...path, s], d + metres(at, s[1]), s[1]));
  };
  if (start) walk(stops, [], 0, start); else walk(stops.slice(1), [stops[0]], 0, stops[0][1]);
  return best;
}
function setRoute(firstScenes) { // the given scenes first, every other scene keeps its place after them
  state.order = [...firstScenes, ...routeOrder().filter(n => !firstScenes.includes(n))];
  saveState(); refreshControls();
}
function moveStop(n, dir) {
  const shown = routeOrder().filter(x => !state.hidden.includes(x)), i = shown.indexOf(n), j = i + dir;
  if (j < 0 || j >= shown.length) return;
  [shown[i], shown[j]] = [shown[j], shown[i]];
  state.order = routeOrder().map(x => (state.hidden.includes(x) ? x : shown.shift()));
  saveState(); refreshControls();
  ($(`[data-move="${n}"][data-dir="${dir}"]:not([disabled])`) || $(`[data-move="${n}"]:not([disabled])`))?.focus();
}
async function routeFromHere() {
  const stops = routeStops();
  if (!stops.length) return toast("Pick final locations first");
  const btn = $("#nearestBtn"); btn.disabled = true;
  const pos = await new Promise(res => navigator.geolocation
    ? navigator.geolocation.getCurrentPosition(p => res(p.coords), () => res(null), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 })
    : res(null));
  const before = { order: state.order, start: state.start };
  if (pos) state.start = { lat: +pos.latitude.toFixed(5), lng: +pos.longitude.toFixed(5) };
  const best = shortest(stops, state.start);
  setRoute(best.map(s => s[0].n));
  const msg = pos ? "Shortest route from your location"
    : state.start ? "Couldn't get your location, so the route starts from the last saved start"
    : `Couldn't get your location, so the route starts at scene ${best[0][0].n}`;
  toast(msg, () => { Object.assign(state, before); saveState(); refreshControls(); });
  if (map && state.start) fitVisible();
}
function renderRoute() {
  const el = $("#route");
  if (!el) return;
  const shown = routeOrder().filter(n => !state.hidden.includes(n)), stops = routeStops();
  if (!stops.length) { el.hidden = true; return; }
  el.hidden = false;
  let k = 0;
  const km = routeLength() / 1000;
  el.innerHTML = `<div class="route-head"><h3 id="routeH">Route</h3>${stops.length + (state.start ? 1 : 0) > 1 ? `<span class="route-len">${km.toFixed(1)} km in a straight line</span>` : ""}</div>
    ${state.start ? `<p class="route-start"><span class="start-mark" aria-hidden="true"></span>Starts from your location<button class="link-btn" data-clear-start>Remove</button></p>` : ""}
    <ol class="route-list">${shown.map((n, i) => {
      const sc = sceneOf(n), id = state.finals[n];
      return `<li class="${id ? "" : "no-final"}" style="--c:${ink(sc)}">
        <span class="route-k">${id ? ++k : ""}</span><span class="dot"></span>
        <span class="route-name">${id ? `<b class="mono">${esc(id)}</b> ` : ""}${esc(sc.name)}${id ? "" : `<small>No final yet, not on the route</small>`}</span>
        <button class="icon-btn" data-move="${n}" data-dir="-1" aria-label="Move scene ${n} earlier" ${i ? "" : "disabled"}>${icon("arrow-up")}</button>
        <button class="icon-btn" data-move="${n}" data-dir="1" aria-label="Move scene ${n} later" ${i < shown.length - 1 ? "" : "disabled"}>${icon("arrow-down")}</button>
      </li>`;
    }).join("")}</ol>
    <div class="route-actions">
      <button class="btn" id="nearestBtn">${icon("navigation-arrow")}Shortest from my location</button>
      ${state.order ? `<button class="btn" id="filmOrderBtn">Film order</button>` : ""}
    </div>`;
}
const locById = id => { for (const sc of outdoor()) for (const l of sc.locations) if (l.id === id) return [sc, l]; return []; };

let toastTimer, toastUndo = null;
function toast(msg, undo) {
  const t = $("#toast");
  toastUndo = undo || null;
  t.innerHTML = esc(msg) + (undo ? ' <button class="toast-undo" data-undo>Undo</button>' : "");
  t.classList.toggle("actionable", !!undo);
  t.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.classList.remove("show"); toastUndo = null; }, undo ? 6000 : 2400);
}

/* ---------- Shared control row ---------- */
function ctrlSVG(sc, l, size = 40) {
  const fin = state.finals[sc.n] === l.id, c = fin ? "var(--course)" : ink(sc);
  return `<svg class="ctrl-svg" viewBox="-20 -20 40 40" width="${size}" height="${size}" aria-hidden="true">
    <circle r="13" fill="none" style="stroke:${c}" stroke-width="${fin ? 4.5 : 3}"/>${l.optimal ? `<circle r="4" style="fill:${c}"/>` : ""}</svg>`;
}
function ctlRow(sc, l) {
  const fin = state.finals[sc.n] === l.id;
  const hidden = state.hidden.includes(sc.n);
  return `<li class="ctl${hidden ? " hidden-scene" : ""}" data-loc="${l.id}">
    ${ctrlSVG(sc, l)}
    <div>
      <div class="ctl-name"><span class="mono">${esc(l.id)}</span> · ${esc(l.label)}</div>
      <div class="ctl-place">${esc(l.place)}</div>
      <div class="ctl-tags">${l.optimal ? `<span class="opt">${icon("check")}Optimal</span>` : ""}${l.tag ? `<span>${esc(l.tag)}</span>` : ""}${fin ? `<span class="fin">Final</span>` : ""}</div>
    </div>
    <div class="ctl-actions">
      <button class="pick" data-pick="${l.id}" aria-pressed="${fin}" aria-label="${fin ? "Unmark" : "Mark"} ${l.id} as final location for scene ${sc.n}">Final</button>
      <button class="icon-btn" data-show="${l.id}" aria-label="Show ${l.id} on the map">${icon("map-pin")}</button>
      <a class="icon-btn" href="${esc(l.url)}" target="_blank" rel="noopener" aria-label="Open ${l.id} in Google Maps">${icon("arrow-square-out")}</a>
    </div>
  </li>`;
}
function refreshControls() {
  for (const li of $$("li.ctl[data-loc]")) {
    const [sc, l] = locById(li.dataset.loc);
    li.outerHTML = ctlRow(sc, l);
  }
  if (map) drawCourse();
  renderSheetHint();
  renderRoute();
}

/* ---------- Storyboard ---------- */
function renderBoard() {
  const shotsOf = sc => M.shots.filter(s => s.scene === sc.n);
  $("#strip").innerHTML = M.scenes.map(sc =>
    `<button class="chip" data-scene="${sc.n}" aria-label="Scene ${sc.n}, ${esc(sc.name)}" style="--c:${ink(sc)}">${sc.n}${sc.outdoor ? '<span class="dot"></span>' : ""}</button>`).join("");
  $("#board").innerHTML = M.scenes.map(sc => {
    const sh = shotsOf(sc), t0 = sh[0].t0, t1 = sh.at(-1).t1;
    const range = sh.length > 1 ? `Shots ${sh[0].n} to ${sh.at(-1).n}` : `Shot ${sh[0].n}`;
    return `<section class="scene" id="scene-${sc.n}" data-scene="${sc.n}">
      <div class="scene-head">
        <h2 tabindex="-1"><span class="num">${sc.n}</span>${esc(sc.name)}</h2>
        <span class="scene-kind" style="--c:${ink(sc)}">${sc.outdoor ? '<span class="dot"></span>Outdoor' : "Interior"}</span>
        <div class="scene-meta">${range} · <span class="mono">${tc(t0)} to ${tc(t1)}</span> · <span class="mono">${s3(t1 - t0)} s</span></div>
      </div>
      ${sc.outdoor ? `<div class="where">
        <div class="svs">
          ${sc.streetview ? `<figure class="sv"><div class="img">${encImg(sc.streetview, `Street View of the planned location for scene ${sc.n}`)}</div><figcaption>${sc.streetviewLoc ? (l => `<b class="mono">${esc(l.id)}</b> ${esc(l.place)} · `)(sc.locations.find(l => l.id === sc.streetviewLoc)) : ""}Street View, from the scouting doc</figcaption></figure>` : ""}
          ${sc.locations.filter(l => l.streetview).map(l => `<figure class="sv"><div class="img"${l.streetviewAspect ? ` style="aspect-ratio:${esc(l.streetviewAspect)}"` : ""}>${encImg(l.streetview, `Location ${l.id}, ${l.place}`)}</div><figcaption><b class="mono">${esc(l.id)}</b> ${esc(l.place)}</figcaption></figure>`).join("")}
        </div>
        <div>
          <span class="field-label">Locations</span>
          <ul class="ctl-list">${sc.locations.map(l => ctlRow(sc, l)).join("")}</ul>
          ${sc.note ? `<div class="note"><span class="field-label">Note from the doc</span><p lang="cs">${esc(sc.note)}</p></div>` : ""}
        </div>
      </div>` : ""}
      ${sh.map(shotBlock).join("")}
    </section>`;
  }).join("");
  hydrate($("#board"));
  spy();
}
function shotBlock(s) {
  const len = s.t1 - s.t0;
  return `<div class="shot" id="shot-${s.n}" data-shot="${s.n}">
    <div class="shot-head">
      <h3>Shot ${s.n}</h3>
      <span class="shot-times"><span class="mono">${tc(s.t0)} to ${tc(s.t1)}</span> · <span class="mono">${s3(len)} s</span> · ${s.keys.length} keyframes</span>
      <button class="btn" data-animatic="${s.n}" aria-expanded="false">${icon("play")}Animatic</button>
    </div>
    <div class="viewer" hidden></div>
    <div class="strip-panels">${s.keys.map((k, i) => {
      const prev = i ? s.keys[i - 1].t : s.t0;
      return `<button class="panel" data-key="${i}" aria-label="Keyframe ${s.n}.${i + 1} at ${tc(k.t)}">
        <div class="frame">${encImg(k.img, `Shot ${s.n}, keyframe ${i + 1}, ${tc(k.t)} in the clip`)}<span class="pnum">${s.n}.${i + 1}</span></div>
        <div class="fields">
          <div><span class="field-label">Clip</span><span class="v">${tc(k.t)}</span></div>
          <div><span class="field-label">In shot</span><span class="v">+${s3(k.t - s.t0)} s</span></div>
          <div><span class="field-label">Gap</span><span class="v">+${s3(k.t - prev)} s</span></div>
          <div><span class="field-label">Frame</span><span class="v">#${k.f}</span></div>
        </div>
      </button>`;
    }).join("")}</div>
  </div>`;
}

/* Scene strip: tap to jump, scroll-spy to follow */
let spyObs;
function spy() {
  spyObs?.disconnect();
  spyObs = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) setChip(+e.target.dataset.scene);
  }, { rootMargin: "-40% 0px -55% 0px" });
  $$(".scene").forEach(s => spyObs.observe(s));
}
function setChip(n) {
  for (const c of $$(".chip")) c.setAttribute("aria-current", +c.dataset.scene === n);
  const chip = $(`.chip[data-scene="${n}"]`), strip = $("#strip");
  if (chip) strip.scrollTo({ left: chip.offsetLeft - strip.clientWidth / 2 + chip.clientWidth / 2, behavior: reducedMq.matches ? "auto" : "smooth" });
}
function gotoScene(n) {
  setTab("board");
  $(`#scene-${n}`)?.scrollIntoView({ behavior: reducedMq.matches ? "auto" : "smooth", block: "start" });
}

/* ---------- Animatic: every 10th frame plus the keyframes, at their real timing ---------- */
// One time-sorted sequence per shot; key is the keyframe index, or -1 for an in-between frame.
const seqOf = s => s.seq || (s.seq = [...s.keys.map((k, i) => ({ ...k, key: i })), ...(s.frames || []).map(f => ({ ...f, key: -1 }))].sort((a, b) => a.t - b.t));
function seqAt(s, t) { const q = seqOf(s); let i = 0; while (i + 1 < q.length && q[i + 1].t <= t + 1e-6) i++; return i; }
const anim = { shot: null, el: null, t: 0, playing: false, raf: 0, last: 0, i: -1 };
function openViewer(n, keyIndex = 0, play = false) {
  if (anim.shot && anim.shot.n !== n) closeViewer();
  const s = M.shots.find(x => x.n === n), block = $(`#shot-${n}`), v = $(".viewer", block);
  anim.shot = s; anim.el = block; anim.i = -1;
  if (v.hidden) {
    const span = s.t1 - s.t0;
    v.innerHTML = `<div class="frame"><img alt=""><span class="pnum"></span></div>
      <div class="timeline" tabindex="0" role="slider" aria-label="Position in shot ${s.n}" aria-valuemin="0" aria-valuemax="${s3(span)}">
        <div class="track"></div>
        ${s.keys.map((k, i) => `<span class="tick" aria-hidden="true" data-tick="${i}" style="left:${((k.t - s.t0) / span) * 100}%"></span>`).join("")}
        <div class="playhead"></div>
      </div>
      <div class="v-row">
        <div class="v-read">
          <div><span class="field-label">Clip</span><span class="v" data-r="clip"></span></div>
          <div><span class="field-label">In shot</span><span class="v" data-r="in"></span></div>
          <div><span class="field-label">Keyframe</span><span class="v" data-r="key"></span></div>
        </div>
        <div class="v-ctrls">
          <button class="icon-btn" data-v="prev" aria-label="Previous keyframe">${icon("skip-back")}</button>
          <button class="icon-btn" data-v="play" aria-label="Play">${icon("play")}</button>
          <button class="icon-btn" data-v="next" aria-label="Next keyframe">${icon("skip-forward")}</button>
          <button class="icon-btn" data-v="close" aria-label="Close animatic">${icon("x")}</button>
        </div>
      </div>`;
    v.hidden = false;
    bindTimeline($(".timeline", v));
    seqOf(s).forEach(k => imgURL(k.img)); // preload the whole shot
  }
  $(`[data-animatic="${n}"]`).setAttribute("aria-expanded", "true");
  seek(s.keys[keyIndex]?.t ?? s.t0);
  play ? playAnim() : pauseAnim();
  const r = anim.el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight) anim.el.scrollIntoView({ block: "nearest", behavior: reducedMq.matches ? "auto" : "smooth" });
}
function closeViewer() {
  if (!anim.shot) return;
  pauseAnim();
  const v = $(".viewer", anim.el);
  v.hidden = true; v.innerHTML = "";
  $(`[data-animatic="${anim.shot.n}"]`).setAttribute("aria-expanded", "false");
  $$(".panel[aria-current]", anim.el).forEach(p => p.removeAttribute("aria-current"));
  anim.shot = null;
}
function keyAt(s, t) { let i = 0; while (i + 1 < s.keys.length && s.keys[i + 1].t <= t + 1e-6) i++; return i; }
function seek(t) {
  const s = anim.shot, v = $(".viewer", anim.el), span = s.t1 - s.t0;
  anim.t = Math.min(Math.max(t, s.t0), s.t1);
  const n = seqAt(s, anim.t), k = seqOf(s)[n], i = k.key;
  if (n !== anim.i) {
    anim.i = n;
    const img = $(".frame img", v), before = keyAt(s, k.t), onKey = i >= 0;
    imgURL(k.img).then(u => { if (anim.shot === s && anim.i === n) img.src = u; });
    img.alt = onKey ? `Shot ${s.n}, keyframe ${i + 1}, ${tc(k.t)} in the clip` : `Shot ${s.n}, frame ${k.f}, ${tc(k.t)} in the clip`;
    $(".frame", v).classList.toggle("is-key", onKey);
    $(".pnum", v).textContent = onKey ? `${s.n}.${i + 1}` : `#${k.f}`;
    $('[data-r="key"]', v).textContent = onKey ? `${i + 1} of ${s.keys.length}`
      : k.t < s.keys[0]?.t ? `Before 1` : before + 1 < s.keys.length ? `Between ${before + 1} and ${before + 2}` : `After ${before + 1}`;
    $$(".panel", anim.el).forEach((p, j) => j === i ? p.setAttribute("aria-current", "true") : p.removeAttribute("aria-current"));
    $$(".tick", v).forEach((b, j) => b.setAttribute("aria-current", j === i));
  }
  const p = (anim.t - s.t0) / span;
  $(".playhead", v).style.left = `calc(${p * 100}% - 1px)`;
  $('[data-r="clip"]', v).textContent = tc(anim.t);
  $('[data-r="in"]', v).textContent = `+${s3(anim.t - s.t0)} s`;
  const tl = $(".timeline", v);
  tl.setAttribute("aria-valuenow", s3(anim.t - s.t0));
  tl.setAttribute("aria-valuetext", i >= 0 ? `${tc(anim.t)}, keyframe ${i + 1}` : `${tc(anim.t)}, frame ${k.f}`);
}
function playAnim() {
  if (!anim.shot) return;
  if (anim.t >= anim.shot.t1 - 1e-3) seek(anim.shot.t0);
  anim.playing = true; anim.last = performance.now();
  setPlayBtn();
  const step = now => {
    if (!anim.playing) return;
    let t = anim.t + (now - anim.last) / 1000;
    anim.last = now;
    if (t >= anim.shot.t1) t = anim.shot.t0 + (t - anim.shot.t1); // loop the shot
    seek(t);
    anim.raf = requestAnimationFrame(step);
  };
  anim.raf = requestAnimationFrame(step);
}
function pauseAnim() { anim.playing = false; cancelAnimationFrame(anim.raf); setPlayBtn(); }
function setPlayBtn() {
  if (!anim.shot) return;
  const b = $('[data-v="play"]', anim.el);
  if (!b) return;
  b.innerHTML = icon(anim.playing ? "pause" : "play");
  b.setAttribute("aria-label", anim.playing ? "Pause" : "Play");
}
function bindTimeline(tl) {
  const toT = e => { const r = tl.getBoundingClientRect(); return anim.shot.t0 + Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1) * (anim.shot.t1 - anim.shot.t0); };
  tl.addEventListener("pointerdown", e => {
    const tick = e.target.closest(".tick");
    pauseAnim();
    tl.setPointerCapture(e.pointerId);
    seek(tick ? anim.shot.keys[+tick.dataset.tick].t : toT(e)); // a tick snaps to its keyframe; dragging from it still scrubs // scrub 1:1 with the finger
    const move = ev => seek(toT(ev));
    const up = () => { tl.removeEventListener("pointermove", move); tl.removeEventListener("pointerup", up); tl.removeEventListener("pointercancel", up); };
    tl.addEventListener("pointermove", move); tl.addEventListener("pointerup", up); tl.addEventListener("pointercancel", up);
  });
  tl.addEventListener("keydown", e => {
    const s = anim.shot, i = keyAt(s, anim.t);
    const to = { ArrowRight: s.keys[Math.min(i + 1, s.keys.length - 1)].t, ArrowLeft: s.keys[Math.max(anim.t > s.keys[i].t + 1e-3 ? i : i - 1, 0)].t, Home: s.t0, End: s.t1 }[e.key];
    if (to !== undefined) { e.preventDefault(); pauseAnim(); seek(to); }
    if (e.key === " ") { e.preventDefault(); anim.playing ? pauseAnim() : playAnim(); }
  });
}

/* ---------- Orienteering course ---------- */
let map, tiles, markers = {}, courseLayer;
const TILE = () => "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
function initMap() {
  if (map) { map.invalidateSize(); return; }
  map = L.map("map", { zoomControl: false, attributionControl: true }).setView([50.096, 14.445], 13);
  L.control.zoom({ position: "topright" }).addTo(map);
  tiles = L.tileLayer(TILE(), { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
  courseLayer = L.layerGroup().addTo(map);
  for (const sc of outdoor()) for (const l of sc.locations) {
    markers[l.id] = L.marker([l.lat, l.lng], { title: `${l.id}, ${l.place}`, keyboard: true, riseOnHover: true })
      .bindPopup(() => popupHTML(sc, l), { autoPanPaddingTopLeft: [16, 16], autoPanPaddingBottomRight: [16, 160] });
  }
  map.on("zoomend", drawCourse);
  drawCourse();
  fitVisible();
}
function markerIcon(sc, l, k) {
  const fin = state.finals[sc.n] === l.id, c = fin ? "var(--course)" : ink(sc);
  return L.divIcon({
    className: "ctl-icon", iconSize: [44, 44], iconAnchor: [22, 22], popupAnchor: [0, -16],
    html: `<svg viewBox="-22 -22 44 44"><circle r="13" fill="none" style="stroke:var(--paper)" stroke-width="${fin ? 8 : 7}"/><circle r="13" fill="none" style="stroke:${c}" stroke-width="${fin ? 4.5 : 3}"/>${k ? `<text text-anchor="middle" dominant-baseline="central" font-size="14" font-weight="800" font-family="ui-monospace, Menlo, monospace" style="fill:${c}">${k}</text>` : l.optimal ? `<circle r="4" style="fill:${c}"/>` : ""}<text x="16" y="-12" font-size="12" font-weight="700" font-family="ui-monospace, Menlo, monospace" style="fill:${fin ? "var(--course)" : "var(--ink)"};stroke:var(--paper)" stroke-width="3" paint-order="stroke">${l.id}</text></svg>`,
  });
}
function visible(sc, l) {
  if (state.hidden.includes(sc.n)) return false;
  if (state.mode === "optimal") return !!l.optimal;
  if (state.mode === "final") return state.finals[sc.n] === l.id;
  return true;
}
let startMarker;
function drawCourse() {
  if (!map) return;
  const stops = routeStops(), seq = new Map(stops.map(([, l], i) => [l.id, i + 1]));
  for (const sc of outdoor()) for (const l of sc.locations) {
    const m = markers[l.id];
    m.setIcon(markerIcon(sc, l, seq.get(l.id)));
    if (visible(sc, l)) m.addTo(map); else m.remove();
  }
  // The course: purple legs between final picks in route order, cut at the circles like a printed course.
  // The start, when set, is the orienteering start triangle.
  courseLayer.clearLayers();
  startMarker?.remove(); startMarker = null;
  if (state.start) startMarker = L.marker([state.start.lat, state.start.lng], { interactive: false, keyboard: false, icon: L.divIcon({
    className: "ctl-icon", iconSize: [44, 44], iconAnchor: [22, 22],
    html: `<svg viewBox="-22 -22 44 44"><path d="M0,-14 L12.1,7 L-12.1,7 Z" fill="none" style="stroke:var(--paper)" stroke-width="8" stroke-linejoin="round"/><path d="M0,-14 L12.1,7 L-12.1,7 Z" fill="none" style="stroke:var(--course)" stroke-width="4" stroke-linejoin="round"/></svg>` }) }).addTo(map);
  const legs = [state.start, ...stops.map(s => s[1])].filter(Boolean);
  for (let i = 0; i + 1 < legs.length; i++) {
    const a = map.latLngToLayerPoint([legs[i].lat, legs[i].lng]), b = map.latLngToLayerPoint([legs[i + 1].lat, legs[i + 1].lng]);
    const d = b.subtract(a), len = Math.hypot(d.x, d.y);
    if (len < 34) continue;
    const u = d.divideBy(len), cut = 17;
    L.polyline([map.layerPointToLatLng(a.add(u.multiplyBy(cut))), map.layerPointToLatLng(b.subtract(u.multiplyBy(cut)))],
      { color: getComputedStyle(document.documentElement).getPropertyValue("--course").trim(), weight: 3, interactive: false }).addTo(courseLayer);
  }
}
function fitVisible() {
  let pts = [];
  for (const sc of outdoor()) for (const l of sc.locations) if (visible(sc, l)) pts.push([l.lat, l.lng]);
  if (state.start && routeStops().length) pts.push([state.start.lat, state.start.lng]);
  if (!pts.length) return;
  // ponytail: outliers (> 4 km from the median) are left out of the fit so one far pin does not zoom out the whole city; they stay on the map
  const med = i => pts.map(p => p[i]).sort((a, b) => a - b)[pts.length >> 1], c = L.latLng(med(0), med(1));
  const near = pts.filter(p => c.distanceTo(p) < 4000);
  if (near.length) pts = near;
  const bottom = wideMq.matches ? 40 : $("#sheet").offsetHeight - sheet.y + 20;
  map.fitBounds(pts, { paddingTopLeft: [40, 40], paddingBottomRight: [60, bottom], maxZoom: 16, animate: !reducedMq.matches });
}
function popupHTML(sc, l) {
  const fin = state.finals[sc.n] === l.id;
  return `<p><b class="mono">${esc(l.id)}</b> · <b>${esc(l.label)}</b></p><p>${esc(l.place)}</p>
    <p class="ctl-tags">Scene ${sc.n}, ${esc(sc.name)}${l.optimal ? " · Optimal" : ""}${l.tag ? " · " + esc(l.tag) : ""}</p>
    <div class="pop-actions">
      <button class="pick" data-pick="${l.id}" aria-pressed="${fin}">Final</button>
      <a class="btn" href="${esc(l.url)}" target="_blank" rel="noopener">${icon("arrow-square-out")}Maps</a>
      <button class="btn" data-goto-scene="${sc.n}">See scene</button>
    </div>`;
}
function renderSheet() {
  $("#sheetBody").innerHTML = `<section class="route" id="route" aria-labelledby="routeH" hidden></section>` + outdoor().map(sc => `<div class="cd-scene" style="--c:${ink(sc)}">
      <div class="cd-scene-head">
        <label><input type="checkbox" data-scene-toggle="${sc.n}" ${state.hidden.includes(sc.n) ? "" : "checked"}><span class="dot"></span><span><span class="num">${sc.n}</span> ${esc(sc.name)}</span></label>
        <a href="#scene-${sc.n}" data-goto-scene="${sc.n}">See scene</a>
      </div>
      <ul class="ctl-list">${sc.locations.map(l => ctlRow(sc, l)).join("")}</ul>
    </div>`).join("") +
    `<p class="cd-hint" id="cdHint" hidden></p>
     <div class="cd-foot">
       <button class="btn btn-primary" id="shareBtn">${icon("share-network")}Share picks</button>
       <button class="btn" id="clearBtn">Clear picks</button>
     </div>
     <p class="cd-interior">Scenes 4 to 10 are interiors and have no map locations.</p>`;
  for (const b of $$("#modeSeg button")) b.setAttribute("aria-checked", b.dataset.mode === state.mode);
  renderSheetHint();
  renderRoute();
}
function renderSheetHint() {
  const h = $("#cdHint");
  if (!h) return;
  const missing = outdoor().filter(sc => !state.hidden.includes(sc.n) && !state.finals[sc.n]).map(sc => sc.n);
  h.hidden = !(state.mode === "final" && missing.length);
  const list = missing.length > 1 ? `scenes ${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}` : `scene ${missing[0]}`;
  h.textContent = `No final picked yet for ${list}. Tap Final on a location to pick it.`;
}
function showLocation(id) {
  const [sc, l] = locById(id);
  if (!l) return;
  if (state.hidden.includes(sc.n)) { state.hidden = state.hidden.filter(n => n !== sc.n); renderSheet(); }
  if (!visible(sc, l)) setMode("all");
  setTab("course");
  saveState(); drawCourse();
  if (!wideMq.matches) snapSheet("peek");
  map.setView([l.lat, l.lng], 16, { animate: !reducedMq.matches });
  setTimeout(() => markers[id].openPopup(), reducedMq.matches ? 0 : 300);
}
function setMode(m) {
  state.mode = m; saveState();
  for (const b of $$("#modeSeg button")) b.setAttribute("aria-checked", b.dataset.mode === m);
  drawCourse(); renderSheetHint();
  if (map) fitVisible();
}
function togglePick(id) {
  const [sc, l] = locById(id);
  const on = state.finals[sc.n] !== id;
  if (on) state.finals[sc.n] = id; else delete state.finals[sc.n];
  saveState(); refreshControls();
  if (map && markers[id].isPopupOpen()) markers[id].setPopupContent(popupHTML(sc, l));
  navigator.vibrate?.(8);
  toast(on ? `${id} is the final location for scene ${sc.n}` : `Scene ${sc.n} has no final location`);
}
async function share() {
  const ids = outdoor().map(sc => state.finals[sc.n]).filter(Boolean);
  if (!ids.length) return toast("Pick a final location first");
  const url = `${location.origin}${location.pathname}#tab=course&picks=${ids.join(".")}${state.order ? "&order=" + routeOrder().join(".") : ""}`;
  if (navigator.share) { try { await navigator.share({ title: "Pivko 2026 final locations and route", url }); } catch {} return; }
  await navigator.clipboard.writeText(url);
  toast("Link copied");
}

/* ---------- Bottom sheet: drag 1:1, project the flick, settle on a spring ---------- */
const sheet = { y: 0, v: 0, raf: null, detent: "half" };
function detents() {
  const h = $("#sheet").offsetHeight;
  return { full: 0, half: Math.round(h * 0.5), peek: Math.max(h - 128, 0) };
}
function setSheetY(y) {
  sheet.y = y;
  $("#sheet").style.transform = `translate3d(0, ${y}px, 0)`;
  $("#sheetBody").style.paddingBottom = `${Math.max(y, 0) + 24}px`; // keep the last rows reachable above the fold
}
function snapSheet(name, velocity = 0) {
  sheet.detent = name;
  springTo(detents()[name], velocity);
}
function springTo(target, velocity) {
  cancelAnimationFrame(sheet.raf);
  if (reducedMq.matches) { sheet.raf = null; setSheetY(target); return; }
  const response = 0.35, w = (2 * Math.PI) / response; // critically damped, Apple's damping 1.0
  let x = sheet.y, v = velocity, last = performance.now();
  const step = now => {
    const dt = Math.min((now - last) / 1000, 1 / 30); last = now;
    const a = -w * w * (x - target) - 2 * w * v;
    v += a * dt; x += v * dt;
    if (Math.abs(x - target) < 0.5 && Math.abs(v) < 8) { sheet.raf = null; setSheetY(target); return; }
    setSheetY(x);
    sheet.raf = requestAnimationFrame(step);
  };
  sheet.raf = requestAnimationFrame(step);
}
const rubber = (over, dim, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over));
const project = (v, d = 0.998) => ((v / 1000) * d) / (1 - d);
function bindSheet() {
  const el = $("#sheet");
  let start = null;
  const down = e => {
    if (wideMq.matches || e.button > 0) return;
    const moving = sheet.raf != null;
    cancelAnimationFrame(sheet.raf); sheet.raf = null; // grab it mid-flight, from where it is now
    start = { y0: sheet.y, py: e.clientY, id: e.pointerId, dragging: false, hist: [[e.timeStamp, e.clientY]], target: e.target, caught: moving };
  };
  const move = e => {
    if (!start || e.pointerId !== start.id) return;
    const dy = e.clientY - start.py;
    if (!start.dragging) {
      if (Math.abs(dy) < 8) return; // hysteresis before committing to a drag
      start.dragging = true;
      el.setPointerCapture(e.pointerId);
    }
    const { full, peek } = detents();
    let y = start.y0 + dy;
    if (y < full) y = full - rubber(full - y, el.offsetHeight);
    if (y > peek) y = peek + rubber(y - peek, el.offsetHeight);
    setSheetY(y);
    start.hist.push([e.timeStamp, e.clientY]);
    if (start.hist.length > 6) start.hist.shift();
  };
  const up = e => {
    if (!start || e.pointerId !== start.id) return;
    const s = start; start = null;
    if (!s.dragging) {
      if (s.caught) { const d = detents(); return snapSheet(Object.keys(d).reduce((a, b) => (Math.abs(d[b] - sheet.y) < Math.abs(d[a] - sheet.y) ? b : a))); }
      if (s.target.closest(".sheet-grip")) snapSheet(sheet.detent === "peek" ? "half" : "peek");
      return;
    }
    const [t0, y0] = s.hist[0], [t1, y1] = s.hist.at(-1);
    const v = t1 > t0 ? ((y1 - y0) / (t1 - t0)) * 1000 : 0;
    const projected = sheet.y + project(v);
    const d = detents();
    const name = Object.keys(d).reduce((a, b) => (Math.abs(d[b] - projected) < Math.abs(d[a] - projected) ? b : a));
    snapSheet(name, v);
  };
  for (const h of [$("#sheetGrip"), $(".sheet-head")]) h.addEventListener("pointerdown", down);
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
  addEventListener("resize", () => { if (!wideMq.matches) setSheetY(detents()[sheet.detent]); });
}

/* ---------- Tabs ---------- */
let boardScroll = 0;
function setTab(tab) {
  if (state.tab === tab && !$("#" + (tab === "board" ? "board" : "course")).hidden) return;
  if (state.tab === "board") boardScroll = scrollY;
  state.tab = tab;
  $$('[role=tab]').forEach(b => b.setAttribute("aria-selected", b.dataset.tab === tab));
  $("#board").hidden = tab !== "board";
  $("#course").hidden = tab !== "course";
  $("#app").classList.toggle("on-course", tab === "course");
  history.replaceState(null, "", location.pathname + (tab === "course" ? "#tab=course" : ""));
  if (tab === "course") {
    closeViewer();
    if (!wideMq.matches) setSheetY(detents()[sheet.detent]);
    initMap();
  } else {
    scrollTo(0, boardScroll);
  }
}

/* ---------- Events ---------- */
document.addEventListener("click", e => {
  const t = e.target.closest("[data-retry],[data-undo],[data-move],[data-clear-start],#nearestBtn,#filmOrderBtn,[data-pick],[data-show],[data-goto-scene],[data-animatic],.panel,[data-v],.chip,[role=tab],#modeSeg button,#shareBtn,#clearBtn");
  if (!t) return;
  if (t.hasAttribute("data-retry")) { const img = t.parentElement.querySelector("img"); t.remove(); img?.parentElement.classList.remove("failed"); return img && loadImg(img); }
  if (t.hasAttribute("data-undo")) { const u = toastUndo; toastUndo = null; $("#toast").classList.remove("show", "actionable"); return u?.(); }
  if (t.dataset.move) return moveStop(+t.dataset.move, +t.dataset.dir);
  if (t.id === "nearestBtn") return routeFromHere();
  if (t.id === "filmOrderBtn") { const o = state.order; state.order = null; saveState(); refreshControls(); return toast("Route back in film order", () => { state.order = o; saveState(); refreshControls(); }); }
  if (t.hasAttribute("data-clear-start")) { const st = state.start; state.start = null; saveState(); refreshControls(); return toast("Start removed", () => { state.start = st; saveState(); refreshControls(); }); }
  if (t.dataset.pick) return togglePick(t.dataset.pick);
  if (t.dataset.show) return showLocation(t.dataset.show);
  if (t.dataset.gotoScene) { e.preventDefault(); map?.closePopup(); return gotoScene(+t.dataset.gotoScene); }
  if (t.dataset.animatic) {
    const n = +t.dataset.animatic;
    return anim.shot?.n === n ? closeViewer() : openViewer(n, 0, true);
  }
  if (t.classList.contains("panel")) {
    const n = +t.closest(".shot").dataset.shot;
    return openViewer(n, +t.dataset.key, false);
  }
  if (t.dataset.v) {
    const s = anim.shot, i = keyAt(s, anim.t);
    if (t.dataset.v === "play") return anim.playing ? pauseAnim() : playAnim();
    if (t.dataset.v === "close") return closeViewer();
    pauseAnim();
    if (t.dataset.v === "next") return seek(s.keys[Math.min(i + 1, s.keys.length - 1)].t);
    if (t.dataset.v === "prev") return seek(s.keys[Math.max(anim.t > s.keys[i].t + 1e-3 ? i : i - 1, 0)].t);
  }
  if (t.classList.contains("chip")) return gotoScene(+t.dataset.scene);
  if (t.getAttribute("role") === "tab") return setTab(t.dataset.tab);
  if (t.dataset.mode) return setMode(t.dataset.mode);
  if (t.id === "shareBtn") return share();
  if (t.id === "clearBtn") {
    const prev = state.finals; state.finals = {}; saveState(); refreshControls();
    return toast("Picks cleared", () => { state.finals = prev; saveState(); refreshControls(); });
  }
});
document.addEventListener("change", e => {
  const n = +e.target.dataset.sceneToggle;
  if (!n) return;
  state.hidden = e.target.checked ? state.hidden.filter(x => x !== n) : [...state.hidden, n];
  saveState(); refreshControls();
});
darkMq.addEventListener("change", () => {
  if (!M) return;
  refreshControls();
  for (const c of $$(".chip")) c.style.setProperty("--c", ink(sceneOf(+c.dataset.scene)));
  for (const s of $$(".scene-kind")) s.style.setProperty("--c", ink(sceneOf(+s.closest(".scene").dataset.scene)));
  for (const s of $$(".cd-scene")) { const n = +$("[data-scene-toggle]", s).dataset.sceneToggle; s.style.setProperty("--c", ink(sceneOf(n))); }
});
document.addEventListener("visibilitychange", () => { if (document.hidden) pauseAnim(); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && anim.shot) closeViewer(); });
document.addEventListener("touchstart", () => {}, { passive: true }); // lets iOS Safari show :active on press

function boot() {
  loadState();
  $("#lock").hidden = true;
  $("#app").hidden = false;
  renderBoard();
  renderSheet();
  bindSheet();
  const tab = state.tab; state.tab = "board";
  if (tab === "course") setTab("course");
  else $("#board h2")?.focus({ preventScroll: true });
  cacheForOffline();
}
start();
