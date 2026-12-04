import * as THREE from './vendor/three.module.js';
import { findPanoramas, httpsUrl, wrapLongitude } from './panorama-sources.js';
import { createCardboardFullscreen, renderSplit, requestOrientation, trackOrientation } from './cardboard.js';
import { createPanoramaTargets, navigationNeighbors, navigationRadius } from './panorama-navigation.js';

const radius = 150;
const maxCoverageRadius = 1000;
const coverageCache = [];
const coverageCacheLimit = 24;
const coverageFreshTime = 5 * 60_000;
const coverageRetentionTime = 20 * 60_000;
const form = document.querySelector('#location');
const latitude = document.querySelector('#latitude');
const longitude = document.querySelector('#longitude');
const status = document.querySelector('#search-status');
const stage = document.querySelector('#pano-stage');
const credit = document.querySelector('#pano-credit');
const position = document.querySelector('#photo-position');
const source = document.querySelector('#photo-source');
const license = document.querySelector('#photo-license');
const coverageStatus = document.querySelector('#coverage-status');
const cardboard = document.querySelector('#explore-cardboard');
const cardboardNote = document.querySelector('#cardboard-note');
const cardboardInstall = document.querySelector('#cardboard-install');
const navigationStatus = document.querySelector('#navigation-status');
const fullscreen = createCardboardFullscreen(() => setCardboard(false));
const mapillarySource = getMapillarySource();
const L = window.L;
let map;
let markers;
let coverageMarkers;
let coverageRequest;
let coverageTimer;
let pending;
let viewer;
let photoMarker;
let navigationRequest;
let moveRequest;
let activeCapture;
let cardboardSession = 0;

if (L) {
  map = L.map('pick-map', { worldCopyJump: true }).setView([35.6975, 139.77178], 16);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  }).addTo(map);
  L.control.scale({ imperial: false }).addTo(map);
  map.createPane('panoramaCoverage').style.zIndex = 390;
  coverageMarkers = L.layerGroup().addTo(map);
  markers = L.layerGroup().addTo(map);
  map.on('click', ({ latlng }) => select({ lat: latlng.lat, lon: latlng.lng }));
  map.on('moveend', scheduleCoverage);
  scheduleCoverage();
} else {
  coverageStatus.hidden = true;
  document.querySelector('#pick-map').hidden = true;
  document.querySelector('#map-error').hidden = false;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!latitude.validity.valid || !longitude.validity.valid) {
    status.textContent = 'Enter a latitude between -90 and 90 and a longitude between -180 and 180.';
    (latitude.validity.valid ? longitude : latitude).focus();
    return;
  }
  const point = { lat: latitude.valueAsNumber, lon: longitude.valueAsNumber };
  centerAndSelect(point);
});

for (const button of document.querySelectorAll('[data-sample]')) {
  button.addEventListener('click', () => centerAndSelect({
    lat: Number(button.dataset.lat), lon: Number(button.dataset.lon),
  }));
}

function centerAndSelect(point) {
  map?.setView([point.lat, point.lon], Math.max(16, map.getZoom()));
  select(point);
}

async function getMapillarySource() {
  if (['127.0.0.1', 'localhost'].includes(location.hostname)) {
    try {
      const response = await fetch('./api/mapillary/status', { signal: AbortSignal.timeout(2000) });
      if (response.ok && (await response.json()).available === true) {
        return new URL('./api/mapillary/panoramas', location.href);
      }
    } catch {
      // Static previews may use a configured HTTPS endpoint.
    }
  }
  try {
    const response = await fetch('./panorama-config.json', { signal: AbortSignal.timeout(2000) });
    if (response.ok) return httpsUrl((await response.json()).mapillaryEndpoint);
  } catch {
    // Other providers remain available when the configuration cannot be read.
  }
}

function visibleLongitude(lon) {
  const center = map.getCenter().lng;
  return center + wrapLongitude(lon - center);
}

function mark(point, color, label) {
  if (!markers) return;
  return L.circleMarker([point.lat, visibleLongitude(point.lon)], {
    radius: 7, color, fillOpacity: .75, interactive: false,
  }).bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -6] }).addTo(markers);
}

function beginRequest() {
  pending?.abort();
  pending = new AbortController();
  navigationRequest?.abort();
  moveRequest?.abort();
  moveRequest = undefined;
  activeCapture = undefined;
  photoMarker?.remove();
  if (cardboard.getAttribute('aria-pressed') === 'true') setCardboard(false);
  credit.hidden = true;
  cardboard.disabled = true;
  cardboardInstall.hidden = true;
  viewer?.clear();
  return pending.signal;
}

function scheduleCoverage() {
  clearTimeout(coverageTimer);
  if (!map.getContainer().offsetWidth) return;
  const view = coverageView();
  const cached = freshCoverage(view);
  renderCoverage(view, cached);
  if (view.radius <= maxCoverageRadius && !cached && !coversView(coverageRequest?.area, view)) {
    coverageTimer = setTimeout(() => updateCoverage(view), 250);
  }
}

function coverageView() {
  const bounds = map.getBounds();
  const center = map.getCenter();
  const range = bounds.getEast() - bounds.getWest() >= 180 ? Infinity : Math.max(1, Math.ceil(Math.max(
    map.distance(center, bounds.getNorthWest()),
    map.distance(center, bounds.getSouthEast()),
  )));
  return { bounds, center, radius: range };
}

function coversView(area, view) {
  return area && map.distance(area.center, view.center) + view.radius <= area.radius;
}

function freshCoverage(view) {
  const now = Date.now();
  return coverageCache.find(({ area, refreshAt }) => refreshAt > now && coversView(area, view));
}

function renderCoverage(view, cached, failed = false) {
  const zoom = map.getZoom();
  const cellSize = zoom >= 18 ? 0 : zoom >= 16 ? 40 : zoom >= 14 ? 60 : 96;
  const visible = new Set();
  const groups = new Map();
  const now = Date.now();
  for (const { candidates, discardAt } of coverageCache) {
    if (discardAt <= now) continue;
    for (const point of candidates) {
      const key = `${point.provider}:${point.id}`;
      const coordinates = [point.lat, visibleLongitude(point.lon)];
      if (visible.has(key) || !view.bounds.contains(coordinates)) continue;
      visible.add(key);
      let cell = key;
      if (cellSize) {
        const pixels = map.project(coordinates, zoom);
        cell = `${Math.floor(pixels.x / cellSize)}:${Math.floor(pixels.y / cellSize)}`;
      }
      if (!groups.has(cell)) groups.set(cell, []);
      groups.get(cell).push({ point, coordinates });
    }
  }
  const markerGroups = cellSize ? combineOverlappingGroups(groups.values()) : [...groups.values()];
  coverageMarkers.clearLayers();
  for (const group of markerGroups) {
    if (group.length === 1) {
      markCapturePoint(group[0]);
      continue;
    }
    const bounds = L.latLngBounds(group.map(({ coordinates }) => coordinates));
    const label = `${group.length} panorama capture points. Zoom in.`;
    L.marker(bounds.getCenter(), {
      pane: 'panoramaCoverage',
      icon: L.divIcon({ className: 'panorama-cluster', html: String(group.length), iconSize: [32, 32] }),
      title: label,
      autoPanOnFocus: false,
      bubblingMouseEvents: false,
    }).on('click', () => map.fitBounds(bounds, {
      maxZoom: Math.min(zoom + 3, map.getMaxZoom()), padding: [40, 40],
    })).addTo(coverageMarkers).getElement()?.setAttribute('aria-label', label);
  }
  const count = visible.size;
  const wide = view.radius > maxCoverageRadius;
  if (count) {
    const description = count === markerGroups.length
      ? `${count} capture point${count === 1 ? '' : 's'} shown in blue`
      : `${count} capture points in ${markerGroups.length} markers. Select a numbered marker to zoom in`;
    const detail = wide ? ' Zoom in to discover more.' : !cached && !failed ? ' Checking for more…' : '';
    coverageStatus.textContent = `${description}${unavailableText(cached?.unavailable ?? [])}.${detail}`;
  } else if (wide) {
    coverageStatus.textContent = 'Zoom in to discover panorama capture points.';
  } else if (failed || cached?.unavailable.length) {
    coverageStatus.textContent = `No capture points confirmed in this view${unavailableText(cached?.unavailable ?? [])}.`;
  } else {
    coverageStatus.textContent = cached
      ? 'No panorama capture points found in this map view.'
      : 'Checking for panorama capture points…';
  }
}

function combineOverlappingGroups(groups) {
  const separated = [];
  for (const points of groups) {
    const bounds = L.latLngBounds(points.map(({ coordinates }) => coordinates));
    let pixels = map.project(bounds.getCenter());
    for (let index = 0; index < separated.length;) {
      const other = separated[index];
      const distance = (points.length > 1 ? 16 : 7) + (other.points.length > 1 ? 16 : 7) + 3;
      if (pixels.distanceTo(other.pixels) >= distance) {
        index += 1;
        continue;
      }
      points.push(...other.points);
      bounds.extend(other.bounds);
      pixels = map.project(bounds.getCenter());
      separated.splice(index, 1);
      index = 0;
    }
    separated.push({ points, bounds, pixels });
  }
  return separated.map(({ points }) => points);
}

function markCapturePoint({ point, coordinates }) {
  const label = `${point.provider} panorama`;
  const marker = L.circleMarker(coordinates, {
    pane: 'panoramaCoverage',
    radius: 5, color: '#075995', fillColor: '#49b6ff', fillOpacity: .85,
    weight: 2, bubblingMouseEvents: false,
  }).bindTooltip(label).on('click', () => select(point)).addTo(coverageMarkers);
  const path = marker.getElement();
  path?.setAttribute('tabindex', '0');
  path?.setAttribute('role', 'button');
  path?.setAttribute('aria-label', label);
  path?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select(point);
    }
  });
}

async function updateCoverage(view) {
  if (!map.getContainer().offsetWidth) return;
  coverageRequest?.controller.abort();
  const area = { center: view.center, radius: Math.min(maxCoverageRadius, Math.ceil(view.radius * 1.35 + 25)) };
  const controller = new AbortController();
  const { signal } = controller;
  const request = { area, controller };
  coverageRequest = request;
  let failed = false;
  try {
    const mapillaryEndpoint = await mapillarySource;
    signal.throwIfAborted();
    const { candidates, unavailable } = await findPanoramas({ lat: area.center.lat, lon: area.center.lng }, {
      radius: area.radius, mapillaryEndpoint, signal,
    });
    const now = Date.now();
    coverageCache.unshift({
      area, candidates, unavailable,
      refreshAt: now + (unavailable.length ? 20_000 : coverageFreshTime),
      discardAt: now + coverageRetentionTime,
    });
    if (coverageCache.length > coverageCacheLimit) coverageCache.pop();
  } catch {
    failed = !signal.aborted;
  } finally {
    if (coverageRequest === request) {
      coverageRequest = undefined;
      if (map.getContainer().offsetWidth) {
        const current = coverageView();
        renderCoverage(current, freshCoverage(current), failed && coversView(area, current));
      }
    }
  }
}

function unavailableText(unavailable) {
  return unavailable.length ? ` (could not reach ${unavailable.join(', ')})` : '';
}

async function select({ lat, lon }) {
  const point = { lat, lon: wrapLongitude(lon) };
  latitude.value = point.lat.toFixed(6);
  longitude.value = point.lon.toFixed(6);
  const signal = beginRequest();
  markers?.clearLayers();
  mark(point, '#0b7661', 'Selected location');
  status.textContent = 'Searching for 360° panoramas within 150 m…';
  try {
    const mapillaryEndpoint = await mapillarySource;
    signal.throwIfAborted();
    const { candidates, unavailable } = await findPanoramas(point, { mapillaryEndpoint, signal, radius });
    if (candidates.length) {
      await loadPanorama(point, candidates, unavailable, signal);
      return;
    }
    status.textContent = unavailable.length === (mapillaryEndpoint ? 4 : 3)
      ? `Panorama search is unavailable${unavailableText(unavailable)}.`
      : unavailable.length
        ? `No 360° panorama confirmed within 150 m${unavailableText(unavailable)}.`
        : 'No 360° panorama found within 150 m.';
  } catch (error) {
    showSearchError(error, signal);
  }
}

function showSearchError(error, signal) {
  if (!signal.aborted) status.textContent = error.message === 'WebGL'
    ? 'This browser could not start WebGL.'
    : 'Panorama search failed. Try again.';
}

async function loadPanorama(point, candidates, unavailable, signal) {
  const sourcesDown = unavailableText(unavailable);
  try {
    status.textContent = 'Panorama found. Loading image…';
    const imageSignal = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
    for (const candidate of candidates) {
      if (imageSignal.aborted) break;
      let photo;
      try {
        photo = await fetchPhoto(candidate.image, imageSignal);
      } catch {
        signal.throwIfAborted();
        continue;
      }
      signal.throwIfAborted();
      showPanorama(candidate, photo, candidates);
      if (map) {
        const selected = [point.lat, visibleLongitude(point.lon)];
        const capture = [candidate.lat, visibleLongitude(candidate.lon)];
        if (map.getBounds().contains(selected) && !map.getBounds().contains(capture)) {
          map.fitBounds([selected, capture], { maxZoom: map.getZoom(), padding: [30, 30] });
        }
      }
      status.textContent = `Showing a 360° panorama from ${candidate.provider}${sourcesDown}.`;
      return;
    }
    signal.throwIfAborted();
    status.textContent = `Panoramas were found within 150 m, but their images could not be opened${sourcesDown}.`;
  } catch (error) {
    showSearchError(error, signal);
  }
}

function showPanorama(candidate, photo, known, keepView = false) {
  viewer ??= createViewer(stage);
  const links = navigationNeighbors(candidate, known);
  viewer.show(photo, candidate.heading, links[0]?.bearing, keepView);
  activeCapture = candidate;
  photoMarker?.remove();
  photoMarker = mark(candidate, '#d68020', 'Capture location');
  showCredit(candidate);
  cardboard.disabled = false;
  cardboardInstall.hidden = navigator.standalone !== false || document.fullscreenEnabled;
  void discoverNavigation(candidate, known, links);
}

async function discoverNavigation(capture, known, links) {
  navigationRequest?.abort();
  viewer.setLinks(links);
  function showLinks(found, waiting = false) {
    navigationStatus.textContent = found.length
      ? 'Click an arrow to move. In Cardboard, look at an arrow and hold.'
      : waiting ? 'Checking for linked panoramas…' : 'No nearby linked panoramas.';
  }
  const canLink = Boolean(capture.sequence && Number.isFinite(capture.heading));
  showLinks(links, canLink);
  if (!canLink) return;
  navigationRequest = new AbortController();
  const { signal } = navigationRequest;
  try {
    const mapillaryEndpoint = await mapillarySource;
    signal.throwIfAborted();
    if (activeCapture !== capture) return;
    const { candidates } = await findPanoramas(capture, {
      radius: navigationRadius, provider: capture.provider, mapillaryEndpoint, signal,
    });
    const updated = navigationNeighbors(capture, [...candidates, ...known]);
    viewer.setLinks(updated);
    showLinks(updated);
  } catch {
    if (!signal.aborted) showLinks(links);
  }
}

async function movePanorama(target) {
  if (!activeCapture || moveRequest) return;
  const request = new AbortController();
  moveRequest = request;
  viewer.setFeedback('Moving…', true);
  status.textContent = 'Opening linked panorama…';
  try {
    const photo = await fetchPhoto(target.image, request.signal);
    request.signal.throwIfAborted();
    latitude.value = target.lat.toFixed(6);
    longitude.value = target.lon.toFixed(6);
    markers?.clearLayers();
    const known = [activeCapture];
    showPanorama({ ...target, distance: 0 }, photo, known, true);
    if (map?.getContainer().offsetWidth) map.panInside([target.lat, visibleLongitude(target.lon)]);
    viewer.setFeedback('');
    status.textContent = `Showing a 360° panorama from ${target.provider}.`;
  } catch {
    if (!request.signal.aborted) {
      viewer.setFeedback('Panorama unavailable.');
      status.textContent = 'That linked panorama could not be opened.';
    }
  } finally {
    if (moveRequest === request) moveRequest = undefined;
  }
}

function setCardboard(enabled, track = false) {
  cardboardSession += 1;
  document.body.classList.toggle('explore-cardboard', enabled);
  cardboard.textContent = enabled ? 'Exit Cardboard' : 'Cardboard';
  cardboard.setAttribute('aria-pressed', String(enabled));
  cardboardNote.hidden = !enabled;
  viewer.setCardboard(enabled, track);
  if (!enabled) {
    fullscreen.exit();
    map?.invalidateSize({ pan: false });
    if (map && activeCapture) map.panInside([activeCapture.lat, visibleLongitude(activeCapture.lon)]);
  }
}

cardboard.addEventListener('click', async () => {
  if (cardboard.getAttribute('aria-pressed') === 'true') {
    setCardboard(false);
    return;
  }
  const permission = requestOrientation();
  cardboardNote.textContent = 'Hold your phone sideways. Look at an arrow and hold to move. You can also tap an arrow.';
  setCardboard(true);
  const session = cardboardSession;
  fullscreen.enter();
  try {
    await permission;
    if (session === cardboardSession) viewer.setCardboard(true, true);
  } catch (error) {
    if (session === cardboardSession) {
      cardboardNote.textContent = `${error.message}. Drag to look around.`;
    }
  }
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && cardboard.getAttribute('aria-pressed') === 'true') setCardboard(false);
});

function showCredit(candidate) {
  let creator = candidate.creator;
  if (candidate.creatorIsMarkup) {
    const template = document.createElement('template');
    template.innerHTML = creator;
    creator = template.content.textContent.trim() || candidate.provider;
  }
  position.textContent = `Capture location ${candidate.lat.toFixed(6)}, ${candidate.lon.toFixed(6)} · ${Math.round(candidate.distance)} m from the selected point`;
  source.href = candidate.source;
  source.textContent = `${creator} (${candidate.provider})`;
  license.href = candidate.licenseUrl;
  license.textContent = candidate.license;
  credit.hidden = false;
}

async function fetchPhoto(url, signal) {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(14_000)]) });
  if (!response.ok) throw new Error('Image unavailable');
  const objectUrl = URL.createObjectURL(await response.blob());
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    if (Math.abs(image.naturalWidth - image.naturalHeight * 2) > 1) throw new Error('Not a spherical panorama');
    return image;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function createViewer(container) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer();
  } catch {
    throw new Error('WebGL');
  }
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(65, 1, .1, 20);
  const stereo = new THREE.StereoCamera();
  stereo.aspect = .5;
  stereo.eyeSep = 0;
  const surface = new THREE.Mesh(
    new THREE.SphereGeometry(10, 48, 24).scale(-1, 1, 1),
    new THREE.MeshBasicMaterial(),
  );
  scene.add(surface);
  const canvas = renderer.domElement;
  renderer.setPixelRatio(Math.min(1.6, window.devicePixelRatio));
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '360° panorama. Use the arrow keys to look around.');
  container.append(canvas);
  const navigation = createPanoramaTargets(container, camera, movePanorama);
  let width = 1;
  let height = 1;
  let split = false;
  let tracking = false;
  let drag;
  const orientation = trackOrientation(camera, () => {
    tracking = true;
    cardboardNote.hidden = true;
    draw();
  });

  function draw() {
    if (!surface.material.map) return;
    if (split) renderSplit(renderer, scene, camera, stereo, width, height);
    else renderer.render(scene, camera);
    navigation.render(split ? [stereo.cameraL, stereo.cameraR] : [camera], tracking);
  }

  function resize() {
    width = container.clientWidth;
    height = container.clientHeight;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    draw();
  }

  function rotate(horizontal, vertical) {
    if (tracking) return;
    const { x, y } = camera.rotation;
    camera.rotation.set(THREE.MathUtils.clamp(x + vertical, -1.53, 1.53), y + horizontal, 0, 'YXZ');
    draw();
  }
  new ResizeObserver(resize).observe(container);
  canvas.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  canvas.addEventListener('pointermove', (event) => {
    if (drag?.id !== event.pointerId) return;
    rotate((event.clientX - drag.x) * .005, (event.clientY - drag.y) * .005);
    drag.x = event.clientX;
    drag.y = event.clientY;
  });
  canvas.addEventListener('lostpointercapture', () => { drag = undefined; });
  canvas.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    if (key === 'w' || key === 's') {
      event.preventDefault();
      navigation.step(key === 'w' ? 1 : -1);
      return;
    }
    const direction = { ArrowLeft: [.09, 0], ArrowRight: [-.09, 0], ArrowUp: [0, .09], ArrowDown: [0, -.09] }[event.key];
    if (!direction) return;
    event.preventDefault();
    rotate(...direction);
  });

  return {
    show(image, heading, viewHeading, keepView) {
      const texture = new THREE.Texture(image);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
      surface.material.map?.dispose();
      surface.material.map = texture;
      surface.material.needsUpdate = true;
      surface.rotation.y = Number.isFinite(heading) ? -Math.PI / 2 - THREE.MathUtils.degToRad(heading) : 0;
      if (!keepView) camera.rotation.set(0, -THREE.MathUtils.degToRad(viewHeading ?? heading ?? 0), 0, 'YXZ');
      canvas.hidden = false;
      resize();
    },
    setLinks(links) {
      navigation.setLinks(links);
      draw();
    },
    setFeedback(message, pending) {
      navigation.setFeedback(message, pending);
      draw();
    },
    clear() {
      surface.material.map?.dispose();
      surface.material.map = null;
      canvas.hidden = true;
      navigation.hide();
    },
    setCardboard(enabled, track) {
      split = enabled;
      tracking = false;
      if (enabled && track) orientation.start();
      else orientation.stop();
      resize();
    },
  };
}
