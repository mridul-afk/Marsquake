"use strict";

// ---------------------------------------------------------------------------
// MARSQUAKE interactive explorer front-end.
// The Python server (/api/simulate) is the single source of truth for the
// physics; this script only requests, draws and animates the results.
// ---------------------------------------------------------------------------

const CONTROLS = ["mw", "distance", "depth", "noise", "coda", "q",
                  "sta", "lta", "on", "off"];
// vintage-chart palette (ink on dark "mounted plate")
const COLORS = {
  p: "#6fb7d6", s: "#d98f3a", surf: "#9b7fc4",
  wave: "#e9dcbd", cf: "#d9693a", grid: "rgba(234,220,186,.12)",
  on: "#d9693a", off: "rgba(234,220,186,.5)", event: "rgba(216,178,94,.16)",
  playhead: "#f2e8d0", mars: "#b5471f", mantle: "#7a2a0d", crust: "#d98f5a",
  core: "#d8b25e", station: "#46b38a", ink: "#cdbd95",
};

const state = {
  data: null,
  playing: false,
  clock: 0,            // current playback time in record-seconds
  lastFrame: 0,
  playbackSeconds: 13, // real seconds to replay the whole record
  view: "globe",       // globe | interior | map
  zoom2d: { interior: 1, map: 1 },
};

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ---- Fetch / debounce -----------------------------------------------------
let debounceTimer = null;
function scheduleFetch() {
  $("status").textContent = "computing…";
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(fetchSim, 90);
}

function queryString() {
  const q = new URLSearchParams();
  q.set("mw", $("mw").value);
  q.set("distance", $("distance").value);
  q.set("depth", $("depth").value);
  q.set("noise", $("noise").value);
  q.set("coda", $("coda").value);
  q.set("q", $("q").value);
  q.set("sta", $("sta").value);
  q.set("lta", $("lta").value);
  q.set("on", $("on").value);
  q.set("off", $("off").value);
  if ($("bandpass").checked) { q.set("low", "0.3"); q.set("high", "5.0"); }
  return q.toString();
}

async function fetchSim() {
  try {
    const res = await fetch("/api/simulate?" + queryString());
    const data = await res.json();
    if (data.error) { $("status").textContent = "error: " + data.error; return; }
    state.data = data;
    updateReadouts(data);
    if (window.MarsGlobe && MarsGlobe.isReady()) MarsGlobe.setData(data);
    drawAll();
    $("status").textContent = "ready";
  } catch (err) {
    $("status").textContent = "offline";
  }
}

// ---- Readouts -------------------------------------------------------------
function fmtTime(s) {
  if (s == null) return "—";
  if (s < 60) return s.toFixed(1) + " s";
  const m = Math.floor(s / 60), r = s % 60;
  return `${m}m ${r.toFixed(0)}s`;
}
function fmtMoment(nm) {
  const e = Math.floor(Math.log10(nm));
  return (nm / Math.pow(10, e)).toFixed(2) + "×10" + supescript(e) + " N·m";
}
function supescript(n) {
  const map = { "-": "⁻", 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴",
                5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
  return String(n).split("").map((c) => map[c] ?? c).join("");
}

function updateReadouts(d) {
  const a = d.arrivals, tt = d.travel_times;
  $("r-p").textContent = fmtTime(a.P);
  $("r-s").textContent = fmtTime(a.S);
  $("r-sp").textContent = fmtTime(tt.S_minus_P_s);
  $("r-surf").textContent = fmtTime(a.surface);
  $("r-arc").textContent = Math.round(tt.arc_length_km).toLocaleString() + " km";
  $("r-m0").textContent = fmtMoment(d.seismic_moment_nm);
  $("r-peak").textContent = d.peak_amplitude.toFixed(3);
  $("r-snr").textContent = d.snr_db.toFixed(1) + " dB";
  $("r-events").textContent = d.events.length;
  $("r-dur").textContent = fmtTime(d.duration_s);
  updateMarsSub();

  const list = $("event-list");
  if (!d.events.length) {
    list.innerHTML = '<p class="muted">No candidates triggered at these settings.</p>';
  } else {
    list.innerHTML = d.events.map((e, i) => `
      <div class="evt">#${i + 1} &nbsp; start <b>${e.start_s.toFixed(1)}s</b>
      · dur ${e.duration_s.toFixed(1)}s · peak STA/LTA <b>${e.peak_sta_lta.toFixed(2)}</b></div>
    `).join("");
  }
}

// ---- Canvas sizing (crisp on HiDPI) --------------------------------------
function sizeCanvas(cv) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const ctx = cv.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

// ---- Seismogram -----------------------------------------------------------
function drawWave() {
  const cv = $("waveCanvas");
  const { ctx, w, h } = sizeCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const d = state.data;
  if (!d) return;

  const t = d.series.t, x = d.series.amplitude;
  const dur = d.duration_s;
  const pad = 36, top = 10, bot = h - 20;
  const midY = (top + bot) / 2;
  let amax = 1e-9;
  for (const v of x) amax = Math.max(amax, Math.abs(v));
  amax *= 1.1;

  const X = (tt) => pad + (tt / dur) * (w - pad - 10);
  const Y = (v) => midY - (v / amax) * (bot - top) / 2;

  // event shading
  ctx.fillStyle = COLORS.event;
  for (const e of d.events) ctx.fillRect(X(e.start_s), top, X(e.end_s) - X(e.start_s), bot - top);

  // zero line
  ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(pad, midY); ctx.lineTo(w - 10, midY); ctx.stroke();

  // waveform
  ctx.strokeStyle = COLORS.wave; ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < t.length; i++) {
    const px = X(t[i]), py = Y(x[i]);
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.stroke();

  // phase markers
  phaseMarker(ctx, X(d.arrivals.P), top, bot, COLORS.p, "P");
  phaseMarker(ctx, X(d.arrivals.S), top, bot, COLORS.s, "S");
  if (d.params.distance_deg >= 8)
    phaseMarker(ctx, X(d.arrivals.surface), top, bot, COLORS.surf, "surf");

  // playhead
  if (state.clock > 0) {
    const px = X(Math.min(state.clock, dur));
    ctx.strokeStyle = COLORS.playhead; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, bot); ctx.stroke();
  }
}

function phaseMarker(ctx, px, top, bot, color, label) {
  ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, bot); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = color; ctx.font = "11px Segoe UI";
  ctx.fillText(label, px + 3, top + 11);
}

// ---- STA/LTA panel --------------------------------------------------------
function drawCf() {
  const cv = $("cfCanvas");
  const { ctx, w, h } = sizeCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const d = state.data;
  if (!d) return;

  const t = d.series.t, cf = d.series.cf, dur = d.duration_s;
  const pad = 36, top = 10, bot = h - 20;
  let cmax = Math.max(d.config.on_threshold * 1.3, 1e-6);
  for (const v of cf) cmax = Math.max(cmax, v);
  cmax *= 1.05;

  const X = (tt) => pad + (tt / dur) * (w - pad - 10);
  const Y = (v) => bot - (v / cmax) * (bot - top);

  // event shading
  ctx.fillStyle = COLORS.event;
  for (const e of d.events) ctx.fillRect(X(e.start_s), top, X(e.end_s) - X(e.start_s), bot - top);

  // thresholds
  dashLine(ctx, pad, w - 10, Y(d.config.on_threshold), COLORS.on, "trigger");
  dashLine(ctx, pad, w - 10, Y(d.config.off_threshold), COLORS.off, "de-trigger");

  // cf curve
  ctx.strokeStyle = COLORS.cf; ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let i = 0; i < t.length; i++) {
    const px = X(t[i]), py = Y(cf[i]);
    i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
  }
  ctx.stroke();

  if (state.clock > 0) {
    const px = X(Math.min(state.clock, dur));
    ctx.strokeStyle = COLORS.playhead; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(px, top); ctx.lineTo(px, bot); ctx.stroke();
  }
}

function dashLine(ctx, x0, x1, y, color, label) {
  ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = color; ctx.font = "10px Segoe UI";
  ctx.fillText(label, x0 + 2, y - 3);
}

// ---- 2D perspective views (interior cross-section & map) -------------------
function phase(fracNum, fracDen) { return fracDen > 0 ? fracNum / fracDen : 0; }

function drawInterior(ctx, w, h, ts) {
  const d = state.data;
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2;
  const R = Math.min(w, h) * 0.40 * state.zoom2d.interior;
  const Rmars = d.mars_radius_km;

  // layered interior
  const body = ctx.createRadialGradient(cx - R * .3, cy - R * .3, R * .1, cx, cy, R);
  body.addColorStop(0, "#d1552a"); body.addColorStop(1, "#5e1c08");
  ctx.fillStyle = body; disc(ctx, cx, cy, R);
  ctx.fillStyle = "rgba(122,42,13,.45)"; disc(ctx, cx, cy, R * 0.86);   // mantle
  ctx.save(); ctx.shadowColor = COLORS.core; ctx.shadowBlur = 26;
  ctx.fillStyle = COLORS.core; ctx.globalAlpha = .9; disc(ctx, cx, cy, R * 0.52); ctx.restore();
  ctx.strokeStyle = "rgba(240,228,196,.28)"; ctx.lineWidth = 1;
  circle(ctx, cx, cy, R * 0.97); circle(ctx, cx, cy, R * 0.86); circle(ctx, cx, cy, R * 0.52);

  labelAt(ctx, cx, cy - R * 0.99, "crust", COLORS.crust);
  labelAt(ctx, cx, cy - R * 0.70, "mantle", "#e0a07a");
  labelAt(ctx, cx, cy - R * 0.40, "core", COLORS.core);

  // geometry: station at top, source rotated by epicentral distance, at depth
  const distRad = (d.params.distance_deg / 180) * Math.PI;
  const stA = -Math.PI / 2, srcA = stA + distRad;
  const depthFrac = 1 - d.params.depth_km / Rmars;
  const st = { x: cx + R * Math.cos(stA), y: cy + R * Math.sin(stA) };
  const sr = { x: cx + R * depthFrac * Math.cos(srcA), y: cy + R * depthFrac * Math.sin(srcA) };

  // ray path (bowed outward toward the surface) epicentre -> station
  const mx = (st.x + sr.x) / 2, my = (st.y + sr.y) / 2;
  const toC = { x: cx - mx, y: cy - my };
  const ctrl = { x: mx - toC.x * 0.35, y: my - toC.y * 0.35 };
  ctx.strokeStyle = "rgba(240,228,196,.55)"; ctx.lineWidth = 1.3; ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.moveTo(sr.x, sr.y); ctx.quadraticCurveTo(ctrl.x, ctrl.y, st.x, st.y); ctx.stroke();
  ctx.setLineDash([]);

  const since = state.clock - d.params.origin_time_s;
  if (since > 0) {
    // expanding wavefronts from the source, clipped to the planet
    const chord = Math.hypot(st.x - sr.x, st.y - sr.y);
    front(ctx, sr.x, sr.y, chord * clamp01(phase(since, d.travel_times.P_s)), COLORS.p, cx, cy, R);
    front(ctx, sr.x, sr.y, chord * clamp01(phase(since, d.travel_times.S_s)), COLORS.s, cx, cy, R);
    // pulses travelling along the ray
    rayPulse(ctx, sr, ctrl, st, clamp01(phase(since, d.travel_times.P_s)), COLORS.p);
    rayPulse(ctx, sr, ctrl, st, clamp01(phase(since, d.travel_times.S_s)), COLORS.s);
  }

  marker(ctx, sr.x, sr.y, 6, "#fff", "source", "#ffe6d6");
  marker(ctx, st.x, st.y, 6, COLORS.station, "InSight", COLORS.station);
  viewLegend(ctx);
}

function drawMap(ctx, w, h, ts) {
  const d = state.data;
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2;
  const R = Math.min(w, h) * 0.44 * state.zoom2d.map;   // == 180 degrees
  const degToPx = R / 180;

  // distance rings + azimuth spokes (station at centre)
  ctx.strokeStyle = "rgba(240,228,196,.16)"; ctx.lineWidth = 1;
  for (let a = 0; a < 360; a += 30) {
    const rad = a * Math.PI / 180;
    ctx.beginPath(); ctx.moveTo(cx, cy);
    ctx.lineTo(cx + R * Math.cos(rad), cy + R * Math.sin(rad)); ctx.stroke();
  }
  ctx.font = "10px 'Courier New', monospace";
  for (let deg = 30; deg <= 180; deg += 30) {
    const r = deg * degToPx;
    ctx.strokeStyle = "rgba(240,228,196,.22)"; ctx.setLineDash([3, 4]);
    circle(ctx, cx, cy, r); ctx.setLineDash([]);
    ctx.fillStyle = COLORS.ink; ctx.fillText(deg + "°", cx + 3, cy - r + 11);
  }

  // epicentre at a fixed azimuth, radius = epicentral distance
  const aEpi = -0.9;
  const epi = {
    x: cx + d.params.distance_deg * degToPx * Math.cos(aEpi),
    y: cy + d.params.distance_deg * degToPx * Math.sin(aEpi),
  };
  ctx.strokeStyle = "rgba(240,228,196,.45)"; ctx.lineWidth = 1.2; ctx.setLineDash([5, 4]);
  ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(epi.x, epi.y); ctx.stroke(); ctx.setLineDash([]);

  const since = state.clock - d.params.origin_time_s;
  if (since > 0) {
    // wavefronts centred on the epicentre; reach the station when radius = distance
    wave2d(ctx, epi.x, epi.y, d.params.distance_deg * clamp01(phase(since, d.travel_times.P_s)) * degToPx, COLORS.p, cx, cy, R);
    wave2d(ctx, epi.x, epi.y, d.params.distance_deg * clamp01(phase(since, d.travel_times.S_s)) * degToPx, COLORS.s, cx, cy, R);
  }

  marker(ctx, epi.x, epi.y, 6, COLORS.mars, "epicentre", "#f0b89a");
  marker(ctx, cx, cy, 6, COLORS.station, "InSight", COLORS.station);
  viewLegend(ctx);
}

// drawing helpers
function disc(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill(); }
function circle(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.stroke(); }
function labelAt(ctx, x, y, text, color) {
  ctx.fillStyle = color; ctx.font = "10px 'Courier New', monospace";
  ctx.textAlign = "center"; ctx.fillText(text, x, y); ctx.textAlign = "left";
}
function front(ctx, x, y, r, color, cx, cy, R) {
  if (r <= 0) return;
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.clip();
  ctx.strokeStyle = color; ctx.globalAlpha = .9; ctx.lineWidth = 2; circle(ctx, x, y, r);
  ctx.globalAlpha = .16; ctx.lineWidth = 7; circle(ctx, x, y, r); ctx.restore();
}
function wave2d(ctx, x, y, r, color, cx, cy, R) {
  if (r <= 0) return;
  ctx.save(); ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.clip();
  ctx.strokeStyle = color; ctx.globalAlpha = .9; ctx.lineWidth = 2; circle(ctx, x, y, r);
  ctx.globalAlpha = .14; ctx.lineWidth = 8; circle(ctx, x, y, r); ctx.restore();
}
function rayPulse(ctx, p0, pc, p1, t, color) {
  if (t <= 0 || t >= 1) return;
  const u = 1 - t;
  const x = u * u * p0.x + 2 * u * t * pc.x + t * t * p1.x;
  const y = u * u * p0.y + 2 * u * t * pc.y + t * t * p1.y;
  ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = 12;
  ctx.fillStyle = color; disc(ctx, x, y, 4); ctx.restore();
}
function marker(ctx, x, y, r, color, text, tcolor) {
  ctx.save(); ctx.shadowColor = color; ctx.shadowBlur = 14;
  ctx.fillStyle = color; disc(ctx, x, y, r); ctx.restore();
  ctx.fillStyle = tcolor; ctx.font = "11px 'Courier New', monospace";
  ctx.fillText(text, x + 9, y + 4);
}
function viewLegend(ctx) {
  const items = [["P", COLORS.p], ["S", COLORS.s]];
  let x = 12; const y = 16;
  ctx.font = "11px 'Courier New', monospace";
  for (const [lab, c] of items) {
    ctx.fillStyle = c; ctx.fillRect(x, y - 9, 11, 11);
    ctx.fillStyle = COLORS.ink; ctx.fillText(lab + " wave", x + 16, y);
    x += 70;
  }
}

function draw2dView(ts) {
  const cv = $("view2d");
  const { ctx, w, h } = sizeCanvas(cv);
  if (!state.data) { ctx.clearRect(0, 0, w, h); return; }
  if (state.view === "interior") drawInterior(ctx, w, h, ts);
  else drawMap(ctx, w, h, ts);
}

// ---- main render dispatch --------------------------------------------------
function drawAll() { drawWave(); drawCf(); }   // the always-on 2D panels

function renderView(ts) {
  if (state.view === "globe") {
    if (window.MarsGlobe && MarsGlobe.isReady())
      MarsGlobe.render(state.clock, state.playing, ts);
  } else {
    draw2dView(ts);
  }
}

function setView(v) {
  state.view = v;
  document.querySelectorAll(".view-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === v));
  $("marsCanvas").classList.toggle("hidden", v !== "globe");
  $("view2d").classList.toggle("hidden", v === "globe");
  updateMarsSub();
  if (v === "globe" && window.MarsGlobe && MarsGlobe.isReady()) MarsGlobe.resize();
}

function updateMarsSub() {
  const d = state.data;
  const base = {
    globe: "drag to rotate · scroll to zoom",
    interior: "cutaway · P/S ray paths",
    map: "top-down · distance rings",
  }[state.view];
  $("mars-sub").textContent =
    d ? `${base} · ${d.params.distance_deg}° · depth ${d.params.depth_km} km` : base;
}

function zoomView(factor) {
  if (state.view === "globe") {
    if (window.MarsGlobe) MarsGlobe.zoomBy(factor < 1 ? 0.85 : 1.18);
  } else {
    state.zoom2d[state.view] = clamp(state.zoom2d[state.view] * (factor < 1 ? 1.2 : 1 / 1.2), 0.6, 4);
  }
}

function resetView() {
  if (window.MarsGlobe) MarsGlobe.resetView();
  state.zoom2d.interior = 1; state.zoom2d.map = 1;
}

function frame(ts) {
  const dt = state.lastFrame ? (ts - state.lastFrame) / 1000 : 0;
  state.lastFrame = ts;

  if (state.playing && state.data) {
    const speed = state.data.duration_s / state.playbackSeconds;
    state.clock += dt * speed;
    if (state.clock >= state.data.duration_s) {
      state.clock = state.data.duration_s;
      stopPlay();
    }
  }
  if (state.data) drawAll();
  renderView(ts);
  requestAnimationFrame(frame);
}

function startPlay() {
  if (!state.data) return;
  if (state.clock >= state.data.duration_s) resetPlay();
  state.playing = true;
  $("playBtn").textContent = "⏸ Pause";
}
function stopPlay() { state.playing = false; $("playBtn").textContent = "▶ Play"; }
function resetPlay() {
  state.clock = 0;
  stopPlay(); if (state.data) drawAll();
}

// ---- CSV download ---------------------------------------------------------
function downloadCsv() {
  const url = "/api/waveform.csv?" + queryString();
  const a = document.createElement("a");
  a.href = url; a.download = "marsquake_synthetic.csv";
  document.body.appendChild(a); a.click(); a.remove();
}

// ---- Wire up --------------------------------------------------------------
function bindControls() {
  CONTROLS.forEach((id) => {
    const el = $(id);
    const label = $(id + "-val");
    const sync = () => { if (label) label.textContent = el.value; };
    sync();
    el.addEventListener("input", () => { sync(); scheduleFetch(); });
  });
  $("bandpass").addEventListener("change", scheduleFetch);
  $("playBtn").addEventListener("click", () => state.playing ? stopPlay() : startPlay());
  $("resetBtn").addEventListener("click", resetPlay);
  $("csvBtn").addEventListener("click", downloadCsv);

  // view switcher
  document.querySelectorAll(".view-btn").forEach((b) =>
    b.addEventListener("click", () => setView(b.dataset.view)));

  // zoom controls (buttons + wheel over the 2D views)
  $("zoomIn").addEventListener("click", () => zoomView(0.8));
  $("zoomOut").addEventListener("click", () => zoomView(1.25));
  $("zoomReset").addEventListener("click", resetView);
  $("view2d").addEventListener("wheel", (e) => {
    if (state.view === "globe") return;
    e.preventDefault();
    const v = state.view;
    state.zoom2d[v] = clamp(state.zoom2d[v] * (e.deltaY > 0 ? 1 / 1.12 : 1.12), 0.6, 4);
  }, { passive: false });

  window.addEventListener("resize", () => {
    if (state.data) drawAll();
    if (window.MarsGlobe && MarsGlobe.isReady()) MarsGlobe.resize();
  });
}

// Initialise the 3D globe (gracefully degrades if WebGL/Three.js is missing).
function initGlobe() {
  try {
    if (window.MarsGlobe) MarsGlobe.init($("marsCanvas"));
  } catch (e) {
    console.warn("3D globe unavailable:", e);
  }
}

bindControls();
initGlobe();
fetchSim();
requestAnimationFrame(frame);
