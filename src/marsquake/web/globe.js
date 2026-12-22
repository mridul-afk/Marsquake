"use strict";

/* 3D Mars globe for the marsquake explorer, built on vendored Three.js (r128).
 * The scene is purely a visualisation of values the Python server computed:
 * the epicentre sits at the requested epicentral distance from the InSight
 * station, and the P / S wavefront rings expand so they reach the station
 * exactly at the computed P / S travel times. */

const MarsGlobe = (function () {
  const R = 1.6;                 // Mars radius in scene units
  const WAVE_SEG = 128;          // segments per wavefront ring
  const CAM_DEFAULT = 5.2, CAM_MIN = 3.0, CAM_MAX = 9.5;
  let camDist = CAM_DEFAULT;

  let renderer, scene, camera, globeGroup, mars, clouds;
  let starField, sun;
  let stationVec, epiVec, ringBasis;   // geometry for the current event
  let pWave, sWave, surfDot, pathLine, epiMarker, stationMarker, epiPulse;
  let data = null;
  let ready = false;

  // pointer-drag rotation
  const rot = { x: 0.35, y: 0.0, autoY: 0.0015, dragging: false, lx: 0, ly: 0, vx: 0 };

  // --- small helpers -------------------------------------------------------
  const V = (x, y, z) => new THREE.Vector3(x, y, z);

  function latLonToVec(latDeg, lonDeg, r = 1) {
    const lat = THREE.MathUtils.degToRad(latDeg);
    const lon = THREE.MathUtils.degToRad(lonDeg);
    return V(r * Math.cos(lat) * Math.cos(lon),
             r * Math.sin(lat),
             r * Math.cos(lat) * Math.sin(lon));
  }

  // rotate unit vector v around unit axis k by angle a (Rodrigues)
  function rotateAround(v, k, a) {
    const c = Math.cos(a), s = Math.sin(a);
    const kxv = new THREE.Vector3().crossVectors(k, v);
    const kdv = k.dot(v);
    return v.clone().multiplyScalar(c)
      .add(kxv.multiplyScalar(s))
      .add(k.clone().multiplyScalar(kdv * (1 - c)));
  }

  // --- procedural Mars texture --------------------------------------------
  function makeMarsTexture() {
    const c = document.createElement("canvas");
    c.width = 1024; c.height = 512;
    const g = c.getContext("2d");
    // base latitude gradient (poles lighter/dusty, equator deep rust)
    const grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0.0, "#d9c7b0");
    grad.addColorStop(0.12, "#b5602f");
    grad.addColorStop(0.5, "#8c2f10");
    grad.addColorStop(0.88, "#b5602f");
    grad.addColorStop(1.0, "#e0d2bd");
    g.fillStyle = grad; g.fillRect(0, 0, 1024, 512);

    // dusty patches + dark maria
    for (let i = 0; i < 900; i++) {
      const x = Math.random() * 1024, y = Math.random() * 512;
      const r = 6 + Math.random() * 60;
      const dark = Math.random() < 0.5;
      const rg = g.createRadialGradient(x, y, 0, x, y, r);
      const col = dark ? "90,33,12" : "214,140,86";
      rg.addColorStop(0, `rgba(${col},${0.08 + Math.random() * 0.22})`);
      rg.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = rg;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    }
    // craters (ring + shadow)
    for (let i = 0; i < 260; i++) {
      const x = Math.random() * 1024, y = 40 + Math.random() * 432;
      const r = 2 + Math.random() * 12;
      g.strokeStyle = "rgba(60,20,8,0.5)"; g.lineWidth = 1;
      g.beginPath(); g.arc(x, y, r, 0, 7); g.stroke();
      g.fillStyle = "rgba(255,210,180,0.06)";
      g.beginPath(); g.arc(x - r * 0.2, y - r * 0.2, r * 0.8, 0, 7); g.fill();
    }
    // Valles-Marineris-like gash + polar caps
    g.strokeStyle = "rgba(50,16,6,0.55)"; g.lineWidth = 6;
    g.beginPath(); g.moveTo(300, 250);
    g.bezierCurveTo(430, 235, 560, 268, 700, 248); g.stroke();
    g.fillStyle = "rgba(245,240,235,0.85)";
    g.fillRect(0, 0, 1024, 16); g.fillRect(0, 496, 1024, 16);

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    return tex;
  }

  function makeStars() {
    const n = 1800;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      // uniform random direction on a sphere (no dependency on newer THREE APIs)
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const r = 30 + Math.random() * 45;
      pos[i * 3] = r * s * Math.cos(th);
      pos[i * 3 + 1] = r * s * Math.sin(th);
      pos[i * 3 + 2] = r * u;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color: 0xbfd4ff, size: 0.2, sizeAttenuation: true });
    return new THREE.Points(geo, mat);
  }

  function glowSprite(color, size) {
    const c = document.createElement("canvas"); c.width = c.height = 64;
    const g = c.getContext("2d");
    const rg = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    rg.addColorStop(0, color); rg.addColorStop(0.3, color);
    rg.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = rg; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    spr.scale.set(size, size, size);
    return spr;
  }

  // --- init ----------------------------------------------------------------
  function init(canvas) {
    if (typeof THREE === "undefined") return false;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(42, 1, 0.1, 200);
    camera.position.set(0, 0, camDist);

    starField = makeStars();
    scene.add(starField);

    globeGroup = new THREE.Group();
    scene.add(globeGroup);

    mars = new THREE.Mesh(
      new THREE.SphereGeometry(R, 96, 96),
      new THREE.MeshStandardMaterial({ map: makeMarsTexture(), roughness: 1.0, metalness: 0.0 })
    );
    globeGroup.add(mars);

    // thin atmosphere halo
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(R * 1.06, 48, 48),
      new THREE.MeshBasicMaterial({ color: 0xff7a4a, transparent: true, opacity: 0.12, side: THREE.BackSide })
    );
    globeGroup.add(halo);

    // lights: sun + soft fill
    sun = new THREE.DirectionalLight(0xfff1e6, 1.5);
    sun.position.set(5, 2, 4);
    scene.add(sun);
    scene.add(new THREE.AmbientLight(0x442b33, 0.9));

    // markers (added to globeGroup so they rotate with Mars)
    stationMarker = glowSprite("rgba(70,227,155,1)", 0.5);
    epiMarker = glowSprite("rgba(255,255,255,1)", 0.42);
    epiPulse = glowSprite("rgba(255,107,74,1)", 0.5);
    globeGroup.add(stationMarker, epiMarker, epiPulse);

    pWave = makeRing(0x4fd1ff);
    sWave = makeRing(0xffb347);
    surfDot = glowSprite("rgba(199,125,255,1)", 0.34);
    globeGroup.add(pWave, sWave, surfDot);

    pathLine = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([V(0, 0, 0), V(0, 0, 0)]),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35 })
    );
    globeGroup.add(pathLine);

    bindPointer(canvas);
    ready = true;
    resize();
    return true;
  }

  function makeRing(color) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array((WAVE_SEG + 1) * 3), 3));
    const line = new THREE.LineLoop(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 }));
    line.visible = false;
    return line;
  }

  // --- data: rebuild epicentre / station / path ----------------------------
  function setData(d) {
    data = d;
    if (!ready) return;

    // station fixed near InSight's latitude; epicentre a great-circle distance away
    stationVec = latLonToVec(5, 150, 1).normalize();
    const north = V(0, 1, 0);
    const axis = new THREE.Vector3().crossVectors(stationVec, north).normalize();
    const distRad = THREE.MathUtils.degToRad(d.params.distance_deg);
    epiVec = rotateAround(stationVec, axis, distRad).normalize();

    // local basis at the epicentre: u points along the great circle toward station
    const u = new THREE.Vector3().crossVectors(axis, epiVec).normalize();
    const v = new THREE.Vector3().crossVectors(epiVec, u).normalize();
    // orient u so the station is at ring-angle 0
    if (u.dot(new THREE.Vector3().subVectors(stationVec, epiVec)) < 0) u.negate();
    ringBasis = { u, v, axis };

    stationMarker.position.copy(stationVec.clone().multiplyScalar(R * 1.01));
    epiMarker.position.copy(epiVec.clone().multiplyScalar(R * 1.01));
    epiPulse.position.copy(epiMarker.position);

    // great-circle path epicentre -> station (short arc)
    const pts = [];
    for (let i = 0; i <= 64; i++) {
      pts.push(rotateAround(epiVec, axis.clone().negate(), distRad * (i / 64)).multiplyScalar(R * 1.012));
    }
    pathLine.geometry.setFromPoints(pts);
    pathLine.geometry.attributes.position.needsUpdate = true;

    // bring the epicentre toward the viewer
    rot.y = -Math.atan2(epiVec.z, epiVec.x) - Math.PI / 2;
  }

  // place a wavefront ring at angular radius alpha (radians) from the epicentre
  function updateRing(ring, alpha) {
    if (!epiVec || alpha <= 0 || alpha > Math.PI) { ring.visible = false; return; }
    const pos = ring.geometry.attributes.position.array;
    const ca = Math.cos(alpha), sa = Math.sin(alpha);
    for (let i = 0; i <= WAVE_SEG; i++) {
      const th = (i / WAVE_SEG) * Math.PI * 2;
      const dir = ringBasis.u.clone().multiplyScalar(Math.cos(th) * sa)
        .add(ringBasis.v.clone().multiplyScalar(Math.sin(th) * sa))
        .add(epiVec.clone().multiplyScalar(ca));
      dir.multiplyScalar(R * 1.014);
      pos[i * 3] = dir.x; pos[i * 3 + 1] = dir.y; pos[i * 3 + 2] = dir.z;
    }
    ring.geometry.attributes.position.needsUpdate = true;
    ring.visible = true;
  }

  // --- per-frame render ----------------------------------------------------
  function render(clock, playing, tsMs) {
    if (!ready || !data) return;

    // keep the drawing buffer matched to the element (handles late layout)
    const cv = renderer.domElement;
    if (cv.width !== Math.round(cv.clientWidth * renderer.getPixelRatio()) ||
        cv.height !== Math.round(cv.clientHeight * renderer.getPixelRatio())) {
      resize();
    }

    // rotation (auto + inertia/drag) and zoom
    if (!rot.dragging) { rot.y += rot.autoY + rot.vx; rot.vx *= 0.92; }
    globeGroup.rotation.y = rot.y;
    globeGroup.rotation.x = rot.x;
    starField.rotation.y += 0.0002;
    camera.position.z += (camDist - camera.position.z) * 0.18;  // smooth dolly

    const origin = data.params.origin_time_s;
    const since = (clock || 0) - origin;
    const distRad = THREE.MathUtils.degToRad(data.params.distance_deg);

    if (since > 0 && (clock > 0)) {
      updateRing(pWave, distRad * Math.min(since / data.travel_times.P_s, 1.4));
      updateRing(sWave, distRad * Math.min(since / data.travel_times.S_s, 1.4));
      if (data.params.distance_deg >= 8) {
        const f = Math.min(since / data.travel_times.surface_s, 1);
        // rotate epicentre toward the station along the same great circle as the path
        const p = rotateAround(epiVec, ringBasis.axis.clone().negate(), distRad * f);
        surfDot.position.copy(p.multiplyScalar(R * 1.02));
        surfDot.visible = true;
      } else surfDot.visible = false;
    } else {
      pWave.visible = sWave.visible = surfDot.visible = false;
    }

    // epicentre pulse
    const t = (tsMs || 0) / 1000;
    const s = 0.42 + 0.14 * (0.5 + 0.5 * Math.sin(t * 4));
    epiPulse.scale.set(s, s, s);

    renderer.render(scene, camera);
  }

  // --- interaction + resize ------------------------------------------------
  function bindPointer(canvas) {
    const down = (e) => { rot.dragging = true; rot.lx = e.clientX; rot.ly = e.clientY; };
    const move = (e) => {
      if (!rot.dragging) return;
      const dx = (e.clientX - rot.lx) * 0.006, dy = (e.clientY - rot.ly) * 0.006;
      rot.y += dx; rot.x = Math.max(-1.2, Math.min(1.2, rot.x + dy));
      rot.vx = dx * 0.25; rot.lx = e.clientX; rot.ly = e.clientY;
    };
    const up = () => { rot.dragging = false; };
    canvas.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      zoomBy(e.deltaY > 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function zoomBy(factor) { camDist = clamp(camDist * factor, CAM_MIN, CAM_MAX); }
  function resetView() { camDist = CAM_DEFAULT; rot.x = 0.35; rot.vx = 0; }

  function resize() {
    if (!ready) return;
    const canvas = renderer.domElement;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w === 0 || h === 0) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  return { init, setData, render, resize, zoomBy, resetView, isReady: () => ready };
})();

window.MarsGlobe = MarsGlobe;
