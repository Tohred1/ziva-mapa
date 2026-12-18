/* =====================================================================
   ŽIVÁ MAPA – 3D svět (three.js uvnitř mapy)
   Od přiblížení 15 výš: domy se střechami, stromy, 3D vozidla a scénky.
   Pod tím zůstává plochá kreslená mapa.
   Souřadnice: metry, x = východ, y = sever, z = nahoru (nadmořská výška).
   ===================================================================== */
import * as THREE from 'https://unpkg.com/three@0.170.0/build/three.module.min.js';

const MIN_Z = 15;                        // od tohoto přiblížení je svět 3D
const CELL_X = 0.006, CELL_Y = 0.004;    // buňka zhruba 430 × 445 m
const KEEP_M = 2600;                     // buňky dál než tohle se zahodí

/* ---------- pomůcky ---------- */
const merc = (lng, lat) => { const s = Math.sin(lat * Math.PI / 180); return [(lng + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)]; };
const mPerUnit = lat => 1 / (40075016.686 * Math.cos(lat * Math.PI / 180));        // mercator jednotek na metr
function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619); return h >>> 0; }
function rng(seed) { let h = seed >>> 0 || 1; return () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; return ((h >>> 0) % 100000) / 100000; }; }
function elev(p) { try { const e = map.queryTerrainElevation(p); return e === null || e === undefined || isNaN(e) ? null : e; } catch (e) { return null; } }
/* výška pro vozidla: dotaz na terén je drahý, proto si ji pamatujeme po ~8 m políčkách */
let elevCache = new Map(), elevOld = new Map(), elevBudget = 40;
function elevNode(i, j) {
  const k = i * 100000 + j;
  let e = elevCache.get(k);
  if (e === undefined) {
    /* na snímek jen omezený počet dotazů; jinak vezmeme starší známou výšku */
    const o = elevOld.get(k); if (o !== undefined && elevBudget <= 0) return o;
    elevBudget--; e = elev([i / 9000, j / 13000]); if (e === null) return o === undefined ? null : o;
    if (elevCache.size > 40000) elevCache.clear(); elevCache.set(k, e);
  }
  return e;
}
/* plynulá výška: mezi uzly mřížky dopočítáme, aby auta neposkakovala */
function elevFast(p) {
  const fx = p[0] * 9000, fy = p[1] * 13000, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
  const a = elevNode(i, j), b = elevNode(i + 1, j), c = elevNode(i, j + 1), d = elevNode(i + 1, j + 1);
  if (a === null || b === null || c === null || d === null) return elev(p) || 0;
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}
/* výšková mřížka pro jednu buňku (každých ~35 m), mezi body dopočítáme */
function* elevGrid(west, south) {
  const nx = 12, ny = 12, g = new Float32Array((nx + 1) * (ny + 1));
  for (let j = 0; j <= ny; j++) { if (j % 3 === 2) yield; for (let i = 0; i <= nx; i++) { const e = elev([west + CELL_X * i / nx, south + CELL_Y * j / ny]); if (e === null) return null; g[j * (nx + 1) + i] = e; } }
  return (p) => {
    const fx = Math.min(nx - 1e-6, Math.max(0, (p[0] - west) / CELL_X * nx)), fy = Math.min(ny - 1e-6, Math.max(0, (p[1] - south) / CELL_Y * ny));
    const i = fx | 0, j = fy | 0, u = fx - i, v = fy - j, r = nx + 1;
    const a = g[j * r + i], b = g[j * r + i + 1], c = g[(j + 1) * r + i], d = g[(j + 1) * r + i + 1];
    const e = (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
    return e;
  };
}
const col = c => new THREE.Color(c);

/* ---------- scéna ---------- */
const W = { ready: false, origin: null, s: 1, cells: new Map(), lifts: new Map(), season: null, frame: 0 };
let renderer, scene, root, camera, sun, hemi;

const layer = {
  id: 'world3d', type: 'custom', renderingMode: '3d',
  onAdd(m, gl) {
    renderer = new THREE.WebGLRenderer({ canvas: m.getCanvas(), context: gl, antialias: true });
    renderer.autoClear = false;
    scene = new THREE.Scene(); camera = new THREE.Camera();
    root = new THREE.Group(); scene.add(root);
    hemi = new THREE.HemisphereLight(0xffffff, 0xd8d2c0, 1.5); scene.add(hemi);
    sun = new THREE.DirectionalLight(0xfff4e0, 1.5); sun.position.set(-0.6, -0.5, 1); scene.add(sun);
    buildModels();
    W.ready = true;
  },
  render(gl, args) {
    if (!W.ready || !W.on || map.getZoom() < MIN_Z) return;
    const c = map.getCenter();
    if (!W.origin || Math.abs(c.lng - W.origin.lng) > 0.03 || Math.abs(c.lat - W.origin.lat) > 0.02) setOrigin(c);
    /* v noci svítí okna */
    const n = window.__fx ? window.__fx.night : 0;
    if (n !== W.night) { W.night = n; hemi.intensity = 1.5 - n * 0.5; sun.intensity = 1.5 * (1 - n * 0.8); if (matWall) matWall.emissiveIntensity = n * 1.4; for (const m of GLOW) m.emissiveIntensity = n * 2.5; }
    const tf = performance.now(); frameUpdate(); const dtf = performance.now() - tf; W.tFrame = (W.tFrame || 0) * 0.95 + dtf * 0.05; (W.tLog = W.tLog || []).push(Math.round(dtf)); if (W.tLog.length > 600) W.tLog.shift();
    const m = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix);
    const o = new THREE.Matrix4().makeTranslation(W.ox, W.oy, 0).scale(new THREE.Vector3(W.s, -W.s, W.s));   // sever nahoru
    camera.projectionMatrix = m.multiply(o);
    renderer.resetState();
    renderer.render(scene, camera);
    map.triggerRepaint();            // vozidla se hýbou pořád, mapa se musí kreslit každý snímek
  }
};
function setOrigin(c) {
  const [x, y] = merc(c.lng, c.lat);
  W.origin = { lng: c.lng, lat: c.lat }; W.ox = x; W.oy = y; W.s = mPerUnit(c.lat);
  for (const cell of W.cells.values()) placeCell(cell);
  for (const L of W.lifts.values()) placeAnchor(L.group, L.ax, L.ay);
  for (const sp of SPECIAL) if (sp.obj) placeAnchor(sp.obj.m, sp.obj.ax, sp.obj.ay);
}
/* poloha bodu v metrech vůči počátku scény */
function local(p) { const [x, y] = merc(p[0], p[1]); return [(x - W.ox) / W.s, -(y - W.oy) / W.s]; }
function placeAnchor(obj, ax, ay) { obj.position.set((ax - W.ox) / W.s, -(ay - W.oy) / W.s, 0); }
function placeCell(cell) { for (const o of cell.objs) placeAnchor(o, cell.ax, cell.ay); }

/* ---------- textura oken ---------- */
function litTexture() {
  /* 5 × 5 oken, jen některá rozsvícená */
  const N = 5, c = document.createElement('canvas'); c.width = c.height = 64 * N; const g = c.getContext('2d'), R = rng(7);
  g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (R() < 0.45) {
    const x = i * 64, y = j * 64; g.fillStyle = R() < 0.7 ? '#ffcf6b' : '#ffe9b0';
    g.fillRect(x + 24, y + 20, 7, 10); g.fillRect(x + 33, y + 20, 7, 10); g.globalAlpha = 0.7; g.fillRect(x + 24, y + 32, 16, 10); g.globalAlpha = 1;
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1 / N, 1 / N); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function windowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#e9e4da'; g.fillRect(0, 60, 64, 4);
  g.fillStyle = '#6f8fb4'; g.fillRect(22, 18, 20, 26);
  g.fillStyle = '#a9c8e6'; g.fillRect(24, 20, 7, 10); g.fillRect(33, 20, 7, 10);
  g.fillStyle = '#ddd5c6'; g.fillRect(20, 44, 24, 3);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.LinearFilter;
  return t;
}

/* =====================================================================
   DOMY
   ===================================================================== */
const WALLS = ['#f3e6cc', '#efe0c0', '#f6efe1', '#e9d3b0', '#f2dcc9', '#e3e6e8', '#f4e8b8', '#dfe8d6'];
const PANEL = ['#e7e3da', '#dfe2e6', '#ece6d6', '#e6d9c4'];
const ROOFS = ['#c4553b', '#b5482f', '#d06a43', '#8e3b2b', '#6b4b3a', '#5b6270', '#a9472f'];
let matWall, matRoof;

function polysOf(f) {
  const g = f.geometry; if (!g) return [];
  const list = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  return list.filter(q => q[0] && q[0].length >= 4);
}
function ringOf(f) { const l = polysOf(f); return l.length ? l[0][0] : null; }
function area2(pts) { let a = 0; for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j][0] - pts[i][0]) * (pts[j][1] + pts[i][1]); return a / 2; }
/* nejmenší otočený obdélník kolem půdorysu */
function obb(pts) {
  let best = null;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], ang = Math.atan2(b[1] - a[1], b[0] - a[0]), ux = Math.cos(ang), uy = Math.sin(ang);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of pts) { const u = p[0] * ux + p[1] * uy, v = -p[0] * uy + p[1] * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    const A = (u1 - u0) * (v1 - v0);
    if (!best || A < best.A) best = { A, ux, uy, u0, u1, v0, v1 };
  }
  let { ux, uy, u0, u1, v0, v1 } = best;
  const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
  let L = u1 - u0, Wd = v1 - v0;
  if (Wd > L) { [L, Wd] = [Wd, L]; [ux, uy] = [-uy, ux]; }      // u = delší strana
  const cx = cu * best.ux - cv * best.uy, cy = cu * best.uy + cv * best.ux;
  return { cx, cy, ux, uy, L, W: Wd, A: best.A };
}
class Geo {                       // jednoduchý sběrač trojúhelníků
  constructor(uv) { this.p = []; this.c = []; this.uv = uv ? [] : null; }
  tri(a, b, c, color, ua, ub, uc) {
    this.p.push(...a, ...b, ...c); for (let i = 0; i < 3; i++) this.c.push(color.r, color.g, color.b);
    if (this.uv) this.uv.push(...(ua || [0.05, 0.05]), ...(ub || [0.05, 0.05]), ...(uc || [0.05, 0.05]));
  }
  quad(a, b, c, d, color, uvs) { this.tri(a, b, c, color, uvs && uvs[0], uvs && uvs[1], uvs && uvs[2]); this.tri(a, c, d, color, uvs && uvs[0], uvs && uvs[2], uvs && uvs[3]); }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    if (this.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.computeVertexNormals(); return g;
  }
}
function wallRing(walls, pts, zb, ze, wallC) {
  let acc = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const u0 = acc / 3.2, u1 = (acc + len) / 3.2, vb = 0, vt = (ze - zb) / 3; acc += len;
    walls.quad([a[0], a[1], zb], [b[0], b[1], zb], [b[0], b[1], ze], [a[0], a[1], ze], wallC, [[u0, vb], [u1, vb], [u1, vt], [u0, vt]]);
  }
}
/* ---------- věže, cimbuří, špičky ---------- */
const STONE = ['#e6dcc6', '#ddd0b4', '#efe6d2', '#d8cdb8'], CHURCH = ['#f6f1e6', '#f3ead2', '#efe4cc', '#f1e3c4'];
const CASTLE_ROOF = ['#7a3b2e', '#8e3b2b', '#5b4a42', '#6e3a30'], CHURCH_ROOF = ['#8e3b2b', '#5f6b73', '#6b4b3a'], SPIRE = ['#5f9e8a', '#3b3f48', '#4f8f7d', '#7a3b2e'];
function ngon(cx, cy, r, n, rot = 0) { const out = []; for (let i = 0; i < n; i++) { const a = rot + i / n * Math.PI * 2; out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } return out; }
function capFlat(roofs, ring, z, c) { for (let i = 1; i < ring.length - 1; i++) roofs.tri([ring[0][0], ring[0][1], z], [ring[i][0], ring[i][1], z], [ring[i + 1][0], ring[i + 1][1], z], c); }
function capCone(roofs, ring, z, tip, c, ov = 0) {
  let cx = 0, cy = 0; for (const p of ring) { cx += p[0]; cy += p[1]; } cx /= ring.length; cy /= ring.length;
  const e = ring.map(p => [p[0] + (p[0] - cx) * ov, p[1] + (p[1] - cy) * ov]);
  for (let i = 0; i < e.length; i++) { const a = e[i], b = e[(i + 1) % e.length]; roofs.tri([a[0], a[1], z], [b[0], b[1], z], [cx, cy, tip], c); }
}
function tower(walls, roofs, ring, zb, ze, wallC, top, topC) {
  wallRing(walls, ring, zb, ze, wallC);
  if (top === 'flat') { capFlat(roofs, ring, ze, wallC); return; }
  if (top === 'onion') {                                   // cibulka: kulatá báň a špička
    let cx = 0, cy = 0; for (const p of ring) { cx += p[0]; cy += p[1]; } cx /= ring.length; cy /= ring.length;
    const r = Math.hypot(ring[0][0] - cx, ring[0][1] - cy), prof = [[0.9, 0], [1.25, 0.35], [1.1, 0.8], [0.55, 1.2], [0.12, 1.55], [0.12, 2.1], [0, 2.9]];
    let prev = ngon(cx, cy, r * prof[0][0], 8), pz = ze;
    capFlat(roofs, ring, ze, topC);
    for (let k = 1; k < prof.length; k++) {
      const z = ze + prof[k][1] * r * 1.6, cur = prof[k][0] > 0 ? ngon(cx, cy, r * prof[k][0], 8) : null;
      for (let i = 0; i < 8; i++) { const a = prev[i], b = prev[(i + 1) % 8]; if (cur) roofs.quad([a[0], a[1], pz], [b[0], b[1], pz], [cur[(i + 1) % 8][0], cur[(i + 1) % 8][1], z], [cur[i][0], cur[i][1], z], topC); else roofs.tri([a[0], a[1], pz], [b[0], b[1], pz], [cx, cy, z], topC); }
      prev = cur; pz = z;
    }
    return;
  }
  capCone(roofs, ring, ze, ze + top, topC, 0.12);
}
/* cimbuří: zuby po obvodu ploché střechy */
function merlons(walls, pts, ze, c) {
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 2) continue;
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, nx = -uy * 0.6, ny = ux * 0.6;
    for (let d = 0.6; d < len - 0.6; d += 2.4) {
      const p0 = [a[0] + ux * d, a[1] + uy * d], p1 = [a[0] + ux * (d + 1.2), a[1] + uy * (d + 1.2)];
      const q = [p0, p1, [p1[0] + nx, p1[1] + ny], [p0[0] + nx, p0[1] + ny]];
      wallRing(walls, q, ze, ze + 1.3, c); capFlat(walls, q, ze + 1.3, c);
    }
  }
}
const FLAT_OLD = ['#c46a4a', '#b85c3e', '#a8573f', '#cf7a52', '#8f5a45'];
function addHouse(walls, roofs, rings, z0, minH, h, key, winter, style) {
  const R = rng(hash(key)), pts = rings[0].slice(0, -1);
  if (area2(pts) < 0) pts.reverse();                       // proti směru hodinových ručiček
  const A = Math.abs(area2(pts)); if (A < 12) return;
  const holes = rings.slice(1).map(r => { const q = r.slice(0, -1); if (area2(q) > 0) q.reverse(); return q; }).filter(q => q.length >= 3);
  const kind = style && style.kind, pickC = a => col(a[(R() * a.length) | 0]);
  if (kind === 'castle' || kind === 'church') h = Math.max(h, kind === 'castle' ? 9 : 10);
  if (holes.length || minH > 2) {                          // dvorky nebo patra nad zemí: plochá střecha
    const tall = h > 22, wallC = kind === 'castle' ? pickC(STONE) : kind === 'church' ? pickC(CHURCH) : col((tall ? PANEL : WALLS)[(R() * (tall ? PANEL : WALLS).length) | 0]);
    const zb = minH > 2 ? z0 + minH : z0 - 3, ze = z0 + Math.max(3, h);
    wallRing(walls, pts, zb, ze, wallC); for (const q of holes) wallRing(walls, q, zb, ze, wallC);
    const flat = col(winter ? '#eef2f6' : tall ? '#9aa1aa' : FLAT_OLD[(R() * FLAT_OLD.length) | 0]);
    const all = pts.concat(...holes), idx = THREE.ShapeUtils.triangulateShape(pts.map(p => new THREE.Vector2(p[0], p[1])), holes.map(q => q.map(p => new THREE.Vector2(p[0], p[1]))));
    for (const [i, j, k] of idx) roofs.tri([all[i][0], all[i][1], ze], [all[j][0], all[j][1], ze], [all[k][0], all[k][1], ze], flat);
    if (kind === 'castle') { merlons(walls, pts, ze, wallC); if (style.keep) keepTower(walls, roofs, obb(pts), ze, z0, wallC, R, winter); }
    return;
  }
  const box = obb(pts), rect = A / Math.max(1, box.L * box.W);
  const tall = h > 18;
  const wallC = kind === 'castle' ? pickC(STONE) : kind === 'church' ? pickC(CHURCH) : col((tall ? PANEL : WALLS)[(R() * (tall ? PANEL : WALLS).length) | 0]);
  let roofC = col(kind === 'castle' ? CASTLE_ROOF[(R() * 4) | 0] : kind === 'church' ? CHURCH_ROOF[(R() * 3) | 0] : ROOFS[(R() * ROOFS.length) | 0]);
  if (winter) roofC = col('#f4f7fb');
  const pitched = kind ? rect > 0.7 && box.W < 30 && pts.length <= 24 : !tall && rect > 0.78 && box.W < 17 && pts.length <= 14 && A < 900;
  const roofH = !pitched ? 0 : kind ? Math.min(16, box.W * 0.55) : Math.min(6, Math.max(1.8, box.W * (0.38 + R() * 0.15)));
  const eave = pitched ? (kind ? Math.max(h * 0.75, h - roofH * 0.3) : Math.max(2.8, h - roofH * 0.6)) : Math.max(3, h);
  const zb = z0 - 3, ze = z0 + eave;
  /* stěny s okny */
  wallRing(walls, pts, zb, ze, wallC);
  if (!pitched) {                                           // plochá střecha s atikou
    const flat = col(winter ? '#eef2f6' : tall ? '#9aa1aa' : FLAT_OLD[(R() * FLAT_OLD.length) | 0]), idx = THREE.ShapeUtils.triangulateShape(pts.map(p => new THREE.Vector2(p[0], p[1])), []);
    for (const [i, j, k] of idx) roofs.tri([pts[i][0], pts[i][1], ze], [pts[j][0], pts[j][1], ze], [pts[k][0], pts[k][1], ze], flat);
    if (kind === 'castle') { merlons(walls, pts, ze, wallC); if (style.keep) keepTower(walls, roofs, box, ze, z0, wallC, R, winter); }
    if (kind === 'church') churchTower(walls, roofs, box, ze, 0, z0, wallC, R);
    return;
  }
  const { cx, cy, ux, uy, L, W: Wd } = box, vx = -uy, vy = ux, o = 0.45, hl = L / 2, hw = Wd / 2;
  const P = (u, v, z) => [cx + ux * u + vx * v, cy + uy * u + vy * v, z];
  const zr = ze + roofH, zo = ze - o * roofH / hw;
  const hip = !kind && Wd / L > 0.72 && R() < 0.6;
  if (!hip) {                                               // sedlová střecha
    roofs.quad(P(-hl - o, -hw - o, zo), P(hl + o, -hw - o, zo), P(hl + o, 0, zr), P(-hl - o, 0, zr), roofC);
    roofs.quad(P(hl + o, hw + o, zo), P(-hl - o, hw + o, zo), P(-hl - o, 0, zr), P(hl + o, 0, zr), roofC);
    walls.tri(P(-hl, hw, ze), P(-hl, -hw, ze), P(-hl, 0, zr), wallC);   // štíty
    walls.tri(P(hl, -hw, ze), P(hl, hw, ze), P(hl, 0, zr), wallC);
  } else {                                                  // valbová střecha
    const r = Math.max(0, hl - hw);
    roofs.quad(P(-hl - o, -hw - o, zo), P(hl + o, -hw - o, zo), P(r, 0, zr), P(-r, 0, zr), roofC);
    roofs.quad(P(hl + o, hw + o, zo), P(-hl - o, hw + o, zo), P(-r, 0, zr), P(r, 0, zr), roofC);
    roofs.tri(P(hl + o, -hw - o, zo), P(hl + o, hw + o, zo), P(r, 0, zr), roofC);
    roofs.tri(P(-hl - o, hw + o, zo), P(-hl - o, -hw - o, zo), P(-r, 0, zr), roofC);
  }
  if (kind === 'church') churchTower(walls, roofs, box, ze, roofH, z0, wallC, R);
  if (kind === 'castle' && style.keep) keepTower(walls, roofs, box, ze, z0, wallC, R, winter);
  if (!kind && R() < 0.35 && !winter) {                      // komín
    const k = P(hl * 0.4 * (R() < 0.5 ? -1 : 1), hw * 0.3, 0), s = 0.45, zt = zr + 0.6, ch = col('#8e4a3a');
    const q = [[k[0] - s, k[1] - s], [k[0] + s, k[1] - s], [k[0] + s, k[1] + s], [k[0] - s, k[1] + s]];
    for (let i = 0; i < 4; i++) { const a = q[i], b = q[(i + 1) % 4]; walls.quad([a[0], a[1], ze], [b[0], b[1], ze], [b[0], b[1], zt], [a[0], a[1], zt], ch); }
    roofs.quad([q[0][0], q[0][1], zt], [q[1][0], q[1][1], zt], [q[2][0], q[2][1], zt], [q[3][0], q[3][1], zt], col('#3b3f48'));
  }
}

/* kostelní věž na jednom konci lodi */
function churchTower(walls, roofs, box, ze, roofH, z0, wallC, R) {
  const { cx, cy, ux, uy, L, W: Wd } = box, ts = Math.max(4, Math.min(9, Wd * 0.5)), end = R() < 0.5 ? -1 : 1;
  const u = end * (L / 2 - ts / 2), tx = cx + ux * u, ty = cy + uy * u;
  const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [tx + (ux * a - uy * b) * ts / 2, ty + (uy * a + ux * b) * ts / 2]);
  const top = ze + roofH + Math.max(8, Math.min(30, L * 0.55));
  const onion = R() < 0.35;
  tower(walls, roofs, ring, z0 - 3, top, wallC, onion ? 'onion' : ts * 2.4, col(SPIRE[(R() * SPIRE.length) | 0]));
}
/* hradní věž: kulatá s kuželovou střechou, k ní menší věžička */
function keepTower(walls, roofs, box, ze, z0, wallC, R, winter) {
  const { cx, cy, ux, uy, L, W: Wd } = box, r = Math.max(3.5, Math.min(7, Wd * 0.35));
  const at = (a, b) => [cx + ux * a - uy * b, cy + uy * a + ux * b];
  const roofC = col(winter ? '#f4f7fb' : CASTLE_ROOF[(R() * 2) | 0]);
  const p = at(L / 2 - r * 0.5, Wd / 2 - r * 0.5), top = ze + 12;
  tower(walls, roofs, ngon(p[0], p[1], r, 12), z0 - 3, top, wallC, r * 2.2, roofC);
  const q = at(-L / 2 + r * 0.4, -Wd / 2 + r * 0.4), r2 = r * 0.6;
  tower(walls, roofs, ngon(q[0], q[1], r2, 10), z0 - 3, ze + 5, wallC, r2 * 2.4, roofC);
}

/* =====================================================================
   SLAVNÉ STAVBY s vlastním modelem (budovy z mapy na jejich místě schováme)
   ===================================================================== */
function beam(g, A, B, w, c) {
  const d = new THREE.Vector3(B[0] - A[0], B[1] - A[1], B[2] - A[2]).normalize();
  const up = Math.abs(d.z) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
  const n1 = new THREE.Vector3().crossVectors(d, up).normalize().multiplyScalar(w / 2), n2 = new THREE.Vector3().crossVectors(d, n1).normalize().multiplyScalar(w / 2);
  const cs = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => [n1.x * a + n2.x * b, n1.y * a + n2.y * b, n1.z * a + n2.z * b]);
  for (let i = 0; i < 4; i++) { const p = cs[i], q = cs[(i + 1) % 4]; g.quad([A[0] + p[0], A[1] + p[1], A[2] + p[2]], [A[0] + q[0], A[1] + q[1], A[2] + q[2]], [B[0] + q[0], B[1] + q[1], B[2] + q[2]], [B[0] + p[0], B[1] + p[1], B[2] + p[2]], c); }
}
function lathe(g, prof, n, c, z0, bands) {
  for (let k = 1; k < prof.length; k++) {
    const [r0, h0] = prof[k - 1], [r1, h1] = prof[k], cc = (bands && bands(h0, h1)) || c;
    for (let i = 0; i < n; i++) {
      const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
      const P = (r, a, h) => [Math.cos(a) * r, Math.sin(a) * r, z0 + h];
      if (r1 > 0) g.quad(P(r0, a0, h0), P(r0, a1, h0), P(r1, a1, h1), P(r1, a0, h1), cc); else g.tri(P(r0, a0, h0), P(r0, a1, h0), P(0, 0, h1), cc);
    }
  }
}
const SPECIAL = [
  { id: 'petrin', name: 'Petřínská rozhledna', p: [14.39513, 50.08353], hide: 14, build(g, z) {          // ocelová rozhledna
    const red = col('#9c3b2c'), deck = col('#6b4b3a'), legs = 8, H = 60;
    const at = (h) => 8 * (1 - h / H) + 1.8 * (h / H);
    for (let i = 0; i < legs; i++) { const a = i / legs * Math.PI * 2 + Math.PI / 8; beam(g, [Math.cos(a) * at(0), Math.sin(a) * at(0), z], [Math.cos(a) * at(H), Math.sin(a) * at(H), z + H], 0.7, red); }
    for (const h of [6, 15, 25, 35, 45, 52]) { const r = at(h); for (let i = 0; i < legs; i++) { const a = i / legs * Math.PI * 2 + Math.PI / 8, b = (i + 1) / legs * Math.PI * 2 + Math.PI / 8; beam(g, [Math.cos(a) * r, Math.sin(a) * r, z + h], [Math.cos(b) * at(h + 6), Math.sin(b) * at(h + 6), z + h + 6], 0.35, red); beam(g, [Math.cos(a) * r, Math.sin(a) * r, z + h], [Math.cos(b) * r, Math.sin(b) * r, z + h], 0.4, red); } }
    for (const h of [18.5, 51]) lathe(g, [[at(h) + 1.2, h], [at(h) + 1.2, h + 0.8], [0, h + 0.8]], 8, deck, z);
    lathe(g, [[2.6, H], [2.6, H + 3], [2.9, H + 3.2], [0.3, H + 6.5], [0, H + 7]], 8, red, z);
    beam(g, [0, 0, z + H + 6], [0, 0, z + H + 10], 0.25, col('#3b3f48'));
  } },
  { id: 'zizkov', name: 'Žižkovská věž', p: [14.45108, 50.08097], hide: 28, build(g, z) {              // televizní věž
    const st = col('#d3d8df'), glass = col('#8fa9c4'), dark = col('#5b6270');
    const cols = [[0, 5.2, 134], [2.094, 5.2, 172], [4.189, 5.2, 154]];
    for (const [a, d, h] of cols) { const x = Math.cos(a) * d, y = Math.sin(a) * d; lathe({ quad: (A, B, C, D, c) => g.quad([A[0] + x, A[1] + y, A[2]], [B[0] + x, B[1] + y, B[2]], [C[0] + x, C[1] + y, C[2]], [D[0] + x, D[1] + y, D[2]], c), tri: (A, B, C, c) => g.tri([A[0] + x, A[1] + y, A[2]], [B[0] + x, B[1] + y, B[2]], [C[0] + x, C[1] + y, C[2]], c) }, [[3.4, 0], [3.4, h], [0, h]], 12, st, z); }
    for (const [hz, r, th] of [[63, 11, 9], [93, 10, 8]]) lathe(g, [[0, hz - 1], [r * 0.8, hz - 1], [r, hz + 0.5], [r, hz + th - 0.5], [r * 0.8, hz + th], [0, hz + th]], 16, st, z, (h0, h1) => h0 >= hz + 1 && h1 <= hz + th - 1 ? glass : null);
    lathe(g, [[0.8, 172], [0.5, 216], [0, 217]], 6, dark, z);
  } },
  { id: 'jested', name: 'Ještěd', p: [14.98478, 50.73245], hide: 34, build(g, z) {                  // hotel a vysílač na Ještědu
    const st = col('#d5dbe2'), glass = col('#6f94b8');
    lathe(g, [[19, -4], [19, 2], [18.5, 6], [17.2, 12], [14.5, 22], [11, 34], [7.5, 46], [4.5, 58], [2.2, 70], [1.0, 80], [0.35, 94], [0, 95]], 20, st, z, (h0) => (h0 >= 2 && h0 < 6) || (h0 >= 12 && h0 < 22) ? glass : null);
  } },
];
function updateSpecials() {
  const c = map.getCenter(), cen = [c.lng, c.lat];
  for (const sp of SPECIAL) {
    const near = dist(sp.p, cen) < 6000;
    if (sp.obj && sp.obj.stale) { const z = elev(sp.p); if (z !== null && Math.abs(z - sp.obj.z) > 1) { root.remove(sp.obj.m); sp.obj.m.geometry.dispose(); sp.obj = null; } else sp.obj.stale = false; }
    if (near && !sp.obj) {
      const z = elev(sp.p); if (z === null) continue;
      const g = new Geo(false); sp.build(g, z);
      const m = new THREE.Mesh(g.build(), matRoof); m.frustumCulled = false; root.add(m);
      const [ax, ay] = merc(sp.p[0], sp.p[1]);
      sp.obj = { m, ax, ay, z };
      /* model je v metrech kolem svého středu: měřítko buňky stejné jako u ostatních */
      placeAnchor(m, ax, ay);
    } else if (!near && sp.obj) { root.remove(sp.obj.m); sp.obj.m.geometry.dispose(); sp.obj = null; }
  }
}

/* =====================================================================
   STROMY
   ===================================================================== */
let treeKinds = null;
function treeGeometries(winter) {
  const merge = parts => {
    const pos = [], colr = [];
    for (const [geo, c] of parts) {
      const g = geo.index ? geo.toNonIndexed() : geo, p = g.getAttribute('position'); const cc = col(c);
      for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); colr.push(cc.r, cc.g, cc.b); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3)); g.computeVertexNormals(); return g;
  };
  const up = g => g.rotateX(Math.PI / 2);
  const trunk = (h, r) => up(new THREE.CylinderGeometry(r * 0.7, r, h, 5)).translate(0, 0, h / 2);
  const cone = (r, h, z) => up(new THREE.ConeGeometry(r, h, 7)).translate(0, 0, z + h / 2);
  const blob = (r, z, d) => new THREE.IcosahedronGeometry(r, d).translate(0, 0, z);
  const conifer = merge([[trunk(2.2, 0.35), '#6b4a2e'], [cone(2.6, 5.5, 1.8), winter ? '#3f6656' : '#2f7a45'], [cone(2.0, 4.6, 4.4), winter ? '#4d7464' : '#3a8c52'], [cone(1.2, 2.8, 7.4), winter ? '#f4f8fb' : '#47a160']]);
  const leafy = winter
    ? merge([[trunk(4.2, 0.35), '#6b4a2e'], [blob(2.3, 5.4, 0), '#a59a8e'], [blob(1.5, 6.6, 0).scale(1, 1, 0.55).translate(0, 0, 3.2), '#f4f8fb']])
    : merge([[trunk(3.2, 0.35), '#6b4a2e'], [blob(3.0, 5.6, 0), '#5fae4b'], [blob(2.0, 7.3, 0), '#79c25e']]);
  return { conifer, leafy };
}
function treeMesh(geo, list, sizeMul) {
  if (!list.length) return null;
  const m = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), list.length);
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), T = new THREE.Vector3(), Z = new THREE.Vector3(0, 0, 1), C = new THREE.Color();
  list.forEach((t, i) => { Q.setFromAxisAngle(Z, t.rot); S.setScalar(t.s * sizeMul); T.set(t.x, t.y, t.z); M.compose(T, Q, S); m.setMatrixAt(i, M); C.setRGB(t.tint, t.tint, t.tint * 0.95); m.setColorAt(i, C); });
  m.frustumCulled = false; return m;
}
function pip(x, y, ring) { let ins = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const a = ring[i], b = ring[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) ins = !ins; } return ins; }

/* =====================================================================
   BUŇKY: domy + stromy pro jeden čtverec mapy
   ===================================================================== */
const cellKeyOf = (lng, lat) => Math.floor(lng / CELL_X) + ':' + Math.floor(lat / CELL_Y);
function* buildCell(key, feats) {
  const [ix, iy] = key.split(':').map(Number), west = ix * CELL_X, south = iy * CELL_Y;
  const cen = [west + CELL_X / 2, south + CELL_Y / 2];
  W.phase='egrid';
  const E = yield* elevGrid(west, south); if (!E) return false;                      // terén ještě nedorazil, zkusíme později
  const [ax, ay] = merc(west, south + CELL_Y), s = mPerUnit(cen[1]);
  const toL = p => { const [x, y] = merc(p[0], p[1]); return [(x - ax) / s, -(y - ay) / s]; };
  const winter = season === 'winter';
  const walls = new Geo(true), roofs = new Geo(false), seen = new Set();
  /* domy */
  W.phase='houses';
  let nf = 0;
  for (const { poly, ring, mx, my, k, h, minH } of feats.byCell.get(key) || []) {
    if (++nf % 12 === 0) yield;
    {
      seen.add(k);
      if (feats.special.some(sp => dist(sp.p, [mx, my]) < sp.hide)) continue;
      let style = null;
      if (feats.keeps.has(k)) style = { kind: 'castle', keep: true };
      else if (feats.castles.some(c => dist(c.p, [mx, my]) < c.r)) style = { kind: 'castle' };
      else if (minH < 2 && feats.churches.some(c => Math.abs(c.p[0] - mx) < 0.001 && Math.abs(c.p[1] - my) < 0.0007 && pip(c.p[0], c.p[1], ring))) style = { kind: 'church' };
      const e = E([mx, my]) ?? 0;
      addHouse(walls, roofs, poly.map(r => r.map(toL)), e, minH, h, k, winter, style);
    }
  }
  W.phase='cover';
  /* stromy: v lesích hustě, v parcích řídce */
  const woods = [], parks = [];
  for (const f of feats.cover) {
    const ring = ringOf(f); if (!ring) continue;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const p of ring) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    if (x1 < west || x0 > west + CELL_X || y1 < south || y0 > south + CELL_Y) continue;
    (f.properties.class === 'wood' ? woods : parks).push({ ring, x0, x1, y0, y1 });
  }
  W.phase='lines';
  /* mřížka 4 m: kde vedou silnice, koleje a sjezdovky, tam stromy nerostou */
  const GS = 4, gw = Math.ceil(CELL_X * 111320 * Math.cos(cen[1] * Math.PI / 180) / GS) + 1, gh = Math.ceil(CELL_Y * 110540 / GS) + 1, cellH = (gh - 1) * GS;
  const block = new Uint8Array(gw * gh);
  const stamp = (lx, ly, r) => { const gx = lx / GS, gy = (ly + cellH) / GS, rr = r / GS; for (let j = Math.max(0, Math.floor(gy - rr)); j <= Math.min(gh - 1, Math.ceil(gy + rr)); j++) for (let i = Math.max(0, Math.floor(gx - rr)); i <= Math.min(gw - 1, Math.ceil(gx + rr)); i++) if ((i - gx) ** 2 + (j - gy) ** 2 <= rr * rr) block[j * gw + i] = 1; };
  const inCell = (p, m) => p[0] > west - m && p[0] < west + CELL_X + m && p[1] > south - m && p[1] < south + CELL_Y + m;
  let nl = 0;
  for (const { coords, r } of feats.lines) {
    if (++nl % 150 === 0) yield;
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1], b = coords[i]; if (!inCell(a, 0.002) && !inCell(b, 0.002)) continue;
      const A = toL(a), B = toL(b), L = Math.hypot(B[0] - A[0], B[1] - A[1]), n = Math.max(1, Math.ceil(L / 2));
      for (let k = 0; k <= n; k++) stamp(A[0] + (B[0] - A[0]) * k / n, A[1] + (B[1] - A[1]) * k / n, r);
    }
  }
  const blocked = (lx, ly) => { const i = Math.round(lx / GS), j = Math.round((ly + cellH) / GS); return i >= 0 && j >= 0 && i < gw && j < gh && block[j * gw + i] === 1; };
  const R = rng(hash(key)), con = [], leaf = [];
  const scatter = function* (polys, step, keep, coniferShare) {
    if (!polys.length) return;
    const dx = step / (111320 * Math.cos(cen[1] * Math.PI / 180)), dy = step / 110540;
    for (let y = south + dy / 2; y < south + CELL_Y; y += dy) { yield; for (let x = west + dx / 2; x < west + CELL_X; x += dx) {
      const px = x + (R() - 0.5) * dx * 0.9, py = y + (R() - 0.5) * dy * 0.9;
      if (R() > keep) continue;
      if (!polys.some(q => px >= q.x0 && px <= q.x1 && py >= q.y0 && py <= q.y1 && pip(px, py, q.ring))) continue;
      const [lx, ly] = toL([px, py]); if (blocked(lx, ly)) continue;
      if (feats.areas.some(q => px >= q.x0 && px <= q.x1 && py >= q.y0 && py <= q.y1 && pip(px, py, q.ring))) continue;
      const e = E([px, py]); if (e === null) continue;
      (R() < coniferShare ? con : leaf).push({ x: lx, y: ly, z: e - 0.3, s: 0.75 + R() * 0.6, rot: R() * 6.28, tint: 0.82 + R() * 0.3 });
    } }
  };
  W.phase='trees';
  yield* scatter(woods, 11, 0.95, 0.65);
  yield* scatter(parks, 24, 0.55, 0.25);
  yield;
  if (W.season !== season) return false;     // mezitím se přepnulo léto/zima
  W.phase='mesh';
  const objs = [];
  if (walls.p.length) {
    objs.push(new THREE.Mesh(walls.build(), matWall));
    if (roofs.p.length) objs.push(new THREE.Mesh(roofs.build(), matRoof));
  }
  const tk = treeKinds;
  for (const m of [treeMesh(tk.conifer, con, 1), treeMesh(tk.leafy, leaf, 1)]) if (m) objs.push(m);
  for (const o of objs) { o.frustumCulled = false; root.add(o); }
  const cell = { key, ax, ay, objs, cen, nb: seen.size, probe: probeOf(west, south) };
  W.cells.set(key, cell); placeCell(cell);
  return true;
}
/* pár kontrolních výšek buňky: když se později načte přesnější terén, poznáme to */
function probeOf(west, south) { return [[0.2, 0.2], [0.8, 0.2], [0.5, 0.5], [0.2, 0.8], [0.8, 0.8]].map(([a, b]) => elev([west + CELL_X * a, south + CELL_Y * b]) || 0); }
function dropCell(cell) {
  for (const o of cell.objs) { root.remove(o); o.geometry && !o.isInstancedMesh && o.geometry !== treeKinds.conifer && o.geometry !== treeKinds.leafy && o.geometry.dispose(); if (o.isInstancedMesh) o.dispose(); }
  W.cells.delete(cell.key);
}
function resetWorld() { job = null; for (const c of [...W.cells.values()]) dropCell(c); treeKinds = treeGeometries(season === 'winter'); W.season = season; }

/* Každé ~2 s: postavit chybějící buňky v okolí, zahodit vzdálené. */
let lastScan = 0, job = null; W.fail = new Map();
/* Práce se dělí na malé kousky; každý snímek jí věnujeme jen pár milisekund, aby se nic nesekalo. */
function runJob(budget) {
  if (!job) return;
  const end = performance.now() + budget;
  try { while (performance.now() < end) { const t = performance.now(); const r = job.next(); const d = performance.now() - t; if (d > 8) { (W.slow = W.slow || []).push(W.phase + ':' + Math.round(d)); if (W.slow.length > 50) W.slow.shift(); } if (r.done) { job = null; return; } } }
  catch (e) { console.warn('3D svět', e); job = null; }
}
function scanCells(now) {
  if (job || now - lastScan < 1500) return; lastScan = now;
  if (map.getZoom() < MIN_Z || !map.isSourceLoaded('omt') || !map.isSourceLoaded('dem')) return;
  if (W.season !== season) resetWorld();
  const pk = map.getSource('pistes') ? map.querySourceFeatures('pistes').length : 0;
  if (pk !== W.pistes) { if (W.pistes !== undefined && Math.abs(pk - W.pistes) > 0) resetWorld(); W.pistes = pk; }
  const c = map.getCenter(), cen = [c.lng, c.lat];
  for (const cell of [...W.cells.values()]) if (dist(cell.cen, cen) > KEEP_M) dropCell(cell);
  /* buňky v okruhu ~1 km kolem středu, nejbližší první */
  const want = [];
  const rx = Math.ceil(1100 / (CELL_X * 111320 * Math.cos(c.lat * Math.PI / 180))), ry = Math.ceil(1100 / (CELL_Y * 110540));
  const cx = Math.floor(c.lng / CELL_X), cy = Math.floor(c.lat / CELL_Y);
  for (let dx = -rx; dx <= rx; dx++) for (let dy = -ry; dy <= ry; dy++) {
    const k = (cx + dx) + ':' + (cy + dy); if (W.cells.has(k) || now - (W.fail.get(k) || -1e9) < 5000) continue;
    const mid = [(cx + dx + 0.5) * CELL_X, (cy + dy + 0.5) * CELL_Y], d = dist(mid, cen); if (d < 1300) want.push({ k, d });
  }
  /* nová dlaždice terénu? chvíli počkáme, až dorazí všechny, pak zpřesníme výšky */
  const demNew = W.demAt && now - W.demAt > 1500;
  if (demNew) { W.demAt = 0; elevOld = elevCache; elevCache = new Map(); for (const L of W.lifts.values()) L.stale = true; for (const sp of SPECIAL) if (sp.obj) sp.obj.stale = true; }
  /* nic nového a nic nechybí: nemusíme nic dělat */
  if (!want.length && !demNew && !(W.omtNew && now - (W.lastFull || 0) > 4000)) return;
  W.omtNew = false; W.lastFull = now;
  job = scanJob(want, cen, demNew);
}
function* scanJob(want, cen, demNew) {
  W.phase='qb';
  const feats = { buildings: map.querySourceFeatures('omt', { sourceLayer: 'building' }), cover: [] };
  yield;
  W.phase='count';
  /* dorazily mezitím podrobnější dlaždice? buňku s chybějícími domy postavíme znovu */
  /* domy roztřídíme podle buněk: každá buňka pak prochází jen ty svoje */
  const byCell = new Map(), uniq = new Set(); let nb = 0;
  for (const f of feats.buildings) {
    if (++nb % 30 === 0) yield;
    if (f.properties.hide_3d) continue;
    const h = Math.max(4, +f.properties.render_height || 6), minH = +f.properties.render_min_height || 0; if (minH >= h) continue;
    for (const poly of polysOf(f)) { const ring = poly[0]; let mx = 0, my = 0; for (const p of ring) { mx += p[0]; my += p[1]; } mx /= ring.length; my /= ring.length;
      const k = Math.round(mx * 1e6) + ':' + Math.round(my * 1e6) + ':' + ring.length + ':' + minH; if (uniq.has(k)) continue; uniq.add(k);
      const ck = cellKeyOf(mx, my); let l = byCell.get(ck); if (!l) byCell.set(ck, l = []); l.push({ poly, ring, mx, my, k, h, minH }); }
  }
  feats.byCell = byCell;
  const cnt = { get: k => (byCell.get(k) || []).length };
  yield;
  W.rebuilt = W.rebuilt || new Map();
  const redo = [];
  for (const cell of [...W.cells.values()]) {
    if ((W.rebuilt.get(cell.key) || 0) >= 6) continue;
    let bad = (cnt.get(cell.key) || 0) > cell.nb;
    if (!bad && demNew) { yield; const [ix, iy] = cell.key.split(':').map(Number), pr = probeOf(ix * CELL_X, iy * CELL_Y); bad = pr.some((e, i) => Math.abs(e - cell.probe[i]) > 2); }
    if (bad) { W.rebuilt.set(cell.key, (W.rebuilt.get(cell.key) || 0) + 1); redo.push(cell); want.push({ k: cell.key, d: dist(cell.cen, cen) }); }
  }
  if (!want.length) return;
  want.sort((a, b) => a.d - b.d);
  feats.lines = []; feats.areas = []; feats.castles = []; feats.churches = []; feats.keeps = new Set(); feats.special = SPECIAL;
  const seenPoi = new Set();
  yield;
  W.phase='poi';
  for (const f of map.querySourceFeatures('omt', { sourceLayer: 'poi', filter: ['in', ['get', 'class'], ['literal', ['castle', 'place_of_worship']]] })) {
    const pr = f.properties, c = f.geometry.coordinates, k = c[0].toFixed(5) + c[1].toFixed(5); if (seenPoi.has(k)) continue; seenPoi.add(k);
    if (pr.class === 'castle' && (pr.subclass === 'castle' || pr.subclass === 'ruins') && !/palác|palais|dům|vila|villa|letohrádek/i.test(pr.name || '')) feats.castles.push({ p: c, r: 70 });
    else if (pr.class === 'place_of_worship' && pr.subclass === 'christian') feats.churches.push({ p: c });
  }
  /* hradní věž dostane budova, ve které hrad je, jinak ta nejbližší */
  if (feats.castles.length) {
    for (const c of feats.castles) {
      let best = { d: 61, k: null }; const cx = Math.floor(c.p[0] / CELL_X), cy = Math.floor(c.p[1] / CELL_Y);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const b of byCell.get((cx + dx) + ':' + (cy + dy)) || []) {
        const d = pip(c.p[0], c.p[1], b.ring) ? 0 : dist(c.p, [b.mx, b.my]); if (d < best.d) best = { d, k: b.k };
      }
      if (best.k) feats.keeps.add(best.k);
    }
  }
  const RAD = { motorway: 12, trunk: 11, primary: 9, secondary: 8, tertiary: 7, minor: 5, service: 4, rail: 5, transit: 4, track: 2.2, raceway: 6 };
  const addLine = (g, r) => { if (!g) return; if (g.type === 'LineString') feats.lines.push({ coords: g.coordinates, r }); else if (g.type === 'MultiLineString') for (const c of g.coordinates) feats.lines.push({ coords: c, r }); };
  yield;
  W.phase='tr';
  for (const f of map.querySourceFeatures('omt', { sourceLayer: 'transportation', filter: ['in', ['get', 'class'], ['literal', Object.keys(RAD)]] })) { const r = RAD[f.properties.class]; if (r) addLine(f.geometry, r); }
  if (map.getSource('pistes')) for (const f of map.querySourceFeatures('pistes')) {
    if (f.geometry.type === 'Polygon') { const ring = f.geometry.coordinates[0]; let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const p of ring) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); } feats.areas.push({ ring, x0, x1, y0, y1 }); }
    else addLine(f.geometry, 20);
  }
  yield;
  W.phase='lc';
  for (const f of map.querySourceFeatures('omt', { sourceLayer: 'landcover', filter: ['in', ['get', 'class'], ['literal', ['wood', 'grass']]] })) { const cl = f.properties.class, sub = f.properties.subclass; if (cl === 'wood' || (cl === 'grass' && /park|garden|cemetery|village_green/.test(sub || ''))) feats.cover.push(f); }
  yield;
  /* stavíme buňku po buňce (nejbližší první); stará buňka zmizí, až je hotová nová */
  for (const w of want.slice(0, 8)) {
    const old = W.cells.get(w.k);
    if (old) W.cells.delete(w.k);
    const ok = yield* buildCell(w.k, feats);
    if (!ok) W.fail.set(w.k, performance.now()); else W.fail.delete(w.k);
    if (old) { if (ok) { W.cells.set(w.k, W.cells.get(w.k)); for (const o of old.objs) { root.remove(o); if (o.isInstancedMesh) o.dispose(); else if (o.geometry !== treeKinds.conifer && o.geometry !== treeKinds.leafy) o.geometry.dispose(); } } else W.cells.set(w.k, old); }
  }
}

/* =====================================================================
   VOZIDLA A SCÉNKY (instancované modely)
   ===================================================================== */
const MODELS = {}, GLOW = [];
function box(w, l, h, x = 0, y = 0, z = 0) { return new THREE.BoxGeometry(w, l, h).translate(x, y, z + h / 2); }
function cyl(r, len, x, y, z, axis = 'x', seg = 8) { const g = new THREE.CylinderGeometry(r, r, len, seg); if (axis === 'x') g.rotateZ(Math.PI / 2); if (axis === 'z') g.rotateX(Math.PI / 2); return g.translate(x, y, z); }
function mergeG(list) {
  const pos = [];
  for (const g of list) { const n = (g.index ? g.toNonIndexed() : g).getAttribute('position'); for (let i = 0; i < n.count; i++) pos.push(n.getX(i), n.getY(i), n.getZ(i)); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.computeVertexNormals(); return g;
}
const wheels = (w, ys, r = 0.36) => ys.flatMap(y => [cyl(r, 0.32, -w / 2, y, r), cyl(r, 0.32, w / 2, y, r)]);
/* model = části; část buď 'tint' (barva podle vozidla), 'light' (blikající), nebo pevná barva */
function defModel(name, parts, opts = {}) { MODELS[name] = Object.assign({ parts, cap: opts.cap || 40 }, opts); }
function buildModels() {
  matWall = new THREE.MeshLambertMaterial({ map: windowTexture(), vertexColors: true, flatShading: true, emissive: 0xffffff, emissiveMap: litTexture(), emissiveIntensity: 0 });
  matRoof = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  treeKinds = treeGeometries(season === 'winter'); W.season = season;
  const glass = '#bfe3f7', dark = '#22252c', lightY = '#fff3a8', lightR = '#e5352b';
  const carBody = [box(1.8, 4.3, 0.7, 0, 0, 0.32), box(1.62, 2.2, 0.1, 0, -0.25, 1.62)];
  const carGlass = [box(1.6, 2.1, 0.6, 0, -0.25, 1.02)];
  const carFix = [...wheels(1.78, [-1.35, 1.35])], carHead = [box(0.4, 0.06, 0.16, -0.6, 2.16, 0.75), box(0.4, 0.06, 0.16, 0.6, 2.16, 0.75)];
  const carTail = [box(0.4, 0.06, 0.14, -0.6, -2.16, 0.78), box(0.4, 0.06, 0.14, 0.6, -2.16, 0.78)];
  defModel('car', [[mergeG(carBody), 'tint'], [mergeG(carGlass), glass], [mergeG(carFix), dark], [mergeG(carHead), lightY], [mergeG(carTail), lightR]], { cap: 160 });
  defModel('taxi', [[mergeG(carBody), 'tint'], [mergeG(carGlass), glass], [mergeG(carFix), dark], [mergeG(carHead), lightY], [mergeG(carTail), lightR], [mergeG([box(0.7, 0.3, 0.3, 0, -0.2, 1.72)]), '#1d2433']]);
  defModel('police', [[mergeG(carBody), '#f4f6f8'], [mergeG([box(1.84, 4.34, 0.2, 0, 0, 0.62)]), '#2e9e5b'], [mergeG(carGlass), glass], [mergeG(carFix), dark], [mergeG([box(0.5, 0.35, 0.22, -0.3, -0.2, 1.72)]), 'lightA'], [mergeG([box(0.5, 0.35, 0.22, 0.3, -0.2, 1.72)]), 'lightB']], { cap: 20 });
  defModel('wreck', [[mergeG(carBody.map(g => g.clone())), '#4b505b'], [mergeG(carFix), dark]], { cap: 10, flip: true });
  defModel('bus', [[mergeG([box(2.5, 11, 2.3, 0, 0, 0.45), box(2.4, 10.8, 0.15, 0, 0, 2.95)]), 'tint'], [mergeG([box(2.56, 9.6, 0.9, 0, -0.4, 1.6), box(2.3, 0.08, 1.2, 0, 5.5, 1.3)]), glass], [mergeG(wheels(2.45, [-3.6, 3.4], 0.5)), dark]], { cap: 10 });
  defModel('fire', [[mergeG([box(2.5, 8, 2.2, 0, 0, 0.5), box(2.4, 2.2, 0.9, 0, 2.7, 2.7)]), 'tint'], [mergeG([box(0.9, 6.5, 0.25, 0, -0.8, 2.75), box(0.12, 6.5, 0.35, -0.4, -0.8, 2.75), box(0.12, 6.5, 0.35, 0.4, -0.8, 2.75)]), '#d9dde3'], [mergeG([box(2.3, 0.08, 1.0, 0, 4.02, 1.5)]), glass], [mergeG(wheels(2.45, [-2.6, 2.6], 0.5)), dark], [mergeG([box(1.4, 0.35, 0.22, 0, 2.6, 3.6)]), 'lightA']], { cap: 6 });
  defModel('tractor', [[mergeG([box(1.4, 2.6, 1.0, 0, 0.6, 0.8), box(1.5, 1.5, 1.6, 0, -0.9, 1.1)]), 'tint'], [mergeG([box(1.45, 1.4, 1.0, 0, -0.9, 1.6)]), glass], [mergeG([cyl(0.85, 0.5, -0.95, -1.0, 0.85, 'x', 10), cyl(0.85, 0.5, 0.95, -1.0, 0.85, 'x', 10), cyl(0.5, 0.35, -0.8, 1.4, 0.5), cyl(0.5, 0.35, 0.8, 1.4, 0.5)]), dark], [mergeG([box(0.18, 0.18, 0.9, 0.4, 1.4, 1.8)]), '#30343d']], { cap: 6 });
  /* vlak: lokomotiva + 2 vagony */
  const train = [], trainStripe = [], trainGlass = [];
  for (let k = 0; k < 3; k++) { const y = 19 - k * 19; train.push(box(3, 18, 3.2, 0, y, 0.7)); trainStripe.push(box(3.04, 18.04, 0.45, 0, y, 1.4)); trainGlass.push(box(3.06, 15.5, 0.9, 0, y, 2.2)); }
  defModel('train', [[mergeG(train), '#f1f3f6'], [mergeG(trainStripe), '#2456b8'], [mergeG(trainGlass), '#33475f'], [mergeG([box(2.6, 0.1, 1.1, 0, 28.05, 2.3)]), glass], [mergeG([box(2.6, 55, 0.7, 0, 0, 0)]), dark]], { cap: 60 });
  /* MHD Praha: tramvaj (tři články), autobus, trolejbus */
  const tram = [], tramTop = [], tramGlass = [];
  for (const y of [-10.5, 0, 10.5]) { tram.push(box(2.5, 10, 1.25, 0, y, 0.45)); tramTop.push(box(2.5, 10, 0.75, 0, y, 2.6), box(2.3, 9.8, 0.25, 0, y, 3.35)); tramGlass.push(box(2.56, 9, 0.9, 0, y, 1.7)); }
  defModel('tram', [[mergeG(tram), '#c8102e'], [mergeG(tramTop), '#f3ead8'], [mergeG(tramGlass), '#33475f'], [mergeG([box(2.2, 0.12, 1.0, 0, 15.52, 1.7)]), glass],
    [mergeG([box(0.12, 1.6, 0.1, 0, 0, 4.3), box(0.08, 0.08, 0.8, 0, -0.6, 3.6), box(0.08, 0.08, 0.8, 0, 0.6, 3.6)]), '#30343d'], [mergeG(wheels(2.2, [-13, -8, 8, 13], 0.42)), dark], [mergeG(carHead.map(g => g.clone().translate(0, 13.4, 0.2))), lightY]], { cap: 200 });
  const pbus = [box(2.5, 12, 1.0, 0, 0, 0.45), box(2.45, 11.9, 0.35, 0, 0, 2.75)], pbusTop = [box(2.4, 11.6, 0.3, 0, 0, 3.1)];
  defModel('pidbus', [[mergeG(pbus), '#f4f5f7'], [mergeG([box(2.54, 12.04, 0.35, 0, 0, 1.45)]), 'tint'], [mergeG(pbusTop), '#d9dde3'], [mergeG([box(2.56, 10.6, 1.0, 0, -0.4, 1.8), box(2.3, 0.08, 1.3, 0, 6.02, 1.4)]), '#33475f'], [mergeG(wheels(2.45, [-4, 3.8], 0.5)), dark], [mergeG(carHead.map(g => g.clone().translate(0, 3.9, 0.1))), lightY]], { cap: 300 });
  defModel('trolley', [[mergeG(pbus), '#f4f5f7'], [mergeG([box(2.54, 12.04, 0.35, 0, 0, 1.45)]), 'tint'], [mergeG(pbusTop), '#d9dde3'], [mergeG([box(2.56, 10.6, 1.0, 0, -0.4, 1.8), box(2.3, 0.08, 1.3, 0, 6.02, 1.4)]), '#33475f'], [mergeG(wheels(2.45, [-4, 3.8], 0.5)), dark],
    [mergeG([new THREE.BoxGeometry(0.08, 6, 0.08).rotateX(-0.35).translate(-0.35, -3.5, 4.4), new THREE.BoxGeometry(0.08, 6, 0.08).rotateX(-0.35).translate(0.35, -3.5, 4.4)]), '#30343d']], { cap: 60 });
  defModel('plane', [[mergeG([cyl(2, 32, 0, 0, 0, 'y', 12), new THREE.ConeGeometry(2, 4, 12).translate(0, 18, 0), box(30, 4, 0.5, 0, 1, -0.5), box(10, 2.5, 0.4, 0, -14, 0.3)]), '#f6f7f9'], [mergeG([box(0.5, 4, 5, 0, -14, 0)]), '#e5352b'], [mergeG([cyl(0.8, 3, -6, 2.5, -1.2, 'y'), cyl(0.8, 3, 6, 2.5, -1.2, 'y')]), '#9aa3ad']], { cap: 2 });
  defModel('cabin', [[mergeG([box(2.2, 2.2, 2.2, 0, 0, -3.6)]), '#e5483b'], [mergeG([box(2.26, 1.7, 0.9, 0, 0, -2.6)]), glass], [mergeG([box(0.12, 0.12, 1.4, 0, 0, -1.4)]), '#3b3f48']], { cap: 80, hang: 30 });
  defModel('chair', [[mergeG([box(2.4, 0.7, 0.15, 0, 0, -2.4), box(2.4, 0.12, 0.8, 0, -0.35, -2.4)]), '#4a4f5c'], [mergeG([box(0.12, 0.12, 2.3, 0, 0, -2.3)]), '#3b3f48'], [mergeG([box(0.55, 0.45, 0.7, -0.55, 0.05, -2.25), box(0.55, 0.45, 0.7, 0.55, 0.05, -2.25)]), 'tint'], [mergeG([new THREE.SphereGeometry(0.26, 8, 6).translate(-0.55, 0.05, -1.3), new THREE.SphereGeometry(0.26, 8, 6).translate(0.55, 0.05, -1.3)]), '#ffd9b5']], { cap: 160, hang: 22 });
  const person = (body) => [[mergeG([box(0.55, 0.35, 0.8, 0, 0, 0.85)]), body], [mergeG([box(0.22, 0.22, 0.85, -0.14, 0, 0), box(0.22, 0.22, 0.85, 0.14, 0, 0)]), '#30343d'], [mergeG([new THREE.SphereGeometry(0.22, 8, 6).translate(0, 0, 1.9)]), '#ffd9b5']];
  defModel('skier', [...person('tint'), [mergeG([box(0.09, 1.7, 0.05, -0.15, 0.1, 0), box(0.09, 1.7, 0.05, 0.15, 0.1, 0)]), '#2456b8']], { cap: 300 });
  defModel('cop', [...person('#2456b8'), [mergeG([cyl(0.25, 0.12, 0, 0, 2.12, 'z')]), '#1d2433']], { cap: 20 });
  defModel('worker', [...person('#ff8a1f'), [mergeG([new THREE.SphereGeometry(0.26, 8, 4, 0, 6.3, 0, 1.6).translate(0, 0, 2.0)]), '#ffd23f']], { cap: 30 });
  defModel('cone', [[mergeG([new THREE.ConeGeometry(0.28, 0.75, 10).rotateX(Math.PI / 2).translate(0, 0, 0.42)]), '#ff7a1a'], [mergeG([box(0.5, 0.5, 0.06)]), '#30343d']], { cap: 120 });
  defModel('barrier', [[mergeG([box(0.2, 0.2, 1.1, -2.6, 0, 0), box(0.2, 0.2, 1.1, 2.6, 0, 0)]), '#30343d'], [mergeG([box(1.1, 0.12, 0.35, -2.0, 0, 0.75), box(1.1, 0.12, 0.35, 0, 0, 0.75), box(1.1, 0.12, 0.35, 2.0, 0, 0.75)]), '#e5352b'], [mergeG([box(0.9, 0.12, 0.35, -1.0, 0, 0.75), box(0.9, 0.12, 0.35, 1.0, 0, 0.75)]), '#ffffff']], { cap: 20 });
  defModel('noentry', [[mergeG([box(0.1, 0.1, 2.2)]), '#9aa3ad'], [mergeG([cyl(0.45, 0.08, 0, 0, 2.3, 'y', 16)]), '#e5352b'], [mergeG([box(0.6, 0.1, 0.15, 0, 0, 2.23)]), '#ffffff']], { cap: 10 });
  defModel('triangle', [[mergeG([new THREE.ConeGeometry(0.45, 0.1, 3).rotateZ(Math.PI / 2).translate(0, 0, 0.45)]), '#e5352b']], { cap: 20 });
  defModel('digger', [[mergeG([box(2.6, 3.0, 1.6, 0, 0, 0.9), box(1.3, 1.3, 1.4, -0.5, -0.4, 2.5)]), '#ffc928'], [mergeG([box(1.1, 1.2, 0.9, -0.5, -0.4, 2.8)]), glass], [mergeG([box(3.0, 3.6, 0.9, 0, 0, 0)]), dark], [mergeG([box(0.45, 3.6, 0.45, 0.4, 2.6, 2.6), box(0.45, 0.45, 2.2, 0.4, 4.3, 0.6), box(1.1, 0.8, 0.7, 0.4, 4.4, 0.2)]), '#e0a91a']], { cap: 20 });
  defModel('roller', [[mergeG([box(1.8, 2.6, 1.3, 0, 0, 0.7), box(1.3, 1.2, 1.2, 0, -0.5, 2.0)]), '#ffc928'], [mergeG([cyl(0.75, 2.0, 0, 1.9, 0.75, 'x', 12), cyl(0.75, 2.0, 0, -1.9, 0.75, 'x', 12)]), '#6b7280'], [mergeG([box(1.2, 1.1, 0.8, 0, -0.5, 2.1)]), glass]], { cap: 10 });
  for (const name in MODELS) {
    const M = MODELS[name];
    M.meshes = M.parts.map(([geo, c]) => {
      const tint = c === 'tint', light = c === 'lightA' || c === 'lightB';
      const glow = c === lightY || c === lightR;
      const mat = new THREE.MeshLambertMaterial({ color: tint || light ? 0xffffff : col(c), flatShading: true, emissive: glow ? col(c) : 0x000000, emissiveIntensity: 0 });
      if (glow) GLOW.push(mat);
      const im = new THREE.InstancedMesh(geo, mat, M.cap); im.count = 0; im.frustumCulled = false;
      if (tint || light) im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(M.cap * 3), 3);
      im.userData = { tint, light: light ? c : null }; root.add(im); return im;
    });
  }
}

/* jaký 3D model patří ke značce z 2D mapy */
const TINT = new THREE.Color();
function modelFor(icon) {
  if (icon.startsWith('tr-')) return ['car', TRAFFIC[+icon.slice(3)] || '#e5483b'];
  if (icon.startsWith('ski-')) return ['skier', SKI_COLORS[+icon.slice(4)] || '#e5483b'];
  if (icon.startsWith('car-')) {
    const k = CARS.find(c => 'car-' + c.id === icon) || CARS[0];
    return [k.id === 'police' ? 'police' : k.id === 'fire' ? 'fire' : k.id === 'bus' ? 'bus' : k.id === 'tractor' ? 'tractor' : k.id === 'taxi' ? 'taxi' : 'car', k.body];
  }
  switch (icon) {
    case 'train': case 'plane': case 'cabin': case 'cop': case 'worker': case 'cone': case 'barrier': case 'noentry': case 'triangle': case 'digger': case 'roller': case 'wreck': return [icon, null];
    case 'chair': return ['chair', ['#e5483b', '#3d7be0', '#3aa655', '#ffd23f'][(Math.random() * 4) | 0]];
    case 'police': case 'police-a': case 'police-b': return ['police', icon];
    case 'pid-tram': return ['tram', null];
    case 'pid-bus': return ['pidbus', '#d6252b'];
    case 'pid-rbus': return ['pidbus', '#1f5f99'];
    case 'pid-night': return ['pidbus', '#24315e'];
    case 'pid-trolley': return ['trolley', '#7b2a8c'];
    case 'pid-train': return ['train', null];
    case 'hazard-a': return ['car', TRAFFIC[1]];
  }
  return null;
}
/* zvětšení vozidel podle přiblížení, aby byla pořád dobře vidět */
const vScale = z => Math.min(5, Math.max(1.6, Math.pow(2, 18.4 - z)));
const SCALE = { car: 1, taxi: 1, police: 1, wreck: 1, bus: 0.8, fire: 0.85, tractor: 1, train: 0.7, tram: 0.6, pidbus: 0.75, trolley: 0.75, plane: 0.9, cabin: 1, chair: 1.1, skier: 1.6, cop: 1.4, worker: 1.4, cone: 1.4, barrier: 1.2, noentry: 1.2, triangle: 1.4, digger: 0.9, roller: 0.9 };
const _M = new THREE.Matrix4(), _Q = new THREE.Quaternion(), _Q2 = new THREE.Quaternion(), _S = new THREE.Vector3(), _T = new THREE.Vector3(), _Z = new THREE.Vector3(0, 0, 1), _Y = new THREE.Vector3(0, 1, 0);
function frameUpdate() {
  const now = performance.now(); elevBudget = 40; scanCells(now); runJob(4); updateLifts(); updateSpecials();
  for (const n in MODELS) for (const im of MODELS[n].meshes) im.count = 0;
  const z = map.getZoom(), k = vScale(z), blink = Math.floor(now / 400) % 2;
  const items = (window.__feats || []).concat(window.__transit3d || []);
  if (shown && typeof myCar !== 'undefined') items.push({ properties: { icon: 'car-' + myCar, brg: shown.brg || 0, sc: 1.15 }, geometry: { coordinates: shown.p } });
  for (const f of items) {
    const pr = f.properties, mf = modelFor(pr.icon); if (!mf) continue;
    const M = MODELS[mf[0]]; if (!M) continue;
    const i = M.meshes[0].count; if (i >= M.cap) continue;
    const p = f.geometry.coordinates, e = elevFast(p), [x, y] = local(p);
    const sc = k * (SCALE[mf[0]] || 1) * (pr.sc && pr.sc !== 1 ? Math.min(pr.sc, 1.3) : 1);
    let zz = e + (M.hang || 0);
    _Q.setFromAxisAngle(_Z, -(pr.brg || 0) * Math.PI / 180);
    if (M.flip) { _Q2.setFromAxisAngle(_Y, Math.PI); _Q.multiply(_Q2); zz += 1.9 * sc; }
    _S.setScalar(sc); _T.set(x, y, zz); _M.compose(_T, _Q, _S);
    for (const im of M.meshes) {
      im.setMatrixAt(i, _M); im.count = i + 1;
      if (im.userData.tint) im.setColorAt(i, TINT.set(pr.tint || mf[1] || '#e5483b'));
      else if (im.userData.light) { const on = (im.userData.light === 'lightA') === (mf[1] === 'police-a' || (mf[1] !== 'police-b' && blink)); im.setColorAt(i, TINT.set(on ? (im.userData.light === 'lightA' ? '#ff3b30' : '#2b6cff') : '#5b6270')); }
    }
  }
  for (const n in MODELS) for (const im of MODELS[n].meshes) { im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true; }
}

/* ---------- lanovky: sloupy a lano ve vzduchu ---------- */
function updateLifts() {
  const list = (typeof life !== 'undefined' && life.cables) || [], keep = new Set();
  for (const L of list) {
    const key = L.sub + endKey(L.path.c[0]) + endKey(L.path.c[L.path.c.length - 1]); keep.add(key);
    const old = W.lifts.get(key);
    if (old && !old.stale) continue;
    if (old) { root.remove(old.group); W.lifts.delete(key); }
    const e0 = elev(L.path.c[0]); if (e0 === null) continue;
    const [ax, ay] = merc(L.path.c[0][0], L.path.c[0][1]), s = mPerUnit(L.path.c[0][1]);
    const toL = p => { const [x, y] = merc(p[0], p[1]); return [(x - ax) / s, -(y - ay) / s]; };
    const hang = L.kind === 'cabin' ? 30 : L.kind === 'chair' ? 22 : 5;
    const g = new THREE.Group(), pts = [], poles = [];
    const n = Math.max(2, Math.ceil(L.path.len / 20));
    for (let i = 0; i <= n; i++) { const q = L.path.at(L.path.len * i / n), [x, y] = toL(q.p); pts.push(new THREE.Vector3(x, y, (elev(q.p) ?? e0) + hang)); }
    g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x1d2433 })));
    const pole = new THREE.CylinderGeometry(0.35, 0.5, 1, 6).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    const step = Math.max(1, Math.round(n / Math.max(2, Math.round(L.path.len / 140))));
    for (let i = 0; i <= n; i += step) { const p = pts[i], h = hang + 1; const m = new THREE.Mesh(pole, new THREE.MeshLambertMaterial({ color: 0x6b7280 })); m.position.set(p.x, p.y, p.z - h + 1); m.scale.set(1, 1, h); g.add(m); }
    root.add(g);
    W.lifts.set(key, { group: g, ax, ay }); placeAnchor(g, ax, ay);
  }
  for (const [k, L] of W.lifts) if (!keep.has(k)) { root.remove(L.group); W.lifts.delete(k); }
}

/* ---------- zapojení do mapy ---------- */
function init() {
  try {
    map.addLayer(layer, 'peaks');
    map.on('sourcedata', e => { if (!e.tile) return; if (e.sourceId === 'dem') W.demAt = performance.now(); else if (e.sourceId === 'omt') W.omtNew = true; });
    /* od přiblížení 15 přebírá 3D svět: ploché značky, kvádry a vzor lesa se schovají */
    window.__housesAt = p => { const c = W.cells.get(cellKeyOf(p[0], p[1])); return c ? c.nb : 0; };
    window.__world3dSet = on => {
      W.on = on;
      window.__has3d = on ? icon => !!modelFor(icon) : null;
      map.setLayerZoomRange('me', 0, on ? MIN_Z : 24);
      map.setLayerZoomRange('buildings', 14, on ? MIN_Z : 24);
      map.setLayerZoomRange('lc-trees', 11.5, on ? MIN_Z : 24);
      map.triggerRepaint();
    };
    window.__world3dSet(localStorage.getItem('zm.w3d') !== '0');
    window.__world3d = W; W.dbg = { scanJob, get W() { return W; }, buildCell, cellKeyOf, polysOf, SPECIAL, get root() { return root; }, get camera() { return camera; }, THREE };
  } catch (e) { console.warn('3D svět se nepodařilo zapnout', e); }
}
if (window.__mapReady) init(); else map.once('load', init);
