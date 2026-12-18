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
      const r = await fetch(API + '/v2/vehiclepositions/gtfsrt/vehicle_positions.pb', { headers: { 'X-Access-Token': T.key } });
      if (r.status === 401 || r.status === 403) { T.status = 'bad'; if (!T.warned) { T.warned = true; toast('Klíč Golemio nefunguje. Zkontroluj ho v Nastavení ⚙️'); } return 'bad'; }
      if (!r.ok) { T.status = 'err'; return 'err'; }
      update(decode(await r.arrayBuffer()));
      T.status = 'ok'; T.last = Date.now(); return 'ok';
    } catch (e) { T.status = 'err'; console.warn('MHD nedorazila', e); return 'err'; }
    finally { T.busy = false; }
  }
  function update(list) {
    const now = performance.now(), seen = new Set();
    for (const x of list) {
      const m = /^service-(\d+)-/.exec(x.id), rt = ROUTES.get(x.route);
      const kind = kindOf(/^train-/.test(x.id) ? 2 : m ? +m[1] : rt ? rt.t : -1, rt);
      const line = rt && rt.n || (x.route || '').replace(/^L/, ''), col = rt && /^[0-9a-f]{6}$/i.test(rt.c || '') ? rt.c : KIND[kind] && KIND[kind].col.slice(1);
      if (!kind || !line) continue;
      seen.add(x.id);
      const p = [x.lng, x.lat], o = T.v.get(x.id);
      if (!o) { T.v.set(x.id, { id: x.id, kind, line, col, trip: x.trip, from: p, to: p, t0: now, dur: 1, brg: x.brg || 0, ts: x.ts, gone: 0 }); continue; }
      o.gone = 0; o.kind = kind; o.line = line; o.col = col; o.trip = x.trip;
      if (x.ts === o.ts) continue;                    // poloha se nezměnila
      const cur = posOf(o, now), d = dist(cur, p);
      /* nová poloha: vozidlo k ní plynule dojede za dobu, která uběhla mezi hlášeními */
      if (d > 1500) { o.from = p; o.to = p; o.t0 = now; o.dur = 1; }
      else { o.from = cur; o.to = p; o.t0 = now; o.dur = Math.min(30000, Math.max(6000, ((x.ts - o.ts) || 20) * 1000)); }
      o.ts = x.ts; if (x.brg) o.dataBrg = x.brg;
    }
    for (const [id, o] of T.v) if (!seen.has(id) && ++o.gone > 2) T.v.delete(id);
  }
  function posOf(o, now) {
    const u = Math.min(1, (now - o.t0) / o.dur);
    return [o.from[0] + (o.to[0] - o.from[0]) * u, o.from[1] + (o.to[1] - o.from[1]) * u];
  }

  /* ---------- kreslení ---------- */
  /* štítek s číslem linky (barva podle druhu vozidla) */
  function badge(kind, colHex, line) {
    const K = KIND[kind], txt = String(line), w = 34 + txt.length * 13, h = 30, r = 2;
    const c = document.createElement('canvas'); c.width = w * r; c.height = (h + 6) * r; const g = c.getContext('2d'); g.scale(r, r);
    g.fillStyle = 'rgba(0,0,0,.25)'; g.beginPath(); g.roundRect(2, 4, w - 4, h, 9); g.fill();
    g.fillStyle = '#' + colHex; g.strokeStyle = '#fff'; g.lineWidth = 2.5; g.beginPath(); g.roundRect(2, 2, w - 4, h - 2, 9); g.fill(); g.stroke();
    g.fillStyle = '#fff'; g.beginPath(); g.moveTo(w / 2 - 5, h); g.lineTo(w / 2 + 5, h); g.lineTo(w / 2, h + 5); g.fill();
    g.font = '15px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText(K.ico, 7, h / 2 + 1);
    g.font = "700 16px 'Baloo 2', system-ui, sans-serif"; g.fillStyle = '#fff'; g.fillText(txt, 27, h / 2 + 2);
    return { width: c.width, height: c.height, data: g.getImageData(0, 0, c.width, c.height).data };
  }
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
        'icon-offset': ['step', ['zoom'], ['literal', [0, 0]], 15, ['literal', [0, -16]]], 'symbol-sort-key': ['get', 'o'] } });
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
  }
  setInterval(updChip, 1000);

  let lastSet = 0;
  function frame() {
    requestAnimationFrame(frame);
    const now = performance.now(), z = map.getZoom(), show = T.on && T.key && T.v.size && z >= 12;
    window.__transitLive = !!(show && inBox(map.getCenter()));
    if (!show) { if (T.drawn) { const s = map.getSource('transit'); s && s.setData({ type: 'FeatureCollection', features: [] }); T.drawn = false; window.__transit3d = []; } return; }
    /* při malém přiblížení stačí štítky posouvat 5× za vteřinu */
    if (z < 14 && now - lastSet < 200) return;
    lastSet = now;
    const bd = map.getBounds(), pad = 0.004, w = bd.getWest() - pad, e = bd.getEast() + pad, s = bd.getSouth() - pad, n = bd.getNorth() + pad;
    const feats = [], f3 = [];
    for (const o of T.v.values()) {
      const p = posOf(o, now);
      if (p[0] < w || p[0] > e || p[1] < s || p[1] > n) continue;
      /* směr: podle pohybu, když vozidlo jede, jinak podle údaje z dat */
      const mv = dist(o.from, o.to) > 8 && now - o.t0 < o.dur ? bearing(o.from, o.to) : (o.dataBrg ?? o.brg);
      o.brg = (o.brg + (((mv - o.brg) % 360 + 540) % 360 - 180) * 0.1 + 360) % 360;
      o.p = p;
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: { b: 'pidb-' + o.kind + '-' + o.col + '-' + o.line, id: o.id, o: o.kind === 'tram' ? 1 : 2 } });
      f3.push({ geometry: { coordinates: p }, properties: { icon: 'pid-' + o.kind, brg: o.brg, tint: '#' + o.col } });
    }
    window.__transit3d = f3;
    const src = map.getSource('transit'); if (src) { src.setData({ type: 'FeatureCollection', features: feats }); T.drawn = true; }
    const at = $('attrPid'); if (at) at.style.display = feats.length ? '' : 'none';
    /* kamera sleduje vybraný spoj */
    if (T.follow && !(window.__zm && __zm.nav && __zm.nav.mode)) {
      const o = T.v.get(T.follow);
      if (!o || !o.p) T.follow = null;
      else { const c = map.getCenter(), k = 0.08; map.jumpTo({ center: [c.lng + (o.p[0] - c.lng) * k, c.lat + (o.p[1] - c.lat) * k] }); }
    }
  }

  /* ---------- ťuknutí na vozidlo ---------- */
  window.__transitClick = pt => {
    if (!T.v.size || !map.getLayer('transit')) return false;
    let best = null, bd = 28;
    for (const o of T.v.values()) {
      if (!o.p) continue;
      const q = map.project(o.p), d = Math.hypot(q.x - pt.x, q.y - pt.y - (map.getZoom() >= 15 ? -12 : -14));
      if (d < bd) { bd = d; best = o; }
    }
    if (!best) return false;
    showVehicle(best); return true;
  };
  async function showVehicle(o) {
    const K = KIND[o.kind];
    const head = `<h2>${K.ico} ${K.name[0].toUpperCase() + K.name.slice(1)} ${esc(o.line)}</h2>`;
    const buttons = `<div class="row"><button class="btn" id="tvF">👀 Sledovat</button><button class="btn alt" id="tvX">Zavřít</button></div>`;
    sheet(head + '<p id="tvInfo">Zjišťuji, kam jede…</p>' + buttons);
    $('tvX').onclick = () => { T.follow = null; sheet(''); };
    $('tvF').onclick = () => { T.follow = o.id; sheet(''); if (map.getZoom() < 15.5) map.easeTo({ center: o.p, zoom: 16.5, pitch: 60, duration: 1200 }); toast(`Sledujeme ${K.name} ${o.line}. Posunutím mapy sledování skončí.`); };
    try {
      const h = { headers: { 'X-Access-Token': T.key } };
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
