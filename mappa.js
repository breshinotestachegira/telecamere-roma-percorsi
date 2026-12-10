'use strict';

const categories = {
  red: ['PhotoRed', '#b12b3b', 'R'], speed: ['Velocità', '#a05013', 'V'],
  ztl: ['ZTL', '#214fa6', 'Z'], bus: ['Bus', '#196c58', 'B'], vam: ['VAM', '#654599', 'M'],
};
const states = {confirmed: 'Esercizio attestato da fonte ufficiale', inventory: 'Censita · esercizio da verificare', planned: 'Annunciata o in verifica'};
const catalog = globalThis.ROMA_CATALOGO;
const get = id => document.getElementById(id);
const controls = {route: get('route'), status: get('route-status'), directions: get('instructions'), search: get('search')};
const routeAPI = 'https://valhalla1.openstreetmap.de/route';
const greenAccessKey = 'roma-telecamere-fascia-verde-accesso';
const center = [41.8999, 12.5023];
const latM = 111320;
const lonM = latitude => latM * Math.cos(latitude * Math.PI / 180);

if (!catalog || !globalThis.L || !globalThis.ROMA_ZONE?.length) throw new Error('Dati della mappa non disponibili.');

const map = L.map('map', {zoomControl: false, scrollWheelZoom: false}).setView(center, 12);
L.control.zoom({position: 'topright'}).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · <a href="https://www.openstreetmap.org/fixthemap">Correggi la mappa</a>',
}).addTo(map);

const cameraLayer = L.layerGroup().addTo(map);
const avoidLayer = L.layerGroup().addTo(map);
const navigationLayer = L.layerGroup().addTo(map);
const endpoints = [null, null];
const endpointMarkers = [null, null];
const markerById = new Map();
const enabled = new Set(Object.keys(categories));
let choosing = null;
let pending = null;
let currentTrack = null;
let positionRequest = null;

const greenAccess = get('green-access');
try { greenAccess.checked = localStorage.getItem(greenAccessKey) === '1'; } catch { /* Browser storage is optional. */ }

function element(tag, value = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

function simpleText(value) {
  return value.toLocaleLowerCase('it').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function displayDate(value) {
  return value ? new Date(`${value}T12:00:00`).toLocaleDateString('it-IT') : 'non indicata';
}

function popupFor(item) {
  const popup = element('div', '', 'popup');
  popup.append(element('strong', item.name), element('p', `${categories[item.type][0]} · ${states[item.state]}`));
  if (item.direction) popup.append(element('p', `Verso ${item.direction}`));
  if (item.municipality) popup.append(element('p', item.municipality));
  if (item.code) popup.append(element('p', item.code));
  popup.append(element('p', item.note));
  const source = element('a', 'Fonte della postazione');
  source.href = item.source;
  source.target = '_blank';
  source.rel = 'noopener';
  popup.append(source);
  const message = item.state === 'planned' ? 'Impianto in progetto. Il divieto stradale può già essere in vigore.' :
    item.type === 'ztl' ? 'L’esclusione segue gli orari della zona.' : 'La mappa cerca di evitare questa postazione e la segnala se il percorso le passa vicino.';
  popup.append(element('p', message, 'muted'));
  return popup;
}

function render() {
  const matches = simpleText(controls.search.value.trim()).split(/\s+/).filter(Boolean);
  const area = get('area').value;
  const visible = catalog.items.filter(item => {
    if (!enabled.has(item.type) || (item.state === 'planned' && !get('show-plans').checked)) return false;
    if ((area === 'rome' && item.municipality) || (area === 'metro' && !item.municipality)) return false;
    const label = simpleText([item.name, item.group, item.code, item.direction, item.municipality].join(' '));
    return matches.every(word => label.includes(word));
  });
  cameraLayer.clearLayers();
  markerById.clear();
  for (const item of visible) {
    const [, color, symbol] = categories[item.type];
    const style = item.state === 'planned' ? 'post-marker planned' : 'post-marker';
    const icon = L.divIcon({className: style, iconSize: [21, 21], html: `<span style="background:${color};position:absolute;inset:0;border-radius:inherit;display:grid;place-items:center">${symbol}</span>`});
    const marker = L.marker([item.lat, item.lon], {icon, title: item.name, zIndexOffset: item.type === 'red' ? 100 : 0})
      .bindPopup(() => popupFor(item)).addTo(cameraLayer);
    markerById.set(item.id, marker);
    if (item.axis) L.polyline(item.axis, {color, weight: 4, dashArray: '6 5', opacity: .8})
      .bindPopup(() => popupFor(item)).addTo(cameraLayer);
  }
  get('count').textContent = `${visible.length} visibili`;
  const list = get('locations');
  list.replaceChildren();
  for (const item of visible.slice(0, 40)) {
    const entry = element('li');
    const button = element('button', item.name);
    button.append(element('small', [categories[item.type][0], item.direction ? `verso ${item.direction}` : '', item.state === 'planned' ? 'progetto' : ''].filter(Boolean).join(' · ')));
    button.onclick = () => {
      map.setView([item.lat, item.lon], Math.max(map.getZoom(), 16));
      markerById.get(item.id)?.openPopup();
    };
    entry.append(button);
    list.append(entry);
  }
  if (visible.length > 40) list.append(element('li', 'Cerca una via per restringere l’elenco.', 'muted'));
}

function exclusionAreas(item) {
  const radius = item.type === 'bus' || item.type === 'vam' ? Math.min(item.radius, 45) : item.radius;
  const dy = radius / latM;
  const dx = radius / lonM(item.lat);
  if (!item.axis) return [{lat: item.lat, lon: item.lon, dx, dy}];
  return item.axis.slice(1).map(([lat, lon], index) => {
    const [previousLat, previousLon] = item.axis[index];
    return {lat: (lat + previousLat) / 2, lon: (lon + previousLon) / 2,
      dx: dx + Math.abs(lon - previousLon) / 2, dy: dy + Math.abs(lat - previousLat) / 2};
  });
}

function exclusionRing(area) {
  const {lat, lon, dx, dy} = area;
  return [[lon - dx, lat - dy], [lon + dx, lat - dy], [lon + dx, lat + dy], [lon - dx, lat + dy], [lon - dx, lat - dy]];
}

function decodeShape(encoded) {
  const coordinates = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  function offset() {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      if (index >= encoded.length || shift > 30) throw new Error('Geometria del percorso incompleta.');
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  }
  while (index < encoded.length) {
    lat += offset();
    lon += offset();
    coordinates.push([lat / 1e6, lon / 1e6]);
  }
  return coordinates;
}

function segmentCrossesZone(a, b, point) {
  const latitudeScale = 1 / point.dy;
  const longitudeScale = 1 / point.dx;
  const x = (a[1] - point.lon) * longitudeScale;
  const y = (a[0] - point.lat) * latitudeScale;
  const dx = (b[1] - a[1]) * longitudeScale;
  const dy = (b[0] - a[0]) * latitudeScale;
  let enter = 0;
  let leave = 1;
  for (const [value, delta] of [[x, dx], [y, dy]]) {
    if (delta === 0) {
      if (Math.abs(value) > 1) return false;
      continue;
    }
    const near = (-1 - value) / delta;
    const far = (1 - value) / delta;
    enter = Math.max(enter, Math.min(near, far));
    leave = Math.min(leave, Math.max(near, far));
    if (enter > leave) return false;
  }
  return true;
}

function areaFor(ring, box) {
  const lons = ring.map(point => point[0]);
  const lats = ring.map(point => point[1]);
  return {ring, box, west: Math.min(...lons), east: Math.max(...lons), south: Math.min(...lats), north: Math.max(...lats)};
}

function areasFor(item) {
  return exclusionAreas(item).map(box => areaFor(exclusionRing(box), box));
}

const fixedItems = catalog.items.filter(item => item.state !== 'planned' &&
  (item.type !== 'ztl' || ['Fori Imperiali', 'Villa Borghese'].includes(item.group)));
const fixedExclusions = fixedItems.map(item => ({id: item.id, name: item.name, areas: areasFor(item), restricted: item.type === 'ztl'}));
const restrictedAccess = fixedExclusions.filter(zone => zone.restricted);
const cameraExclusions = fixedExclusions.filter(zone => !zone.restricted);
const scheduledExclusions = globalThis.ROMA_ZONE.map(zone => ({
  ...zone, areas: zone.rings.map(ring => areaFor(ring)),
}));
scheduledExclusions.push(
  {id: 'appia', name: 'Appia Antica', areas: appiaRoads.flatMap(axis => areasFor({axis, lat: axis[0][0], radius: 25}))},
  {id: 'tangenziale', name: 'Tangenziale Est (chiusura notturna)', areas: catalog.items.filter(item => item.group === 'Tangenziale Est').flatMap(areasFor)},
);

function scheduleFor(start, duration = 0) {
  const active = ztlDuring(start, duration);
  return scheduledExclusions.filter(zone => active.has(zone.id) && (zone.id !== 'fascia-verde' || !greenAccess.checked));
}

function refreshZtlSummary() {
  const active = scheduleFor(Date.now());
  get('ztl-summary').textContent = active.length ? `ZTL e divieti adesso: ${active.map(zone => zone.name).join(', ')}.` :
    'Nessuna ZTL con orario attivo adesso. Il calcolo verifica anche la durata del viaggio.';
  avoidLayer.clearLayers();
  for (const zone of active) {
    for (const {ring} of zone.areas) {
      L.polygon(ring.map(([lon, lat]) => [lat, lon]), {
        color: '#762e76', opacity: .7, fillOpacity: zone.id === 'fascia-verde' ? .05 : .12, weight: 2, interactive: false,
      }).addTo(avoidLayer);
    }
  }
}

function pointInRing(lat, lon, ring) {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const [x0, y0] = ring[i - 1];
    const [x1, y1] = ring[i];
    if ((y0 > lat) !== (y1 > lat) && lon < x0 + (x1 - x0) * (lat - y0) / (y1 - y0)) inside = !inside;
  }
  return inside;
}

function linesIntersect(x0, y0, x1, y1, x2, y2, x3, y3) {
  if (Math.max(x0, x1) < Math.min(x2, x3) || Math.max(x2, x3) < Math.min(x0, x1) ||
      Math.max(y0, y1) < Math.min(y2, y3) || Math.max(y2, y3) < Math.min(y0, y1)) return false;
  const sideA = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
  const sideB = (x1 - x0) * (y3 - y0) - (y1 - y0) * (x3 - x0);
  const sideC = (x3 - x2) * (y0 - y2) - (y3 - y2) * (x0 - x2);
  const sideD = (x3 - x2) * (y1 - y2) - (y3 - y2) * (x1 - x2);
  return (sideA <= 0 && sideB >= 0 || sideA >= 0 && sideB <= 0) &&
    (sideC <= 0 && sideD >= 0 || sideC >= 0 && sideD <= 0);
}

function hitsArea(a, b, area) {
  if (Math.max(a[1], b[1]) < area.west || Math.min(a[1], b[1]) > area.east ||
      Math.max(a[0], b[0]) < area.south || Math.min(a[0], b[0]) > area.north) return false;
  if (area.box) return segmentCrossesZone(a, b, area.box);
  if (pointInRing(a[0], a[1], area.ring)) return true;
  return area.ring.some(([lon, lat], index) => {
    if (!index) return false;
    const [previousLon, previousLat] = area.ring[index - 1];
    return linesIntersect(a[1], a[0], b[1], b[0], previousLon, previousLat, lon, lat);
  });
}

function crossingExclusions(geometry, exclusions) {
  return exclusions.filter(({areas}) => areas.some(area =>
    geometry.some((point, index) => index > 0 && hitsArea(geometry[index - 1], point, area))));
}

function includesPoint(zone, point) {
  return zone.areas.some(area => hitsArea(point, point, area));
}

function activeRestrictions(start, duration) {
  return [...scheduleFor(start, duration), ...restrictedAccess];
}

function endpointMessage(zone, index) {
  const position = index ? 'L’arrivo è' : 'La partenza è';
  return zone.id === 'fascia-verde' ?
    `${position} nella Fascia Verde in vigore. Se il veicolo può circolare, seleziona l’opzione Fascia Verde e ricalcola.` :
    `${position} in ${zone.name}, dove il transito risulta limitato per questo viaggio.`;
}

function routeStatus(message = '', level = '') {
  controls.status.textContent = message;
  controls.status.dataset.level = level;
}

function resetRoute() {
  pending?.abort();
  pending = null;
  navigationLayer.clearLayers();
  controls.directions.hidden = true;
  currentTrack = null;
  get('route-navigation').hidden = true;
  get('route-exceptions').hidden = true;
  controls.route.disabled = endpoints.some(p => !p);
  routeStatus();
}

function setPicking(index) {
  choosing = index;
  get('map').classList.toggle('picking', choosing !== null);
  for (const button of document.querySelectorAll('[data-pick]')) button.setAttribute('aria-pressed', Number(button.dataset.pick) === choosing);
  get('picking').textContent = choosing === 0 ? 'Tocca la partenza sulla mappa.' : choosing === 1 ? 'Tocca l’arrivo sulla mappa.' : endpoints.every(Boolean) ? 'Percorso pronto da calcolare.' : 'Scegli i due punti toccando la mappa.';
}

function placeEndpoint(index, point) {
  if (index === 0) cancelPositionRequest();
  endpoints[index] = [point.lat, point.lng];
  endpointMarkers[index]?.remove();
  const icon = L.divIcon({className: 'endpoint-marker', iconSize: [24, 24], html: index === 0 ? 'A' : 'B'});
  endpointMarkers[index] = L.marker(endpoints[index], {icon, zIndexOffset: 1500, title: index === 0 ? 'Partenza' : 'Arrivo'}).addTo(map);
  resetRoute();
  setPicking(index === 0 && !endpoints[1] ? 1 : null);
}

async function requestTrips(points, polygons, cutoff, signal) {
  const request = {
    locations: points.map(([lat, lon]) => ({lat, lon, radius: cutoff, search_cutoff: cutoff})),
    costing: 'auto', units: 'kilometers', language: 'it-IT', alternates: 2,
  };
  if (polygons.length) request.exclude_polygons = polygons;
  const response = await fetch(routeAPI, {
    method: 'POST', headers: {'Content-Type': 'application/json', 'X-Client-Id': 'roma-telecamere-uso-personale'},
    signal, body: JSON.stringify(request),
  });
  if (response.status === 429) throw new Error('Motore di calcolo occupato. Riprova tra poco.');
  if (response.status >= 500) throw new Error('Il motore di calcolo è temporaneamente indisponibile.');
  const data = await response.json();
  if (!response.ok) {
    if ([170, 171, 172, 173, 440, 441, 442, 443].includes(data.error_code) || polygons.length) return [];
    throw new Error('Il motore non ha potuto collegare partenza e arrivo alla rete stradale.');
  }
  return [data.trip, ...(data.alternates || []).map(alternate => alternate.trip)].filter(Boolean);
}

function metresBetween(a, b) {
  return Math.hypot((a[0] - b[0]) * latM, (a[1] - b[1]) * lonM(a[0]));
}

function perimeter(ring) {
  let total = 0;
  for (let i = 1; i < ring.length; i++) {
    const [lon, lat] = ring[i];
    const [previousLon, previousLat] = ring[i - 1];
    total += metresBetween([lat, lon], [previousLat, previousLon]);
  }
  return total;
}

function entryRings(area, geometry) {
  const rings = [];
  let entered = false;
  for (let i = 1; i < geometry.length; i++) {
    let a = geometry[i - 1], b = geometry[i];
    const crossing = hitsArea(a, b, area);
    if (crossing && !entered) {
      // Individua l'ingresso sul segmento, anche se il grafo ha pochi vertici.
      while (metresBetween(a, b) > 4) {
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (hitsArea(a, mid, area)) b = mid;
        else a = mid;
      }
      const [lat, lon] = b;
      rings.push(exclusionRing({lat, lon, dy: 28 / latM, dx: 28 / lonM(lat)}));
    }
    entered = crossing;
  }
  return rings;
}

function routingPolygons(excluded, geometry) {
  // Il servizio limita la somma dei perimetri. Controlliamo comunque i confini interi sulla traccia.
  const polygons = [];
  let remaining = 9600;
  for (const area of excluded.flatMap(zone => zone.areas)) {
    const size = perimeter(area.ring);
    const options = size <= remaining ? [area.ring] : entryRings(area, geometry);
    for (const ring of options) {
      const cost = ring === area.ring ? size : perimeter(ring);
      if (cost > remaining) break;
      remaining -= cost;
      polygons.push(ring);
    }
  }
  return polygons;
}

function inspectTrip(trip, points, departure) {
  if (!trip.summary || !Array.isArray(trip.legs) || trip.legs.some(leg => typeof leg.shape !== 'string')) return null;
  const geometry = trip.legs.flatMap(leg => decodeShape(leg.shape));
  const {time, length} = trip.summary;
  if (geometry.length < 2 || !Number.isFinite(time) || time < 0 || !Number.isFinite(length)) return null;
  const connected = [points[0], ...geometry, points[1]];
  return {
    trip, geometry, points, time,
    restricted: crossingExclusions(connected, activeRestrictions(departure, time)),
    cameras: crossingExclusions(connected, cameraExclusions),
  };
}

function compareTrips(a, b) {
  return a.restricted.length - b.restricted.length || a.cameras.length - b.cameras.length || a.time - b.time;
}

function displayTrip(route, original) {
  const {trip, geometry, points, time, cameras} = route;
  const adjusted = points.map((point, index) => metresBetween(point, original[index]));
  const snapped = [geometry[0], geometry.at(-1)].map((point, index) => metresBetween(point, points[index]));
  const amber = cameras.length || adjusted.some(Boolean);
  const path = L.polyline(geometry, {color: amber ? '#ad590e' : '#2056ce', weight: 5, opacity: .94, interactive: false}).addTo(navigationLayer);
  const notes = [];
  for (const [index, distance] of adjusted.entries()) {
    const side = index ? 'Arrivo' : 'Partenza';
    const roadPoint = index ? geometry.at(-1) : geometry[0];
    if (distance || snapped[index] > 45) {
      const label = `${side} su strada accessibile`;
      L.circleMarker(roadPoint, {radius: 7, color: '#ad590e', fillOpacity: .8}).bindTooltip(label).addTo(navigationLayer);
      notes.push(`${label}, a circa ${Math.round(metresBetween(roadPoint, original[index]))} m in linea d’aria dal punto scelto.`);
    }
  }
  const bounds = path.getBounds().extend(original[0]).extend(original[1]);
  map.fitBounds(bounds, {padding: [28, 28], maxZoom: 16});
  const km = trip.summary.length.toLocaleString('it-IT', {maximumFractionDigits: 1});
  const minutes = Math.max(1, Math.round(time / 60));
  const outcome = cameras.length ? `alternativa con ${cameras.length} ${cameras.length === 1 ? 'postazione lungo il tragitto' : 'postazioni lungo il tragitto'}` :
    adjusted.some(Boolean) ? 'percorso fino a un punto accessibile' : 'verificato per tutte le esclusioni';
  routeStatus(`${km} km · circa ${minutes} min · ${outcome}`, amber ? 'warning' : 'ok');
  const details = get('route-exceptions');
  get('exceptions-list').replaceChildren(...[...notes, ...cameras.map(zone => zone.name)].map(note => element('li', note)));
  details.hidden = !notes.length && !cameras.length;
  details.open = !details.hidden;
  const directions = trip.legs.flatMap(leg => leg.maneuvers || []);
  get('maneuvers').replaceChildren(...directions.map(step => element('li', step.instruction)));
  controls.directions.hidden = !directions.length;
  currentTrack = route;
  get('route-navigation').hidden = false;
}

function nearbyEndpoint(route, index, blocked) {
  const point = route.points[index];
  if (!blocked.some(zone => includesPoint(zone, point))) return point;
  const shape = index === 0 ? route.geometry : [...route.geometry].reverse();
  let clear = 0;
  for (let i = 1; i < shape.length; i++) {
    const previous = shape[i - 1];
    const candidate = shape[i];
    if (blocked.some(zone => zone.areas.some(area => hitsArea(previous, candidate, area)))) {
      clear = 0;
      continue;
    }
    clear += metresBetween(previous, candidate);
    if (clear >= 30 && metresBetween(candidate, point) <= 1500) return candidate;
  }
}

async function calculate() {
  if (pending || endpoints.some(point => !point)) return;
  resetRoute();
  const controller = new AbortController();
  pending = controller;
  controls.route.disabled = true;
  routeStatus('Cerco il percorso che evita più postazioni…');
  const original = [...endpoints];
  const departure = Date.now();
  const timer = setTimeout(() => controller.abort('timeout'), 30000);
  let best = null, reference = null;
  let calls = 0;
  const tried = new Set();
  async function search(points, exclusions, cutoff = 100, hint = best || reference) {
    const polygons = routingPolygons(exclusions, hint?.geometry || []);
    const key = JSON.stringify([points, cutoff, polygons]);
    if (tried.has(key) || calls >= 8) return [];
    tried.add(key);
    calls++;
    const trips = await requestTrips(points, polygons, cutoff, controller.signal);
    if (pending !== controller) return [];
    const routes = trips.map(trip => inspectTrip(trip, points, departure)).filter(Boolean).sort(compareTrips);
    const available = routes.find(route => !route.restricted.length);
    if (available && (!best || compareTrips(available, best) < 0)) best = available;
    return routes;
  }
  try {
    let candidates = await search(original, []);
    if (!candidates.length) candidates = await search(original, [], 180);
    reference = candidates[0];
    const necessary = new Map();
    for (let attempt = 0; !best && reference && attempt < 2; attempt++) {
      if (original.some(point => reference.restricted.some(zone => includesPoint(zone, point)))) break;
      for (const zone of reference.restricted) necessary.set(zone.id, zone);
      candidates = await search(original, [...necessary.values()]);
      if (!candidates.length) break;
      reference = candidates[0];
    }
    if (best?.cameras.length) {
      routeStatus('Confronto le deviazioni e verifico le ZTL…');
      const optional = new Map();
      const preferred = best.cameras.filter(zone => !original.some(point => includesPoint(zone, point)));
      for (let attempt = 0; best.cameras.length && attempt < 3; attempt++) {
        const remaining = best.cameras.filter(zone => !original.some(point => includesPoint(zone, point)));
        for (const zone of remaining) optional.set(zone.id, zone);
        candidates = await search(original, [...necessary.values(), ...optional.values()]);
        if (!candidates.length) break;
        if (!best.cameras.length) break;
        const newlyBlocked = candidates[0].restricted.filter(zone => !necessary.has(zone.id));
        for (const zone of newlyBlocked) necessary.set(zone.id, zone);
      }
      if (best.cameras.length && preferred.length > 1) {
        for (const camera of preferred.slice(0, 2)) {
          await search(original, [...necessary.values(), camera]);
          if (!best.cameras.length) break;
        }
      }
    }
    if (!best && reference) {
      const blocked = activeRestrictions(departure, reference.time);
      const nearby = original.map((_, index) => nearbyEndpoint(reference, index, blocked));
      if (nearby.every(Boolean) && nearby.some((point, index) => point !== original[index]) && metresBetween(...nearby) > 25) {
        routeStatus('Cerco un punto raggiungibile fuori dalla ZTL…');
        const nearbyRoutes = await search(nearby, [], 70);
        if (!best && nearbyRoutes.length) await search(nearby, nearbyRoutes[0].restricted, 70, nearbyRoutes[0]);
      }
    }
    if (pending !== controller) return;
    if (best) {
      displayTrip(best, original);
      return;
    }
    const blocked = activeRestrictions(departure, reference?.time || 0);
    const startLimit = blocked.find(zone => includesPoint(zone, original[0]));
    const endLimit = blocked.find(zone => includesPoint(zone, original[1]));
    routeStatus(startLimit ? endpointMessage(startLimit, 0) : endLimit ? endpointMessage(endLimit, 1) :
      reference ? 'Gli itinerari trovati attraversano un’area con divieto attivo. Prova un punto fuori dall’area.' :
        'Nessuna strada carrabile collegata ai due punti. Prova a toccare una strada vicina.', 'error');
  } catch (error) {
    if (pending !== controller) return;
    if (best) displayTrip(best, original);
    else routeStatus(controller.signal.aborted ? 'Il calcolo non ha risposto in tempo. Riprova tra poco.' :
      error instanceof TypeError ? 'Collegamento al motore di calcolo non disponibile.' : error.message, 'error');
  } finally {
    clearTimeout(timer);
    if (pending === controller) {
      pending = null;
      controls.route.disabled = endpoints.some(point => !point);
    }
  }
}

function downloadTrack(file) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

get('share-track').onclick = async () => {
  if (!currentTrack) return;
  const {geometry, points: endpoints, time, cameras} = currentTrack;
  const changes = crossingExclusions([endpoints[0], ...geometry, endpoints[1]], activeRestrictions(Date.now(), time));
  if (changes.length) {
    resetRoute();
    routeStatus('Gli orari ZTL sono cambiati. Ricalcola il percorso prima di aprirlo.', 'error');
    return;
  }
  const points = geometry.map(([lat, lon]) => `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`).join('\n');
  const name = cameras.length ? 'Alternativa Roma con postazioni' : 'Percorso Roma';
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Telecamere fisse Roma" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>\n${points}\n</trkseg></trk></gpx>\n`;
  const file = new File([gpx], cameras.length ? 'percorso-roma-con-postazioni.gpx' : 'percorso-roma.gpx', {type: 'application/gpx+xml'});
  if (navigator.canShare?.({files: [file]})) {
    try {
      await navigator.share({files: [file]});
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  downloadTrack(file);
};

function cancelPositionRequest() {
  positionRequest = null;
  get('use-position').disabled = false;
}

get('use-position').onclick = () => {
  if (positionRequest) return;
  if (!navigator.geolocation || !window.isSecureContext) {
    get('picking').textContent = 'Posizione GPS indisponibile. Tocca Partenza e scegli il punto sulla mappa.';
    return;
  }
  const request = {};
  positionRequest = request;
  get('use-position').disabled = true;
  get('picking').textContent = 'Ricerca della posizione…';
  navigator.geolocation.getCurrentPosition(({coords}) => {
    if (positionRequest !== request) return;
    const point = L.latLng(coords.latitude, coords.longitude);
    placeEndpoint(0, point);
    if (endpoints[1]) map.fitBounds(endpoints, {maxZoom: 16, padding: [28, 28]});
    else map.setView(point, 15);
  }, () => {
    if (positionRequest !== request) return;
    cancelPositionRequest();
    get('picking').textContent = 'Posizione GPS indisponibile. Tocca Partenza e scegli il punto sulla mappa.';
  }, {enableHighAccuracy: true, timeout: 10000, maximumAge: 15000});
};

for (const [key, [title, color]] of Object.entries(categories)) {
  const label = element('label');
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.checked = true;
  checkbox.onchange = () => {
    if (checkbox.checked) enabled.add(key);
    else enabled.delete(key);
    render();
  };
  const dot = element('span', '', 'color-dot');
  dot.style.backgroundColor = color;
  label.append(checkbox, dot, document.createTextNode(title));
  get('categories').append(label);
}

for (const button of document.querySelectorAll('[data-pick]')) button.onclick = () => setPicking(Number(button.dataset.pick));
map.on('click', event => { if (choosing !== null) placeEndpoint(choosing, event.latlng); });
get('reset-view').onclick = () => map.setView(center, 12);
greenAccess.onchange = () => {
  try { localStorage.setItem(greenAccessKey, greenAccess.checked ? '1' : '0'); } catch { /* Browser storage is optional. */ }
  resetRoute();
  refreshZtlSummary();
};
get('clear-route').onclick = () => {
  cancelPositionRequest();
  endpointMarkers.forEach(marker => marker?.remove());
  endpointMarkers.fill(null);
  endpoints.fill(null);
  setPicking(null);
  resetRoute();
};
controls.search.oninput = render;
get('area').onchange = render;
get('show-plans').onchange = render;
controls.route.onclick = calculate;
get('catalog-meta').textContent = `Fonti ricontrollate il ${displayDate(catalog.checkedAt)}. Censimento GIS di base modificato il ${displayDate(catalog.inventoryEdited)}. Il MIT elenca ${catalog.mit.records} dispositivi di Roma Capitale senza fornire coordinate utilizzabili per ogni record.`;
get('avoid-summary').textContent = `${fixedItems.length} postazioni da evitare in via prioritaria. Le ZTL seguono l’orario di Roma. I progetti restano visibili a richiesta.`;
render();
refreshZtlSummary();
setInterval(refreshZtlSummary, 60000);
