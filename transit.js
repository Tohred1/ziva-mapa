/* =====================================================================
   ŽIVÁ MAPA – skutečná MHD Praha a okolí (PID)
   Polohy autobusů, tramvají, trolejbusů a vlaků v reálném čase
   z Golemio API (GTFS-Realtime). Klíč si každý uloží v Nastavení;
   zůstává jen v jeho prohlížeči.
   ===================================================================== */
(function () {
  'use strict';
  const API = 'https://api.golemio.cz';
  const BOX = [13.25, 49.35, 15.75, 50.65];          // kde PID jezdí (Praha a Středočeský kraj)
  const POLL = 20000;                                // jak často se ptáme (ms)
  const T = { key: store.get('golkey', ''), on: store.get('golon', '1') === '1', v: new Map(), busy: false, status: '', warned: false, follow: null, last: 0 };
  window.__transit = T;
  T.dbg = {};

  /* druh vozidla: z GTFS route_type (v id vozidla „service-<typ>-<číslo>“) */
  const KIND = {
    tram: { name: 'tramvaj', ico: '🚋', col: '#c8102e' },
    bus: { name: 'autobus', ico: '🚌', col: '#0077c8' },
    rbus: { name: 'příměstský autobus', ico: '🚌', col: '#1f5f99' },
    night: { name: 'noční autobus', ico: '🚌', col: '#24315e' },
    trolley: { name: 'trolejbus', ico: '🚎', col: '#7b2a8c' },
    train: { name: 'vlak', ico: '🚆', col: '#253b8a' }
  };
  function kindOf(rt, r) {
    if (rt === 0) return 'tram';
    if (rt === 11) return 'trolley';
    if (rt === 2) return 'train';
    if (rt === 3) return r && r.is_night ? 'night' : r && r.is_regional ? 'rbus' : 'bus';
    return null;                                     // metro (pod zemí) a lodě nekreslíme
  }
  /* seznam linek PID (čísla, barvy, noční/příměstské); stačí jednou za den */
  let ROUTES = new Map();
  async function loadRoutes() {
    try {
      const c = JSON.parse(localStorage.getItem('zm.pidroutes') || 'null');
      if (c && Date.now() - c.t < 864e5) { ROUTES = new Map(c.r); return; }
    } catch (e) {}
    try {
      const r = await fetch(API + '/v2/gtfs/routes?limit=10000', { headers: { 'X-Access-Token': T.key } }); if (!r.ok) return;
      const list = (await r.json()).map(x => [x.route_id, { n: x.route_short_name, c: x.route_color, t: x.route_type, is_night: x.is_night, is_regional: x.is_regional }]);
      ROUTES = new Map(list);
      try { localStorage.setItem('zm.pidroutes', JSON.stringify({ t: Date.now(), r: list })); } catch (e) {}
    } catch (e) {}
  }

  /* ---------- čtečka GTFS-Realtime (protobuf) ---------- */
  function decode(ab) {
    const b = new Uint8Array(ab), dv = new DataView(ab), td = new TextDecoder();
    let i = 0;
    const vint = () => { let r = 0, s = 0, x; do { x = b[i++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return r; };
    /* projde zprávu od-do a pro každé pole zavolá fn(číslo pole, typ, hodnota/konec) */
    const walk = (end, fn) => {
      while (i < end) {
        const k = vint(), f = Math.floor(k / 8), w = k & 7;
        if (w === 0) fn(f, 0, vint());
        else if (w === 2) { const l = vint(), e = i + l; fn(f, 2, e); i = e; }
        else if (w === 5) { fn(f, 5, i); i += 4; }
        else if (w === 1) { fn(f, 1, i); i += 8; }
        else throw new Error('protobuf');
      }
    };
    const str = e => td.decode(b.subarray(i, e));
    const out = [];
    walk(b.length, (f, w, e) => {
      if (f !== 2 || w !== 2) return;                // FeedEntity
      const v = {};
      walk(e, (f2, w2, e2) => {
        if (f2 !== 4 || w2 !== 2) return;            // VehiclePosition
        walk(e2, (f3, w3, e3) => {
          if (f3 === 1 && w3 === 2) walk(e3, (f4, w4, e4) => { if (w4 === 2 && f4 === 1) v.trip = str(e4); else if (w4 === 2 && f4 === 5) v.route = str(e4); });
          else if (f3 === 2 && w3 === 2) walk(e3, (f4, w4, x) => { if (w4 === 5) { const val = dv.getFloat32(x, true); if (f4 === 1) v.lat = val; else if (f4 === 2) v.lng = val; else if (f4 === 3) v.brg = val; } });
          else if (f3 === 5 && w3 === 0) v.ts = e3;
          else if (f3 === 8 && w3 === 2) walk(e3, (f4, w4, e4) => { if (w4 === 2 && f4 === 1) v.id = str(e4); else if (w4 === 2 && f4 === 2) v.label = str(e4); });
        });
      });
      if (v.id && v.lat && v.lng) out.push(v);
    });
    return out;
  }

  /* ---------- stahování ---------- */
  const inBox = c => c.lng > BOX[0] && c.lng < BOX[2] && c.lat > BOX[1] && c.lat < BOX[3];
  async function poll(force) {
    if (!T.key || !T.on || T.busy) return;
    const c = map.getCenter();
    if (!force && (document.visibilityState !== 'visible' || map.getZoom() < 11 || !inBox(c))) return;
    T.busy = true;
    try {
      if (!ROUTES.size) await loadRoutes();
      const r = await fetch(API + '/v2/vehiclepositions/gtfsrt/vehicle_positions.pb?t=' + Math.floor(Date.now() / 20000), { headers: { 'X-Access-Token': T.key } });
      if (r.status === 401 || r.status === 403) { T.status = 'bad'; if (!T.warned) { T.warned = true; toast('Klíč Golemio nefunguje. Zkontroluj ho v Nastavení ⚙️'); } return 'bad'; }
      if (!r.ok) { T.status = 'err'; return 'err'; }
      update(decode(await r.arrayBuffer()));
      T.status = 'ok'; T.last = Date.now(); return 'ok';
    } catch (e) { T.status = 'err'; console.warn('MHD nedorazila', e); return 'err'; }
    finally { T.busy = false; }
  }
  /* Každé vozidlo pošle polohu jen jednou za 20–60 s. Abychom ho neviděli stát a pak skákat,
     odhadneme jeho rychlost a necháme ho jet dál – po skutečné trase linky, když ji známe. */
  const CAP = 70000, LAG = 3000;                    // jak dlouho nejvýš odhadujeme dopředu; o kolik jsou data zhruba stará
  const VMAX = { tram: 22, bus: 30, rbus: 33, night: 30, trolley: 22, train: 45 };
  function update(list) {
    const seen = new Set();
    for (const x of list) {
      const now = x.ts ? x.ts * 1000 : Date.now();      // čas, kdy data vznikla (ne kdy dorazila)
      const m = /^service-(\d+)-/.exec(x.id), rt = ROUTES.get(x.route);
      const kind = kindOf(/^train-/.test(x.id) ? 2 : m ? +m[1] : rt ? rt.t : -1, rt);
      const line = rt && rt.n || (x.route || '').replace(/^L/, ''), col = rt && /^[0-9a-f]{6}$/i.test(rt.c || '') ? rt.c : KIND[kind] && KIND[kind].col.slice(1);
      if (!kind || !line) continue;
      seen.add(x.id);
      const p = [x.lng, x.lat];
      let o = T.v.get(x.id);
      if (!o || o.trip !== x.trip) {                 // nové vozidlo (nebo vyjelo na nový spoj)
        const keep = o && dist(o.disp, p) < 300;
        o = Object.assign(o || {}, { id: x.id, kind, line, col, trip: x.trip, pRep: p, tRep: now, vel: [0, 0], vs: 0, sh: null, sRep: null,
          disp: keep ? o.disp : p, sDisp: null, brg: o ? o.brg : (x.brg || 0), dataBrg: x.brg, gone: 0 });
        T.v.set(x.id, o); attachShape(o); continue;
      }
      o.gone = 0; o.kind = kind; o.line = line; o.col = col;
      const d = dist(o.pRep, p);
      if (d < 3) continue;                            // vozidlo novou polohu neposlalo
      const dt = now - o.tRep, sp = dt > 0 ? d / dt * 1000 : 1e9;
      if (d > 1500 || (dt > 4000 && sp > VMAX[kind] * 1.6)) {       // skok (objížďka, chyba dat) – raději přeskočit
        o.vel = [0, 0]; o.vs = 0; o.pRep = o.disp = p; o.tRep = now; o.sRep = o.sDisp = o.sh ? proj(o.sh, p, null) : null; continue;
      }
      if (dt > 4000) {
        const k = o.tRep0 ? 0.65 : 1;                 // rychlost: vážený průměr posledních úseků
        o.vel = [o.vel[0] * (1 - k) + (p[0] - o.pRep[0]) / dt * k, o.vel[1] * (1 - k) + (p[1] - o.pRep[1]) / dt * k];
        if (o.sh) { const s2 = proj(o.sh, p, o.sRep); if (s2 != null && o.sRep != null) o.vs = Math.max(0, o.vs * (1 - k) + (s2 - o.sRep) / dt * k); o.sRep = s2; }
      }
      o.tRep0 = o.tRep; o.pRep = p; o.tRep = now; if (x.brg) o.dataBrg = x.brg;
    }
    for (const [id, o] of T.v) if (!seen.has(id) && ++o.gone > 2) T.v.delete(id);
  }
  /* kde vozidlo má být teď (odhad) a plynulé dotažení zobrazené polohy */
  function step(o, now, dt) {
    const age = Math.max(0, Math.min(CAP, Date.now() - o.tRep + LAG)), k = 1 - Math.exp(-dt / 1500);
    if (o.sh && o.sRep != null) {
      const sT = Math.min(o.sh.len, o.sRep + Math.min(350, o.vs * age));   /* odhadem nejvýš 350 m za poslední známou polohu */
      if (o.sDisp == null) o.sDisp = proj(o.sh, o.disp, o.sRep) ?? sT;
      const diff = sT - o.sDisp;
      if (Math.abs(diff) > 900) o.sDisp = sT;          // moc daleko – rovnou tam
      else if (diff > 0) o.sDisp += Math.min(diff * k, (o.vs * 1000 * (diff > 120 ? 3 : 1.5) + (diff > 120 ? 6 : 2.5)) * dt / 1000);   // dotahujeme dopředu, ale bez skoku
      else if (diff < -60) o.sDisp += diff * k * 0.3;  // přejeli jsme (zastávka) – jen pomalu zpět
      const a = pointAt(o.sh, o.sDisp); o.disp = a.p; o.moveBrg = a.brg; o.moving = o.vs > 5e-4 || diff > 2;
      return;
    }
    o.sDisp = null;
    const vmag = Math.hypot(o.vel[0] * KX, o.vel[1] * KY), ag = vmag * age > 250 ? 250 / vmag : age;   /* bez trasy jen kousek (rovně) */
    const T2 = [o.pRep[0] + o.vel[0] * ag, o.pRep[1] + o.vel[1] * ag];
    const dd = dist(o.disp, T2), vm = vmag * 1000, f = dd > 900 ? 1 : Math.min(k, dd ? (vm * (dd > 120 ? 3 : 1.5) + (dd > 120 ? 6 : 2.5)) * dt / 1000 / dd : 1);
    o.disp = [o.disp[0] + (T2[0] - o.disp[0]) * f, o.disp[1] + (T2[1] - o.disp[1]) * f];
    o.moving = Math.hypot(o.vel[0], o.vel[1]) > 3e-9; if (o.moving) o.moveBrg = bearing([0, 0], o.vel);
  }

  /* ---------- trasy spojů (tvar linky + zastávky) ---------- */
  const R = Math.PI / 180, KX = 111320 * Math.cos(50 * R), KY = 111320;
  const TRIPS = new Map(), SHAPES = new Map(), want = new Map(), pending = new Set();
  let shapeBusy = 0, shapeBackoff = 0;
  /* spoj → id tvaru trasy (malý dotaz); tvar trasy se stahuje jen jednou a sdílí ho všechny spoje linky */
  async function getJ(url) {
    const r = await fetch(API + url, { headers: { 'X-Access-Token': T.key } });
    if (r.status === 429) { shapeBackoff = Date.now() + 15000; throw new Error('429'); }
    return r.ok ? r.json() : null;
  }
  async function loadTrip(trip, withStops) {
    let t = TRIPS.get(trip);
    if (t === undefined) {
      const j = await getJ(`/v2/gtfs/trips/${encodeURIComponent(trip)}`);
      let sh = j && SHAPES.get(j.shape_id);
      if (j && j.shape_id && !sh) {
        const f = await getJ(`/v2/gtfs/shapes/${encodeURIComponent(j.shape_id)}?limit=10000`);
        const pts = (Array.isArray(f) ? f : f && f.features || []).sort((a, b) => a.properties.shape_pt_sequence - b.properties.shape_pt_sequence).map(x => x.geometry.coordinates);
        if (pts.length > 1) {
          const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot((pts[i][0] - pts[i - 1][0]) * KX, (pts[i][1] - pts[i - 1][1]) * KY));
          sh = { id: j.shape_id, pts, cum, len: cum[cum.length - 1] }; SHAPES.set(j.shape_id, sh);
        }
      }
      t = sh ? { sh, head: j.trip_headsign, stops: null } : null;
      TRIPS.set(trip, t);
      if (TRIPS.size > 1500) TRIPS.delete(TRIPS.keys().next().value);
    }
    if (t && withStops && !t.stops) {
      const j = await getJ(`/v2/gtfs/trips/${encodeURIComponent(trip)}?includeStops=true`);
      t.stops = (j && j.stops || []).map(f => ({ p: f.geometry.coordinates, name: f.properties.stop_name }));
    }
    return t;
  }
  /* nejbližší místo na trase (vzdálenost od začátku v metrech); hint = kde vozidlo bylo naposledy */
  function proj(sh, p, hint) {
    let best = null, bd = 90;                         // dál než 90 m od trasy = objížďka, nepřichytávat
    for (let i = 1; i < sh.pts.length; i++) {
      if (hint != null && (sh.cum[i] < hint - 250 || sh.cum[i - 1] > hint + 4000)) continue;
      const a = sh.pts[i - 1], b = sh.pts[i], ax = (b[0] - a[0]) * KX, ay = (b[1] - a[1]) * KY, px = (p[0] - a[0]) * KX, py = (p[1] - a[1]) * KY;
      const L = ax * ax + ay * ay, u = L ? Math.max(0, Math.min(1, (px * ax + py * ay) / L)) : 0, d = Math.hypot(px - ax * u, py - ay * u);
      if (d < bd) { bd = d; best = sh.cum[i - 1] + (sh.cum[i] - sh.cum[i - 1]) * u; }
    }
    if (best == null && hint != null) return proj(sh, p, null);
    return best;
  }
  function pointAt(sh, s) {
    let lo = 1, hi = sh.cum.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (sh.cum[m] < s) lo = m + 1; else hi = m; }
    const a = sh.pts[lo - 1], b = sh.pts[lo], seg = sh.cum[lo] - sh.cum[lo - 1], u = seg ? Math.max(0, Math.min(1, (s - sh.cum[lo - 1]) / seg)) : 0;
    return { p: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], brg: bearing(a, b) };
  }
  T.dbg.TRIPS = TRIPS; T.dbg.want = want;
  function attachShape(o) {
    const t = TRIPS.get(o.trip); if (!t) return;
    o.sh = t.sh; o.sRep = proj(o.sh, o.pRep, null); o.sDisp = null; if (o.sRep == null) o.sh = null; else o.vs = Math.hypot(o.vel[0] * KX, o.vel[1] * KY);
  }
  /* trasy stahujeme postupně jen pro vozidla v záběru, nejbližší ke středu první */
  setInterval(async () => {
    if (shapeBusy >= 4 || !want.size || Date.now() < shapeBackoff || document.visibilityState !== 'visible') return;
    const c = map.getCenter(); let best = null, bd = 1e9;
    for (const o of want.values()) { if (pending.has(o.trip)) continue; const d = dist(o.disp, [c.lng, c.lat]); if (d < bd) { bd = d; best = o; } }
    if (!best) return;
    want.delete(best.id); if (TRIPS.has(best.trip)) { attachShape(best); return; }
    pending.add(best.trip);
    shapeBusy++;
    try { await loadTrip(best.trip); for (const o of T.v.values()) if (o.trip === best.trip) attachShape(o); } catch (e) {}
    finally { shapeBusy--; pending.delete(best.trip); }
  }, 200);

  /* ---------- kreslení ---------- */
  /* štítek s číslem linky (barva podle druhu vozidla) */
  function badgeCanvas(kind, colHex, line) {
    const K = KIND[kind], txt = String(line), w = 34 + txt.length * 13, h = 30, r = 2;
    const c = document.createElement('canvas'); c.width = w * r; c.height = (h + 6) * r; const g = c.getContext('2d'); g.scale(r, r);
    g.fillStyle = 'rgba(0,0,0,.25)'; g.beginPath(); g.roundRect(2, 4, w - 4, h, 9); g.fill();
    g.fillStyle = '#' + colHex; g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.beginPath(); g.roundRect(2, 2, w - 4, h - 2, 9); g.fill(); g.stroke();
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(w / 2 - 5, h); g.lineTo(w / 2 + 5, h); g.lineTo(w / 2, h + 5); g.fill();
    g.font = '15px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText(K.ico, 7, h / 2 + 1);
    g.font = "700 16px 'Baloo 2', system-ui, sans-serif"; g.fillStyle = '#fff'; g.fillText(txt, 27, h / 2 + 2);
    return c;
  }
  function badge(kind, colHex, line) { const c = badgeCanvas(kind, colHex, line); return { width: c.width, height: c.height, data: c.getContext('2d').getImageData(0, 0, c.width, c.height).data }; }
  const URLS = new Map();                             // štítek → obrázek pro HTML štítky
  const badgeUrl = (o, key) => { let u = URLS.get(key); if (!u) { u = badgeCanvas(o.kind, o.col, o.line).toDataURL(); URLS.set(key, u); } return u; };
  map.on('styleimagemissing', e => {
    const m = /^pidb-(\w+)-([0-9a-fA-F]{6})-(.+)$/.exec(e.id); if (!m || !KIND[m[1]]) return;
    map.addImage(e.id, badge(m[1], m[2], m[3]), { pixelRatio: 2 });
  });
  function addLayer() {
    if (map.getSource('transit')) return;
    map.addSource('transit', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'transit', type: 'symbol', source: 'transit', minzoom: 12,
      layout: { 'icon-image': ['get', 'b'], 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-anchor': 'bottom',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.55, 14, 0.8, 16, 1],
        'icon-offset': ['step', ['zoom'], ['literal', [0, 0]], 15, ['literal', [0, -16]]], 'symbol-sort-key': ['get', 'o'] },
      paint: { 'icon-opacity': ['case', ['==', ['get', 'd'], 1], 0.35, 1] } });
  }

  /* ---------- štítek se stavem MHD (ať je hned vidět, jestli data chodí) ---------- */
  const chip = document.createElement('div'); chip.id = 'mhdchip';
  const css = document.createElement('style');
  css.textContent = `#mhdchip { position:absolute; left:12px; top:calc(120px + env(safe-area-inset-top)); z-index:3; background:rgba(29,36,51,.82); color:#fff; border-radius:16px;
    padding:3px 11px; font:600 14px 'Baloo 2', system-ui, sans-serif; display:none; cursor:pointer; box-shadow:0 2px 6px rgba(0,0,0,.25); }
    #mhdchip.warn { background:rgba(200,69,58,.9); }`;
  document.head.appendChild(css); document.body.appendChild(chip);
  chip.onclick = () => { if (typeof openSettings === 'function') openSettings(); setTimeout(() => { const k = $('setGol'); k && k.scrollIntoView({ block: 'center' }); }, 50); };
  let chipTxt = '';
  function updChip() {
    const z = map.getZoom(), here = z >= 12 && inBox(map.getCenter());
    let t = '', warn = false;
    if (!here || !T.on) t = '';
    else if (!T.key) { t = '🚋 Zapnout skutečnou MHD'; warn = true; }
    else if (T.status === 'bad') { t = '🚋 MHD: klíč nefunguje'; warn = true; }
    else if (T.status === 'err' && !T.v.size) { t = '🚋 MHD: data nedorazila'; warn = true; }
    else if (!T.v.size) t = '🚋 MHD: načítám…';
    else { const age = Math.round((Date.now() - T.last) / 1000); t = `🚋 MHD živě · ${T.v.size} spojů` + (age > 90 ? ` · ${Math.round(age / 60)} min staré` : ''); }
    if (t !== chipTxt) { chipTxt = t; chip.textContent = t; chip.style.display = t ? 'block' : 'none'; }
    chip.classList.toggle('warn', warn);
    if (T.routeOn) { const sh = $('sheet'); rchip.style.display = sh && sh.style.display === 'block' ? 'none' : 'block'; }
  }
  setInterval(updChip, 300);

  /* vrstva pro HTML štítky (nad mapou, pod tlačítky) */
  const box = document.createElement('div'); box.id = 'pidbox';
  const bcss = document.createElement('style');
  bcss.textContent = `#pidbox { position:absolute; inset:0; overflow:hidden; pointer-events:none; }
    #pidbox img.pidb { position:absolute; left:0; top:0; pointer-events:auto; cursor:pointer; transform-origin:50% 100%; will-change:transform; user-select:none; -webkit-user-drag:none; }`;
  document.head.appendChild(bcss);
  map.getCanvasContainer().appendChild(box);
  const domEls = new Map(), domSeen = new Set();
  let lastSet = 0, lastStep = performance.now();
  function frame() {
    requestAnimationFrame(frame);
    const now = performance.now(), z = map.getZoom(), show = T.on && T.key && T.v.size && z >= 12;
    window.__transitLive = !!(show && inBox(map.getCenter()));
    if (!show) { if (domEls.size) { for (const el of domEls.values()) el.remove(); domEls.clear(); } if (T.drawn) { const s = map.getSource('transit'); s && s.setData({ type: 'FeatureCollection', features: [] }); T.drawn = false; window.__transit3d = []; } return; }
    /* 3D modely posouváme v každém snímku (to je levné), štítky s čísly jen 4–6× za vteřinu:
       každá změna štítků znamená přepočet celé vrstvy v MapLibre a ten mapu zpomaloval */
    /* Štítky s čísly: při přiblížení (od z14) jsou to obyčejné prvky stránky, které se jen posouvají –
       to prohlížeč zvládá skoro zadarmo. Při oddálení je jich moc, tak je kreslí mapa, ale jen jednou za vteřinu. */
    const dom = z >= 14, need3d = z >= 14.5 && window.__has3d, layerDue = !dom && (now - lastSet >= 1000 || T.selDirty);
    if (!dom && !layerDue) return followCam();
    const dt = Math.min(1000, now - lastStep); lastStep = now;
    const bd = map.getBounds(), pad = 0.006, w = bd.getWest() - pad, e = bd.getEast() + pad, s = bd.getSouth() - pad, n = bd.getNorth() + pad;
    const feats = layerDue ? [] : null, f3 = [];
    const cw = box.clientWidth, chh = box.clientHeight, sc = z >= 16 ? 1 : 0.8 + (z - 14) * 0.1, off = z >= 15 ? 16 : 0;
    want.clear(); domSeen.clear();
    for (const o of T.v.values()) {
      const q = o.disp;
      if (q[0] < w || q[0] > e || q[1] < s || q[1] > n) { o.p = null; continue; }
      step(o, now, dt);
      if (z >= 13.5 && !o.sh && !TRIPS.has(o.trip)) want.set(o.id, o);
      /* směr: podle trasy / pohybu, když vozidlo jede, jinak podle údaje z dat */
      const mv = o.moving && o.moveBrg != null ? o.moveBrg : (o.dataBrg ?? o.brg);
      o.brg = (o.brg + (((mv - o.brg) % 360 + 540) % 360 - 180) * Math.min(1, dt / 400) + 360) % 360;
      const p = o.p = o.disp, key = o.kind + o.col + o.line;
      if (feats) feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: { b: 'pidb-' + o.kind + '-' + o.col + '-' + o.line, id: o.id, o: o.id === T.sel ? 0 : o.kind === 'tram' ? 1 : 2, d: T.routeOn && o.id !== T.sel ? 1 : 0 } });
      if (need3d) f3.push({ geometry: { coordinates: p }, properties: { icon: 'pid-' + o.kind, brg: o.brg, tint: '#' + o.col } });
      if (dom) {
        const pt = map.project(p);
        if (pt.x < -60 || pt.y < -60 || pt.x > cw + 60 || pt.y > chh + 60) continue;
        let el = domEls.get(o.id);
        if (!el) { el = document.createElement('img'); el.className = 'pidb'; el.draggable = false; el._id = o.id; box.appendChild(el); domEls.set(o.id, el); }
        if (el._k !== key) { el._k = key; el.src = badgeUrl(o, key); el.onload = () => { el._w = el.naturalWidth / 2; el._h = el.naturalHeight / 2; el.style.width = el._w + 'px'; }; }
        const ew = el._w || 60, eh = el._h || 36;
        el.style.transform = `translate(${(pt.x - ew / 2).toFixed(1)}px,${(pt.y - eh - off).toFixed(1)}px) scale(${sc.toFixed(2)})`;
        const zi = o.id === T.sel ? 3 : o.kind === 'tram' ? 2 : 1; if (el._z !== zi) { el._z = zi; el.style.zIndex = zi; }
        const op = T.routeOn && o.id !== T.sel ? '0.35' : ''; if (el._op !== op) { el._op = op; el.style.opacity = op; }   /* vybraná linka vynikne */
        domSeen.add(o.id);
      }
    }
    window.__transit3d = f3;
    for (const [id, el] of domEls) if (!domSeen.has(id)) { el.remove(); domEls.delete(id); }
    if (dom !== T.domMode) { T.domMode = dom; if (map.getLayer('transit')) map.setLayoutProperty('transit', 'visibility', dom ? 'none' : 'visible'); }
    const at = $('attrPid'); if (at) at.style.display = (feats ? feats.length : domSeen.size) ? '' : 'none';
    if (!feats) return followCam();
    lastSet = now; T.selDirty = false;
    const src = map.getSource('transit'); if (src) { src.setData({ type: 'FeatureCollection', features: feats }); T.drawn = true; }
    followCam();
  }
  function followCam() {
    /* kamera sleduje vybraný spoj */
    if (T.follow && !(window.__zm && __zm.nav && __zm.nav.mode)) {
      const o = T.v.get(T.follow);
      if (!o || !o.p) T.follow = null;
      else { const c = map.getCenter(), k = 0.08; map.jumpTo({ center: [c.lng + (o.p[0] - c.lng) * k, c.lat + (o.p[1] - c.lat) * k] }); }
    }
  }

  /* ---------- zvýrazněná trasa vybraného spoje ---------- */
  function addRouteLayers() {
    if (map.getSource('pidroute')) return;
    map.addSource('pidroute', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    const lw = ['interpolate', ['linear'], ['zoom'], 10, 3, 14, 6, 18, 12], lw2 = ['interpolate', ['linear'], ['zoom'], 10, 7, 14, 10, 18, 16];
    map.addLayer({ id: 'pidroute-case', type: 'line', source: 'pidroute', filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': lw2, 'line-opacity': 0.95 } }, 'transit');
    map.addLayer({ id: 'pidroute', type: 'line', source: 'pidroute', filter: ['==', ['geometry-type'], 'LineString'], layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': ['get', 'c'], 'line-width': lw } }, 'transit');
    map.addLayer({ id: 'pidroute-stops', type: 'circle', source: 'pidroute', filter: ['==', ['geometry-type'], 'Point'],
      paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3, 16, 7], 'circle-color': '#ffffff', 'circle-stroke-color': ['get', 'c'], 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 16, 3.5] } }, 'transit');
    map.addLayer({ id: 'pidroute-names', type: 'symbol', source: 'pidroute', minzoom: 13, filter: ['==', ['geometry-type'], 'Point'],
      layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-anchor': 'left', 'text-offset': [0.9, 0], 'text-optional': true },
      paint: { 'text-color': ['get', 'c'], 'text-halo-color': '#ffffff', 'text-halo-width': 2 } }, 'transit');
  }
  function showRouteOf(o, t) {
    addRouteLayers();
    const c = '#' + o.col, fc = { type: 'FeatureCollection', features: [] };
    if (t) {
      fc.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: t.sh.pts }, properties: { c } });
      for (const st of t.stops || []) fc.features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: st.p }, properties: { c, n: st.name } });
    }
    map.getSource('pidroute').setData(fc);
    const K = KIND[o.kind]; rchip.textContent = `${K.ico} ${o.line} · ✖ Skrýt trasu`; rchip.style.background = c; rchip.style.display = t ? 'block' : 'none'; T.routeOn = !!t; T.selDirty = true;
  }
  /* štítek „skrýt trasu“ – trasa zůstane na mapě, dokud ji sám nevypneš */
  const rchip = document.createElement('div'); rchip.id = 'routechip'; document.body.appendChild(rchip);
  const rcss = document.createElement('style');
  rcss.textContent = `#routechip { position:absolute; left:50%; transform:translateX(-50%); bottom:calc(26px + env(safe-area-inset-bottom)); z-index:4; color:#fff; border:3px solid #fff;
    border-radius:20px; padding:6px 16px; font:700 16px 'Baloo 2', system-ui, sans-serif; display:none; cursor:pointer; box-shadow:0 3px 10px rgba(0,0,0,.3); white-space:nowrap; }`;
  document.head.appendChild(rcss);
  rchip.onclick = () => { T.follow = null; hideRoute(); };
  function hideRoute() { T.sel = null; T.selDirty = true; T.routeOn = false; rchip.style.display = 'none'; const s = map.getSource('pidroute'); s && s.setData({ type: 'FeatureCollection', features: [] }); }

  /* ---------- ťuknutí na vozidlo ---------- */
  window.__transitClick = pt => {
    if (!T.v.size || !map.getLayer('transit')) return false;
    let best = null, bd = 28;
    if (T.domMode) {                                   /* HTML štítky: trefil se do některého? */
      const r0 = map.getCanvasContainer().getBoundingClientRect();
      for (const el of domEls.values()) { const r = el.getBoundingClientRect(), x = pt.x + r0.left, y = pt.y + r0.top;
        if (x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 4 && y <= r.bottom + 4 && (!best || +el.style.zIndex > best.z)) best = { o: T.v.get(el._id), z: +el.style.zIndex }; }
      best = best && best.o;
    }
    if (!best) for (const o of T.v.values()) {          /* jinak nejbližší vozidlo (i ťuk přímo na 3D model) */
      if (!o.p) continue;
      const q = map.project(o.p), d = Math.hypot(q.x - pt.x, q.y - pt.y - (T.domMode ? 0 : -14));
      if (d < bd) { bd = d; best = o; }
    }
    if (!best) { if (T.sel) { T.follow = null; hideRoute(); sheet(''); return true; } return false; }   /* ťuk mimo spoj trasu schová */
    showVehicle(best); return true;
  };
  async function showVehicle(o) {
    const K = KIND[o.kind];
    T.sel = o.id; T.selDirty = true;
    const head = `<h2>${K.ico} ${K.name[0].toUpperCase() + K.name.slice(1)} ${esc(o.line)}</h2>`;
    const buttons = `<div class="row"><button class="btn" id="tvF">👀 Sledovat</button><button class="btn" id="tvR">🗺️ Celá trasa</button><button class="btn alt" id="tvX">Zavřít</button></div>`;
    sheet(head + '<p id="tvInfo">Zjišťuji, kam jede…</p>' + buttons);
    $('tvX').onclick = () => { T.follow = null; hideRoute(); sheet(''); };
    $('tvF').onclick = () => { T.follow = o.id; sheet(''); if (map.getZoom() < 15.5) map.easeTo({ center: o.p, zoom: 16.5, pitch: 60, duration: 1200 }); toast(`Sledujeme ${K.name} ${o.line}. Posunutím mapy sledování skončí.`); };
    $('tvR').onclick = () => {
      const t = TRIPS.get(o.trip); if (!t) return;
      let a = [180, 90, -180, -90]; for (const q of t.sh.pts) a = [Math.min(a[0], q[0]), Math.min(a[1], q[1]), Math.max(a[2], q[0]), Math.max(a[3], q[1])];
      sheet(''); map.fitBounds([[a[0], a[1]], [a[2], a[3]]], { padding: 60, pitch: 0, bearing: 0, duration: 1500, maxZoom: 15 });
      toast(`Trasa: ${K.name} ${o.line}. Zrušíš ji ťuknutím na jiný spoj nebo tlačítkem Zavřít u spoje.`, 5000);
    };
    const h = { headers: { 'X-Access-Token': T.key } };
    /* trasa linky na mapě */
    /* nejdřív čára trasy (bývá už stažená), zastávky dorazí chvilku po ní */
    loadTrip(o.trip, false).then(t => {
      if (T.sel !== o.id) return; showRouteOf(o, t);
      if (!t) { const b = $('tvR'); b && (b.style.display = 'none'); return; }
      if (!o.sh) attachShape(o);
      return loadTrip(o.trip, true).then(t2 => { if (T.sel === o.id && t2) showRouteOf(o, t2); });
    }).catch(() => {});
    try {
      const j = await (await fetch(`${API}/v2/vehiclepositions/${encodeURIComponent(o.trip)}?preferredTimezone=Europe/Prague`, h)).json();
      const pr = j.properties || {}, lp = pr.last_position || {}, trip = pr.trip || {}, gt = trip.gtfs || {};
      let next = '';
      if (lp.next_stop && lp.next_stop.id) { try { const st = await (await fetch(`${API}/v2/gtfs/stops/${encodeURIComponent(lp.next_stop.id)}`, h)).json(); next = st.properties && st.properties.stop_name || ''; } catch (e) {} }
      const d = lp.delay && lp.delay.actual, dl = d == null ? '' : d >= 90 ? `⏱️ Zpoždění asi ${Math.round(d / 60)} min` : d <= -60 ? '⏩ Jede trochu napřed' : '✅ Jede načas';
      const el = $('tvInfo'); if (!el) return;
      el.innerHTML = [gt.trip_headsign && `Jede do: <b>${esc(gt.trip_headsign)}</b>`, next && `Další zastávka: ${esc(next)}`, dl,
        trip.wheelchair_accessible ? '♿ Bezbariérové vozidlo' : '', trip.air_conditioned ? '❄️ Klimatizace' : ''].filter(Boolean).join('<br>');
    } catch (e) { const el = $('tvInfo'); if (el) el.textContent = 'Podrobnosti se nepodařilo načíst.'; }
  }
  map.on('dragstart', () => { T.follow = null; });

  /* pro hlášky postaviček: nejbližší spoj u auta */
  window.__transitNear = (p, r) => {
    let best = null, bd = r;
    for (const o of T.v.values()) { if (!o.p) continue; const d = dist(o.p, p); if (d < bd) { bd = d; best = o; } }
    return best && { n: `${KIND[best.kind].name} číslo ${best.line}`, key: 'pid' + best.trip };
  };

  /* ---------- Nastavení ---------- */
  const $k = $('setGol'), $on = $('setGolOn'), $st = $('setGolStatus');
  if ($k) {
    $k.value = T.key; $on.checked = T.on;
    $on.onchange = () => { T.on = $on.checked; store.set('golon', T.on ? '1' : '0'); if (T.on) poll(true); };
    $('setGolSave').onclick = async () => {
      T.key = $k.value.trim(); store.set('golkey', T.key); T.warned = false;
      if (!T.key) { T.v.clear(); $st.textContent = 'Klíč smazán.'; return; }
      $st.textContent = 'Zkouším klíč…';
      const r = await poll(true);
      $st.textContent = r === 'ok' ? `✅ Funguje! Právě jezdí ${T.v.size} spojů PID.` : r === 'bad' ? '❌ Tento klíč Golemio nepřijal. Zkontroluj, že je zkopírovaný celý.' : '⚠️ Server teď neodpovídá, zkus to později.';
    };
  }

  const start = () => { addLayer(); poll(); setInterval(poll, POLL); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(); }); map.on('moveend', () => { if (Date.now() - T.last > POLL) poll(); }); requestAnimationFrame(frame); };
  if (window.__mapReady) start(); else map.once('load', () => setTimeout(start, 0));
})();
