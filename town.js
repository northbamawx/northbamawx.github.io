// Confirmed tornado / Tornado Emergency (2026-12-06, same as the stream maps): NWS sends both as
// "Tornado Warning"; the parameters say OBSERVED (confirmed) or CATASTROPHIC (emergency).
function nbwxTornadoTier(p) {
  try {
    if (!p || !/^tornado (warning|emergency)$/i.test(p.event || '')) return p;
    const prm = p.parameters || {};
    const one = v => String(Array.isArray(v) ? v[0] : (v || '')).toUpperCase();
    const txt = (p.description || '') + ' ' + (p.headline || '');
    if (/emergency/i.test(p.event) || one(prm.tornadoDamageThreat) === 'CATASTROPHIC' || /TORNADO EMERGENCY/i.test(txt)) p.event = 'Tornado Emergency';
    else if (one(prm.tornadoDetection) === 'OBSERVED') p.event = 'Tornado Warning (confirmed)';
  } catch (e) {}
  return p;
}
// Plain-English rain timing for the next 12 hours from NWS hourly periods.
window.rainTiming = function (periods) {
  const hrs = (periods || []).filter(h => new Date(h.endTime) > Date.now()).slice(0, 12).map(h => ({
    t: new Date(h.startTime), pop: (h.probabilityOfPrecipitation && h.probabilityOfPrecipitation.value) || 0, storm: /thunder/i.test(h.shortForecast) }));
  if (!hrs.length) return '';
  const at = d => d.toLocaleTimeString('en-US', { hour: 'numeric' });
  const max = Math.max(...hrs.map(h => h.pop));
  if (max < 20) return 'No rain expected in the next 12 hours.';
  const peak = hrs.find(h => h.pop === max);
  if (max < 40) return `Small chance of a shower (${max}%), best chance around ${at(peak.t)}.`;
  const s = hrs.findIndex(h => h.pop >= 40);
  let e = s; while (e + 1 < hrs.length && hrs[e + 1].pop >= 40) e++;
  const storm = hrs.slice(s, e + 1).some(h => h.storm);
  const what = (storm ? 'Storms' : 'Rain') + (max >= 60 ? ' likely' : ' possible');
  const end = e + 1 < hrs.length ? `, ending around ${at(new Date(hrs[e].t.getTime() + 3600000))}` : ', lasting past the next 12 hours';
  return s === 0 ? `${what} now${end} (up to ${max}%).` : `${what} starting around ${at(hrs[s].t)}${end} (up to ${max}%).`;
};

// Current airport reports from Iowa State's IEM, which is up to date within minutes (the
// api.weather.gov station feed ran over an hour behind on 2026-11-23 and showed drizzle
// that had already stopped). Same rules as index.html rainNow.
window.STATION_PLACES = { DCU: 'Decatur', HSV: 'Huntsville', MDQ: 'Madison County', MSL: 'Muscle Shoals',
  '9A4': 'Courtland', CMD: 'Cullman', '8A1': 'Guntersville', BFZ: 'Albertville', '4A6': 'Scottsboro',
  '4A9': 'Fort Payne', '1M4': 'Haleyville', GZS: 'Pulaski, TN', FYM: 'Fayetteville, TN', BGF: 'Winchester, TN',
  '2M2': 'Lawrenceburg, TN', THA: 'Tullahoma, TN', SYI: 'Shelbyville, TN', LUG: 'Lewisburg, TN' };
// 2026-12-06: when Iowa State doesn't answer within 6 s, the same rows come from the NWS station
// feed (it can run behind, so it's only the backup).
async function nbwxNwsStations() {
  const ids = Object.keys(window.STATION_PLACES || {});
  const rows = await Promise.all(ids.map(id =>
    fetch(`https://api.weather.gov/stations/K${id}/observations/latest`, { headers: { Accept: 'application/geo+json' } })
      .then(r => (r.ok ? r.json() : null)).catch(() => null)
      .then(j => {
        if (!j || !j.properties || !j.properties.timestamp) return null;
        const p = j.properties, c = (j.geometry || {}).coordinates || [];
        const place = window.STATION_PLACES[id] || id;
        return { station: id, name: place, state: /, TN$/.test(place) ? 'TN' : 'AL', utc_valid: p.timestamp,
                 wxcodes: (p.presentWeather || []).map(w => w.rawString || '').join(' '), lat: c[1], lon: c[0] };
      })));
  return rows.filter(Boolean);
}
function nbwxFetchTimeout(url, ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return fetch(url, { signal: c.signal }).finally(() => clearTimeout(t));
}
window.stationsNow = async function () {
  const nets = await Promise.all(['AL_ASOS', 'TN_ASOS'].map(n =>
    nbwxFetchTimeout(`https://mesonet.agron.iastate.edu/api/1/currents.json?network=${n}`, 6000)
      .then(r => (r.ok ? r.json() : {})).catch(() => ({}))));
  const rows = nets.flatMap(j => j.data || []);
  return rows.length ? rows : nbwxNwsStations();
};
// 'Light rain', 'Thunderstorms'... for an IEM current report, or null. Only a station's
// newest report counts, and only if it's under 60 minutes old; mist (BR) and vicinity-only
// showers (VCSH) don't count, so radar echoes that never reach the ground can't trigger it.
window.precipNow = function (row) {
  if (!row || !row.utc_valid || Date.now() - new Date(row.utc_valid) > 60 * 60000) return null;
  const raw = row.wxcodes || '';
  if (!/DZ|RA|SN|PL|GR|GS|TS|UP/.test(raw)) return null;
  const what = /TS/.test(raw) ? 'Thunderstorms' : /FZ(RA|DZ)/.test(raw) ? 'Freezing rain'
    : /SN/.test(raw) ? 'Snow' : /PL|GR|GS/.test(raw) ? 'Sleet or hail'
    : /DZ/.test(raw) && !/RA/.test(raw) ? 'Drizzle' : 'Rain';
  return /(^|\s)-/.test(raw) && what !== 'Thunderstorms' ? 'Light ' + what.toLowerCase() : what;
};
// hits: [{what, place, t}] from the town's nearest stations; forecast: the rainTiming() sentence.
window.rainNowText = function (hits, forecast) {
  if (/ now[,( ]/.test(forecast)) return forecast;          // the forecast already says it's raining now
  // Lead with the most serious thing reported, then mention the rest, so a storm in one town
  // and light rain in another don't read as storms in both.
  const ORDER = ['Thunderstorms', 'Freezing rain', 'Light freezing rain', 'Sleet or hail', 'Light sleet or hail',
    'Snow', 'Rain', 'Light snow', 'Light rain', 'Drizzle', 'Light drizzle'];
  const rank = w => (ORDER.indexOf(w) < 0 ? 99 : ORDER.indexOf(w));
  const groups = [];
  hits.slice().sort((a, b) => rank(a.what) - rank(b.what)).forEach(h => {
    const g = groups.find(x => x.what === h.what);
    if (!g) groups.push({ what: h.what, places: [h.place] });
    else if (!g.places.includes(h.place)) g.places.push(h.place);
  });
  // Say when, not "right now": a station may report only every 20-60 minutes, and a passing
  // sprinkle can show up in one report and be gone by the next (Courtland, 2026-11-23).
  const at = hits.length === 1
    ? 'at ' + hits[0].t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' })
    : 'in the last hour';
  const inPlaces = p => (p.length > 2 ? 'at several nearby weather stations' : 'in ' + p.join(' and '));
  let lead = `${groups[0].what} reported ${inPlaces(groups[0].places)} ${at}.`;
  const rest = groups.slice(1);
  if (rest.length) lead += ` ${rest.length === 1 ? rest[0].what : 'Rain'} also reported ${inPlaces(rest.flatMap(g => g.places))}.`;
  return /^No rain expected/.test(forecast)
    ? `${lead} The forecast doesn't expect any more rain in the next 12 hours.`
    : `${lead} ${forecast}`;
};

// Shared script for the town pages (towns/*.html). Each page sets
// data-name, data-lat and data-lon on <body>.
(() => {
  const { name, lat, lon } = document.body.dataset;
  const NWS = { headers: { Accept: 'application/geo+json' } };
  const $ = id => document.getElementById(id);
  const f = c => Math.round(c * 9 / 5 + 32);

  function alertColor(ev) {
    // NWS colors (weather.gov/help-map), same shades as the stream ticker (2026-11-28). Keep the 4 copies in sync:
    // index.html, alertas.html, town.js, lite.html.
    const C = {"Areal Flood Advisory":"#00FF7F","Areal Flood Warning":"#00FF00","Areal Flood Watch":"#439768","Avalanche Advisory":"#CD853F","Avalanche Warning":"#1E90FF","Avalanche Watch":"#F4A460","Blizzard Warning":"#FF4500","Blowing Dust Advisory":"#BDB76B","Blowing Dust Warning":"#FFE4C4","Coastal Flood Advisory":"#7CFC00","Coastal Flood Warning":"#389738","Cold Weather Advisory":"#AFEEEE","Dense Fog Advisory":"#A9B8C8","Dense Smoke Advisory":"#F0E68C","Dust Advisory":"#BDB76B","Dust Storm Warning":"#FFE4C4","Excessive Heat Warning":"#D550A4","Excessive Heat Watch":"#B97373","Extreme Cold Warning":"#5E80E6","Extreme Cold Watch":"#5F9EA0","Extreme Heat Warning":"#D550A4","Extreme Heat Watch":"#B97373","Extreme Wind Warning":"#FFF0DD","Fire Weather Watch":"#FFDEAD","Flash Flood Emergency":"#FF2626","Flash Flood Warning":"#C96464","Flash Flood Watch":"#439768","Flood Advisory":"#00FF7F","Flood Statement":"#00FF00","Flood Warning":"#00FF00","Flood Watch":"#439768","Freeze Warning":"#887BD7","Freeze Watch":"#00FFFF","Frost Advisory":"#6495ED","Hard Freeze Warning":"#B959E2","Hard Freeze Watch":"#5E80E6","Hazardous Weather Outlook":"#EEE8AA","Heat Advisory":"#FF7F50","High Wind Warning":"#DAA520","High Wind Watch":"#B8860B","Hurricane Warning":"#E54F6D","Hurricane Watch":"#FF00FF","Hydrologic Outlook":"#90EE90","Ice Storm Warning":"#B966B9","Lake Effect Snow Warning":"#1A9797","Red Flag Warning":"#FF1493","Severe Thunderstorm Warning":"#FFA500","Severe Thunderstorm Watch":"#DB7093","Short Term Forecast":"#98FB98","Snow Squall Warning":"#D550A4","Special Marine Warning":"#FFA500","Special Weather Statement":"#FFE4B5","Storm Surge Warning":"#C450F9","Storm Surge Watch":"#DB7FF7","Tornado Emergency":"#8B00FF","Tornado Warning (confirmed)":"#FF1493","Tornado Warning":"#FF2626","Tornado Watch":"#FFFF00","Tropical Storm Warning":"#C96464","Tropical Storm Watch":"#F08080","Tsunami Advisory":"#D2691E","Tsunami Warning":"#FD6347","Tsunami Watch":"#FF00FF","Wind Advisory":"#D2B48C","Wind Chill Advisory":"#AFEEEE","Wind Chill Warning":"#5E80E6","Wind Chill Watch":"#5F9EA0","Winter Storm Warning":"#FF69B4","Winter Storm Watch":"#4F88B8","Winter Weather Advisory":"#8270EF"};
    if (C[ev]) return C[ev];
    const k = Object.keys(C).find(n => ev.toLowerCase().includes(n.toLowerCase()));
    return k ? C[k] : '#8a99ad';
  }
  const rank = ev => /emergency/i.test(ev) ? 0 : /^tornado warning/i.test(ev) ? 1 : /warning/i.test(ev) ? 2 : /watch/i.test(ev) ? 3 : 4;

  async function loadAlerts() {
    const box = $('t-alerts');
    try {
      const d = await (await fetch(`https://api.weather.gov/alerts/active?point=${lat},${lon}`, NWS)).json();
      const list = (d.features || []).map(x => nbwxTornadoTier(x.properties)).filter(p => p.messageType !== 'Cancel').sort((a, b) => rank(a.event) - rank(b.event));
      box.textContent = '';
      if (!list.length) {
        const p = document.createElement('p'); p.className = 'ok'; p.textContent = `No warnings, watches or advisories for ${name} right now.`;
        box.append(p); return;
      }
      list.forEach(p => {
        const el = document.createElement('details'); el.className = 'alert'; el.style.setProperty('--k', alertColor(p.event));
        const s = document.createElement('summary');
        const b = document.createElement('b'); b.textContent = p.event;
        const t = document.createElement('small'); t.textContent = 'Until ' + new Date(p.ends || p.expires).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
        s.append(b, t);
        const body = document.createElement('p'); body.textContent = (p.description || '').replace(/\s*\n\s*/g, ' ');
        el.append(s, body); box.append(el);
      });
    } catch (e) { box.innerHTML = '<p>Alerts are unavailable right now.</p>'; }
  }

  let pt = null;
  async function point() {
    if (!pt) pt = (await (await fetch(`https://api.weather.gov/points/${lat},${lon}`, NWS)).json()).properties;
    return pt;
  }

  async function loadNow() {
    try {
      const p = await point();
      // Nearest station first, but skip ones that are down or reporting stale/empty data.
      const sts = (await (await fetch(p.observationStations, NWS)).json()).features.slice(0, 4);
      let st = null, o = null;
      for (const s of sts) {
        try {
          const r = await fetch(s.id + '/observations/latest', NWS);
          if (!r.ok) continue;
          const ob = (await r.json()).properties;
          if (!ob || ob.temperature?.value == null || Date.now() - new Date(ob.timestamp) > 3 * 3600000) continue;
          st = s; o = ob; break;
        } catch (e) {}
      }
      if (!o) throw new Error('no station');
      const t = o.temperature && o.temperature.value;
      if (t != null) $('t-temp').textContent = f(t) + '°';
      $('t-desc').textContent = o.textDescription || '';
      const ws = o.windSpeed && o.windSpeed.value;
      $('t-wind').textContent = ws == null ? '--' : ws < 1 ? 'Calm' : Math.round(ws * 0.621371) + ' mph';
      const rh = o.relativeHumidity && o.relativeHumidity.value;
      $('t-rh').textContent = rh == null ? '--' : Math.round(rh) + '%';
      const fl = (o.heatIndex && o.heatIndex.value) ?? (o.windChill && o.windChill.value) ?? t;
      $('t-feel').textContent = fl == null ? '--' : f(fl) + '°';
      $('t-station').textContent = st.properties.name;
    } catch (e) { $('t-desc').textContent = 'Current conditions unavailable'; }
  }

  // Rain actually falling at the town's nearest official stations (up to 3, within 25 miles).
  async function rainNearby() {
    const rad = d => d * Math.PI / 180;
    const miles = r => 3959 * 2 * Math.asin(Math.sqrt(Math.sin(rad(r.lat - lat) / 2) ** 2
      + Math.cos(rad(lat)) * Math.cos(rad(r.lat)) * Math.sin(rad(r.lon - lon) / 2) ** 2));
    const near = (await window.stationsNow()).filter(r => r.lat != null && r.lon != null)
      .map(r => [miles(r), r]).filter(([d]) => d <= 25).sort((a, b) => a[0] - b[0]).slice(0, 3);
    return near.map(([, r]) => {
      const what = window.precipNow(r);
      if (!what) return null;
      const place = window.STATION_PLACES[r.station]
        || (r.name || r.station).split('/')[0].toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) + (r.state === 'TN' ? ', TN' : '');
      return { what, place, t: new Date(r.utc_valid) };
    }).filter(Boolean);
  }

  async function loadForecast() {
    const box = $('t-fc');
    try {
      const p = await point();
      const [fc, hr] = await Promise.all([fetch(p.forecast, NWS).then(r => r.json()), fetch(p.forecastHourly, NWS).then(r => r.json())]);
      const rainFc = window.rainTiming ? window.rainTiming(hr.properties.periods) : '';
      $('t-rain').textContent = rainFc;
      if (rainFc) rainNearby().then(h => { if (h.length) $('t-rain').textContent = window.rainNowText(h, rainFc); }).catch(() => {});
      box.textContent = '';
      fc.properties.periods.slice(0, 14).forEach(d => {
        const el = document.createElement('div'); el.className = 'fcd' + (d.isDaytime ? '' : ' night');
        const n = document.createElement('div'); n.className = 'n'; n.textContent = d.name;
        const img = document.createElement('img'); img.src = d.icon; img.alt = ''; img.width = 56; img.height = 56; img.loading = 'lazy';
        const t = document.createElement('div'); t.className = 't'; t.textContent = d.temperature + '°';
        const s = document.createElement('div'); s.className = 's'; s.textContent = d.shortForecast;
        const pop = d.probabilityOfPrecipitation && d.probabilityOfPrecipitation.value;
        if (pop) { const r = document.createElement('div'); r.className = 'pop'; r.textContent = pop + '% rain'; el.append(n, img, t, s, r); }
        else el.append(n, img, t, s);
        el.title = d.detailedForecast;
        box.append(el);
      });
    } catch (e) { box.innerHTML = '<p>Forecast unavailable right now.</p>'; }
  }

  // 2026-12-06: Iowa State's radar tiles went down mid-outbreak and the radar here went blank.
  // nbwxIemUp() checks them (once per 2 minutes); when they're down the radar comes from NOAA's
  // national mosaic instead (latest picture only -- NOAA's has no 5-minute loop frames).
  const NBWX_IEM_PROBE = 'https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/6/16/25.png';
  let _nbwxIemCheck = null;
  function nbwxIemUp() {
    if (_nbwxIemCheck && Date.now() - _nbwxIemCheck.t < 120000) return _nbwxIemCheck.p;
    const p = new Promise(res => {
      const img = new Image();
      const to = setTimeout(() => { img.onload = img.onerror = null; res(false); }, 6000);
      img.onload = () => { clearTimeout(to); res(true); };
      img.onerror = () => { clearTimeout(to); res(false); };
      img.src = NBWX_IEM_PROBE + '?' + Date.now();
    });
    _nbwxIemCheck = { t: Date.now(), p };
    return p;
  }
  function nbwxNoaaRadarLayer(opts) {
    return L.tileLayer.wms('https://opengeo.ncep.noaa.gov/geoserver/conus/ows', Object.assign({
      layers: 'conus_bref_qcd', format: 'image/png', transparent: true, version: '1.3.0' }, opts));
  }

  function initRadar() {
    if (!window.L) return;
    const map = L.map('t-radar', { scrollWheelZoom: false, zoomSnap: 0.5 }).setView([+lat, +lon], 9);
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      maxNativeZoom: 16, attribution: 'Esri | Radar: Iowa Environmental Mesonet' }).addTo(map);
    map.createPane('labels'); map.getPane('labels').style.zIndex = 650; map.getPane('labels').style.pointerEvents = 'none';
    L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { pane: 'labels' }).addTo(map);
    let radar = null;
    const refresh = async () => {
      const slot = Math.floor(Date.now() / 300000);
      const next = ((await nbwxIemUp())
        ? L.tileLayer(`https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png?${slot}`, { opacity: 0.75 })
        : nbwxNoaaRadarLayer({ opacity: 0.75, _t: slot })).addTo(map);
      if (radar) setTimeout(((old) => () => map.removeLayer(old))(radar), 1500);
      radar = next;
    };
    refresh(); setInterval(refresh, 300000);
    L.circleMarker([+lat, +lon], { radius: 6, color: '#33d6ff', weight: 2, fillOpacity: 0.4 }).addTo(map).bindTooltip(name);
  }

  // Share
  const shareBtn = $('t-share');
  if (shareBtn) shareBtn.addEventListener('click', async () => {
    const data = { title: document.title, text: `Live radar, alerts and forecast for ${name}`, url: location.href };
    if (navigator.share) { try { await navigator.share(data); } catch (e) {} }
    else { $('t-share-links').hidden = false; }
  });

  loadAlerts(); loadNow(); loadForecast();
  const io = new IntersectionObserver((en, o) => { if (en.some(e => e.isIntersecting)) { o.disconnect(); initRadar(); } }, { rootMargin: '400px' });
  io.observe($('t-radar'));
  setInterval(loadAlerts, 120000); setInterval(loadNow, 600000); setInterval(loadForecast, 1800000);
})();
