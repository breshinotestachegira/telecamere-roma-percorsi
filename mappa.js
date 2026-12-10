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
const storageKey = 'roma-telecamere-esclusioni-v1';
const center = [41.8999, 12.5023];
const latM = 111320;
const lonM = latitude => latM * Math.cos(latitude * Math.PI / 180);

if (!catalog || !globalThis.L) throw new Error('Dati della mappa non disponibili.');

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
const itemsById = new Map(catalog.items.map(item => [item.id, item]));
const enabled = new Set(Object.keys(categories));
const avoid = new Set(readChoices().filter(id => itemsById.get(id)?.state === 'confirmed'));
let choosing = null;
let pending = null;
let verifiedTrack = null;
let positionRequest = null;

function readChoices() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

function saveChoices() {
  try { localStorage.setItem(storageKey, JSON.stringify([...avoid])); } catch { /* Browser storage is optional. */ }
}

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
  if (item.state === 'confirmed') {
    const button = element('button', avoid.has(item.id) ? 'Rimuovi esclusione' : 'Evita questa zona');
    button.type = 'button';
    button.onclick = () => setAvoid(item.id);
    popup.append(button);
  } else {
    popup.append(element('p', item.state === 'planned' ? 'Visibile a titolo informativo fino a conferma dell’attivazione.' : 'Esclusione disponibile quando avremo conferma dell’esercizio.', 'muted'));
  }
  return popup;
}

function setAvoid(id) {
  if (itemsById.get(id)?.state !== 'confirmed') return;
  if (avoid.has(id)) avoid.delete(id);
  else avoid.add(id);
  saveChoices();
  resetRoute();
  render();
}

function selectedItems() {
  return [...avoid].map(id => itemsById.get(id));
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
  avoidLayer.clearLayers();
  markerById.clear();
  for (const item of visible) {
    const [, color, symbol] = categories[item.type];
    const style = ['post-marker', item.state === 'planned' ? 'planned' : '', avoid.has(item.id) ? 'avoided' : ''].join(' ');
    const icon = L.divIcon({className: style, iconSize: [21, 21], html: `<span style="background:${color};position:absolute;inset:0;border-radius:inherit;display:grid;place-items:center">${symbol}</span>`});
    const marker = L.marker([item.lat, item.lon], {icon, title: item.name, zIndexOffset: avoid.has(item.id) ? 800 : item.type === 'red' ? 100 : 0})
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
  const exclusions = get('avoid-list');
  exclusions.replaceChildren();
  for (const item of selectedItems()) {
    const areas = exclusionAreas(item);
    if (item.axis) L.polyline(item.axis, {color: '#1d3560', weight: 13, opacity: .35, interactive: false}).addTo(avoidLayer);
    else L.polygon(exclusionRing(areas[0]).map(([lon, lat]) => [lat, lon]), {color: '#1d3560', fillOpacity: .14, weight: 2, interactive: false}).addTo(avoidLayer);
    const entry = element('div', item.name, 'avoid-item');
    const button = element('button', 'Rimuovi');
    button.onclick = () => setAvoid(item.id);
    entry.append(button);
    exclusions.append(entry);
  }
  if (!avoid.size) exclusions.append(element('p', 'Apri una postazione per escludere l’area circostante dal percorso.', 'muted'));
  get('clear-avoids').disabled = !avoid.size;
}

function exclusionAreas(item) {
  const dy = item.radius / latM;
  const dx = item.radius / lonM(item.lat);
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

function routeStatus(message = '', level = '') {
  controls.status.textContent = message;
  controls.status.dataset.level = level;
}

function resetRoute() {
  pending?.abort();
  pending = null;
  navigationLayer.clearLayers();
  controls.directions.hidden = true;
  verifiedTrack = null;
  get('route-navigation').hidden = true;
  get('map-link-note').hidden = true;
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

async function calculate() {
  if (pending || endpoints.some(p => !p)) return;
  const selected = selectedItems().map(item => ({...item, boxes: exclusionAreas(item)}));
  for (const item of selected) {
    if (endpoints.some(point => item.boxes.some(box => segmentCrossesZone(point, point, box)))) {
      routeStatus(`Partenza o arrivo dentro l’area esclusa di ${item.name}. Sposta il punto o rimuovi l’esclusione.`, 'error');
      return;
    }
  }
  resetRoute();
  const controller = new AbortController();
  pending = controller;
  controls.route.disabled = true;
  routeStatus('Calcolo del percorso…');
  const request = {locations: endpoints.map(([lat, lon]) => ({lat, lon, radius: 40})), costing: 'auto', units: 'kilometers', language: 'it-IT'};
  if (selected.length) request.exclude_polygons = selected.flatMap(item => item.boxes.map(exclusionRing));
  const timer = setTimeout(() => controller.abort('timeout'), 18000);
  try {
    const reply = await fetch(routeAPI, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Client-Id': 'roma-telecamere-uso-personale'}, signal: controller.signal, body: JSON.stringify(request)});
    const data = await reply.json();
    if (!reply.ok) {
      const message = reply.status === 429 ? 'Motore di calcolo temporaneamente occupato. Riprova tra poco.' : data.error_code === 442 || data.error_code === 443 ? 'Nessun percorso trovato con questi punti e queste esclusioni.' : 'Il motore non ha restituito un percorso utilizzabile. Controlla i punti o le esclusioni.';
      throw new Error(message);
    }
    if (pending !== controller) return;
    const trip = data.trip;
    const geometry = trip.legs.flatMap(leg => decodeShape(leg.shape));
    if (geometry.length < 2) throw new Error('Il motore ha restituito una geometria incompleta.');
    const conflicts = selected.filter(item => item.boxes.some(box => geometry.some((point, index) => index > 0 && segmentCrossesZone(geometry[index - 1], point, box))));
    if (conflicts.length) throw new Error(`L’alternativa entra ancora nelle aree selezionate: ${conflicts.map(i => i.name).join(', ')}.`);
    const path = L.polyline(geometry, {color: '#2056ce', weight: 5, opacity: .9, interactive: false}).addTo(navigationLayer);
    map.fitBounds(path.getBounds(), {padding: [28, 28], maxZoom: 16});
    const km = trip.summary.length.toLocaleString('it-IT', {maximumFractionDigits: 1});
    const minutes = Math.max(1, Math.round(trip.summary.time / 60));
    routeStatus(`${km} km · circa ${minutes} min${selected.length ? ` · aree selezionate evitate: ${selected.length}` : ''}`, 'ok');
    const directions = trip.legs.flatMap(leg => leg.maneuvers || []);
    get('maneuvers').replaceChildren(...directions.map(step => element('li', step.instruction)));
    controls.directions.hidden = !directions.length;
    verifiedTrack = geometry;
    get('route-navigation').hidden = false;
    if (!selected.length) {
      const params = new URLSearchParams({api: '1', destination: endpoints[1].join(',')});
      get('map-link').href = `https://www.google.com/maps/search/?${params}`;
      get('map-link-note').hidden = false;
    }
  } catch (error) {
    if (pending !== controller) return;
    routeStatus(controller.signal.aborted ? 'Il calcolo non ha risposto in tempo. Riprova tra poco.' : error instanceof TypeError ? 'Collegamento al motore di calcolo non disponibile.' : error.message, 'error');
  } finally {
    clearTimeout(timer);
    if (pending === controller) {
      pending = null;
      controls.route.disabled = endpoints.some(p => !p);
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
  if (!verifiedTrack) return;
  const points = verifiedTrack.map(([lat, lon]) => `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"/>`).join('\n');
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Telecamere fisse Roma" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Percorso Roma</name><trkseg>\n${points}\n</trkseg></trk></gpx>\n`;
  const file = new File([gpx], 'percorso-roma.gpx', {type: 'application/gpx+xml'});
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
get('clear-avoids').onclick = () => { avoid.clear(); saveChoices(); resetRoute(); render(); };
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
render();
