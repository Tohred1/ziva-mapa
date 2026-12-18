/* =====================================================================
   ŽIVÁ MAPA – den a noc, počasí
   Den/noc podle skutečné polohy slunce (nebo natvrdo v Nastavení).
   Počasí z Open-Meteo (zdarma, bez klíče): déšť, sníh, mlha, bouřka.
   ===================================================================== */
(function () {
  'use strict';
  const fx = { night: 0, mode: store.get('daynight', 'auto'), wxOn: store.get('wx', '1') === '1', wx: null, wxAt: null, wxTime: 0, flash: 0 };
  window.__fx = fx;

  /* ---------- vrstvy přes mapu ---------- */
  const night = document.createElement('div'); night.id = 'nightfx';
  const can = document.createElement('canvas'); can.id = 'wxfx';
  const chip = document.createElement('div'); chip.id = 'wxchip';
  const css = document.createElement('style');
  css.textContent = `
    #nightfx { position:absolute; inset:0; pointer-events:none; background:#3a52a8; mix-blend-mode:multiply; opacity:0; transition:opacity 2s; z-index:1; }
    #wxfx { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; z-index:1; }
    #wxchip { position:absolute; left:12px; top:calc(84px + env(safe-area-inset-top)); z-index:3; background:rgba(29,36,51,.82); color:#fff; border-radius:16px; padding:3px 11px;
      font:600 15px 'Baloo 2', system-ui, sans-serif; display:none; cursor:pointer; box-shadow:0 2px 6px rgba(0,0,0,.25); }`;
  document.head.appendChild(css);
  const mapEl = document.getElementById('map');
  mapEl.after(night); night.after(can); document.body.appendChild(chip);
  const g = can.getContext('2d');

  /* ---------- poloha slunce (zjednodušený výpočet, na pár minut přesný) ---------- */
  function sunElevation(date, lat, lng) {
    const rad = Math.PI / 180, d = (date - Date.UTC(2000, 0, 1, 12)) / 864e5;
    const L = (280.46 + 0.9856474 * d) % 360, M = (357.528 + 0.9856003 * d) % 360;
    const lam = L + 1.915 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad), eps = 23.439 - 4e-7 * d;
    const dec = Math.asin(Math.sin(eps * rad) * Math.sin(lam * rad));
    const ra = Math.atan2(Math.cos(eps * rad) * Math.sin(lam * rad), Math.cos(lam * rad));
    const gmst = (18.697374558 + 24.06570982441908 * d) % 24, ha = (gmst * 15 + lng) * rad - ra;
    return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha)) / rad;
  }
  /* 0 = den, 1 = hluboká noc; soumrak plynule mezi +4° a −8° */
  function nightLevel() {
    if (fx.mode === 'day') return 0;
    if (fx.mode === 'night') return 1;
    const c = map.getCenter(), e = sunElevation(Date.now(), c.lat, c.lng);
    return Math.min(1, Math.max(0, (4 - e) / 12));
  }
  const mix = (a, b, t) => '#' + [0, 2, 4].map(i => Math.round(parseInt(a.substr(i + 1, 2), 16) * (1 - t) + parseInt(b.substr(i + 1, 2), 16) * t).toString(16).padStart(2, '0')).join('');
  function applyLight() {
    const n = nightLevel(); fx.night = n;
    const cloudy = fx.wx ? fx.wx.cloud : 0;
    night.style.opacity = Math.min(0.45, n * 0.36 + cloudy * (fx.wx && (fx.wx.rain || fx.wx.snow) ? 0.12 : 0.06)).toFixed(3);   /* noc jen naznačit, mapa musí zůstat čitelná */
    try {
      if (map.setSky) map.setSky({
        'sky-color': mix(mix('#7cc4ee', '#9aa6b5', cloudy), '#0e1838', n), 'horizon-color': mix(mix('#e8f4fb', '#c9cfd6', cloudy), '#33406e', n),
        'fog-color': mix(mix('#e3eef4', '#d0d5da', cloudy), '#26305a', n), 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.5, 'fog-ground-blend': fx.wx && fx.wx.fog ? 0.2 : 0.8, 'atmosphere-blend': 0.6
      });
    } catch (e) {}
    map.triggerRepaint();
  }

  /* ---------- počasí ---------- */
  const WX = c =>                           // kód WMO → co kreslit
    c === 0 ? { ico: '☀️', txt: 'jasno' } : c <= 2 ? { ico: '🌤️', txt: 'polojasno', cloud: 0.3 } : c === 3 ? { ico: '☁️', txt: 'zataženo', cloud: 0.7 } :
    c <= 48 ? { ico: '🌫️', txt: 'mlha', cloud: 0.6, fog: true } : c <= 57 ? { ico: '🌦️', txt: 'mrholí', cloud: 0.7, rain: 0.35 } :
    c <= 67 ? { ico: '🌧️', txt: 'prší', cloud: 0.8, rain: c >= 63 ? 1 : 0.6 } : c <= 77 ? { ico: '🌨️', txt: 'sněží', cloud: 0.8, snow: c >= 73 ? 1 : 0.6 } :
    c <= 82 ? { ico: '🌧️', txt: 'přeháňky', cloud: 0.7, rain: c >= 81 ? 1 : 0.6 } : c <= 86 ? { ico: '🌨️', txt: 'sněhové přeháňky', cloud: 0.7, snow: 0.8 } :
    { ico: '⛈️', txt: 'bouřka', cloud: 0.9, rain: 1, storm: true };
  async function fetchWeather() {
    if (!fx.wxOn) return;
    const c = map.getCenter(), lat = Math.round(c.lat * 10) / 10, lng = Math.round(c.lng * 10) / 10;   // poloha zaokrouhlená na ~10 km
    try {
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,weather_code,wind_speed_10m&timezone=auto`);
      const j = await r.json(), cur = j.current; if (!cur) return;
      fx.wx = Object.assign({ cloud: 0, rain: 0, snow: 0 }, WX(+cur.weather_code), { t: Math.round(cur.temperature_2m), wind: +cur.wind_speed_10m || 0, code: +cur.weather_code });
      fx.wxAt = [lng, lat]; fx.wxTime = Date.now();
      showChip(); applyLight();
    } catch (e) { console.warn('počasí nedorazilo', e); }
  }
  function showChip() {
    if (!fx.wxOn || !fx.wx) { chip.style.display = 'none'; return; }
    chip.textContent = `${fx.wx.ico} ${fx.wx.t} °C`; chip.title = fx.wx.txt; chip.style.display = 'block';
  }
  chip.onclick = () => toast(`Venku je ${fx.wx.txt}, ${fx.wx.t} °C${fx.wx.wind > 30 ? ' a pořádně fouká 💨' : ''}.`);
  function wxDue() {
    if (!fx.wxOn) return;
    const c = map.getCenter();
    if (!fx.wxAt || Date.now() - fx.wxTime > 15 * 60e3 || Math.abs(c.lng - fx.wxAt[0]) > 0.25 || Math.abs(c.lat - fx.wxAt[1]) > 0.18) { fx.wxTime = Date.now(); fetchWeather(); }
  }
  /* testovací přepnutí počasí: __fx.set(61) = déšť, 71 = sníh, 95 = bouřka */
  fx.set = code => { fx.wx = Object.assign({ cloud: 0, rain: 0, snow: 0 }, WX(code), { t: 5, wind: 10, code }); fx.wxTime = Date.now() + 864e5; showChip(); applyLight(); };

  /* ---------- kapky a vločky ---------- */
  let parts = [], last = 0, W = 0, H = 0;
  function resize() { const r = devicePixelRatio > 1.5 ? 1.5 : 1; W = can.width = mapEl.clientWidth * r; H = can.height = mapEl.clientHeight * r; }
  addEventListener('resize', resize); resize();
  function frame(t) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (t - last) / 1000); last = t;
    const w = fx.wxOn && fx.wx, rain = w ? w.rain : 0, snow = w ? w.snow : 0;
    if ((w && w.code) !== frame.code) { frame.code = w && w.code; parts = []; }
    const want = Math.round((rain * 220 + snow * 160) * Math.min(1.4, W * H / 9e5));
    if (!want && !parts.length && !fx.flash) { if (can.dataset.on) { g.clearRect(0, 0, W, H); delete can.dataset.on; } return; }
    can.dataset.on = 1;
    while (parts.length < want) parts.push({ x: Math.random() * W, y: Math.random() * H, s: Math.random(), snow: Math.random() < snow / (rain + snow + 1e-9) });
    if (parts.length > want) parts.length = want;
    g.clearRect(0, 0, W, H);
    /* blesk */
    if (w && w.storm && Math.random() < dt * 0.12) fx.flash = 1;
    if (fx.flash > 0) { g.fillStyle = `rgba(255,255,240,${(fx.flash * 0.55).toFixed(3)})`; g.fillRect(0, 0, W, H); fx.flash = Math.max(0, fx.flash - dt * 3.5); }
    const wind = w ? Math.min(1, w.wind / 50) : 0;
    g.lineCap = 'round';
    for (const p of parts) {
      if (p.snow) {
        p.y += (40 + p.s * 50) * dt; p.x += (Math.sin(t / 900 + p.s * 9) * 18 + wind * 60) * dt;
        g.fillStyle = 'rgba(255,255,255,.95)'; g.beginPath(); g.arc(p.x, p.y, 2 + p.s * 2.6, 0, 6.3); g.fill();
      } else {
        const vy = 650 + p.s * 350, vx = 80 + wind * 260; p.y += vy * dt; p.x += vx * dt;
        g.strokeStyle = 'rgba(225,236,255,.8)'; g.lineWidth = 1.8; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x - vx * 0.03, p.y - vy * 0.03); g.stroke();
      }
      if (p.y > H + 10) { p.y = -10; p.x = Math.random() * W; } if (p.x > W + 10) p.x = -10;
    }
  }
  requestAnimationFrame(frame);

  /* ---------- Nastavení ---------- */
  const dn = document.getElementById('setDay'), wxc = document.getElementById('setWx');
  if (dn) { dn.value = fx.mode; dn.onchange = () => { fx.mode = dn.value; store.set('daynight', fx.mode); applyLight(); }; }
  if (wxc) { wxc.checked = fx.wxOn; wxc.onchange = () => { fx.wxOn = wxc.checked; store.set('wx', fx.wxOn ? '1' : '0'); if (fx.wxOn) { fx.wxAt = null; wxDue(); } showChip(); }; }

  const start = () => { applyLight(); wxDue(); setInterval(() => { applyLight(); wxDue(); }, 60e3); map.on('moveend', wxDue); };
  if (window.__mapReady) start(); else map.once('load', () => setTimeout(start, 0));
})();
