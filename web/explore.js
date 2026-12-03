import * as THREE from './vendor/three.module.js';
import { findPanoramas, wrapLongitude } from './panorama-sources.js';
import { createCardboardFullscreen, renderSplit, requestOrientation, trackOrientation } from './cardboard.js';
import { basemap, basemapAttribution } from './basemap.js';

const radius = 50;
const nearbyRadius = 1000;
const form = document.querySelector('#location');
const latitude = document.querySelector('#latitude');
const longitude = document.querySelector('#longitude');
const status = document.querySelector('#search-status');
const stage = document.querySelector('#pano-stage');
const credit = document.querySelector('#pano-credit');
const position = document.querySelector('#photo-position');
const source = document.querySelector('#photo-source');
const license = document.querySelector('#photo-license');
const token = document.querySelector('#mapillary-token');
const nearby = document.querySelector('#nearby-results');
const nearbySearch = document.querySelector('#nearby-search');
const cardboard = document.querySelector('#explore-cardboard');
const cardboardNote = document.querySelector('#cardboard-note');
const cardboardInstall = document.querySelector('#cardboard-install');
const fullscreen = createCardboardFullscreen(() => setCardboard(false));
const localMapillary = getLocalMapillary();
const L = window.L;
let map;
let markers;
let pending;
let viewer;
let photoMarker;
let cardboardSession = 0;

if (L) {
  map = L.map('pick-map', { worldCopyJump: true }).setView([35.6975, 139.77178], 14);
  L.tileLayer(basemap, {
    maxZoom: 19,
    attribution: basemapAttribution,
  }).addTo(map);
  markers = L.layerGroup().addTo(map);
  map.on('click', ({ latlng }) => select({ lat: latlng.lat, lon: latlng.lng }));
  nearbySearch.addEventListener('click', () => {
    const { lat, lng } = map.getCenter();
    select({ lat, lon: lng }, true);
  });
} else {
  nearbySearch.hidden = true;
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

async function getLocalMapillary() {
  if (!['127.0.0.1', 'localhost'].includes(location.hostname)) return;
  try {
    const response = await fetch('./api/mapillary/status', { signal: AbortSignal.timeout(2000) });
    if (response.ok && (await response.json()).available === true) {
      document.querySelector('#local-source').hidden = false;
      return new URL('./api/mapillary/panoramas', location.href);
    }
  } catch {
    // Plain static previews can still use the browser providers.
  }
}

function mark(point, color, label, action) {
  if (!markers) return;
  const marker = L.circleMarker([point.lat, point.lon], { radius: 7, color, fillOpacity: .75, bubblingMouseEvents: false })
    .bindTooltip(label).addTo(markers);
  if (action) marker.on('click', action);
  return marker;
}

function beginRequest() {
  pending?.abort();
  pending = new AbortController();
  photoMarker?.remove();
  if (cardboard.getAttribute('aria-pressed') === 'true') setCardboard(false);
  credit.hidden = true;
  cardboard.disabled = true;
  cardboardInstall.hidden = true;
  viewer?.clear();
  return pending.signal;
}

function showNearby(point, candidates, unavailable) {
  const visible = candidates.slice(0, 12);
  for (const candidate of visible) {
    const label = `${Math.round(candidate.distance)} m · ${candidate.provider}`;
    const selectCandidate = () => loadPanorama([candidate], unavailable, beginRequest());
    mark(candidate, '#2781c2', label, selectCandidate);
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', selectCandidate);
    item.append(button);
    nearby.append(item);
  }
  nearby.hidden = !visible.length;
  if (map && visible.length) {
    const bounds = L.latLngBounds([point, ...visible].map(({ lat, lon }) => [lat, lon]));
    if (bounds.getEast() - bounds.getWest() < 180 && !map.getBounds().contains(bounds)) {
      map.fitBounds(bounds, { maxZoom: 17, padding: [20, 20] });
    }
  }
}

function unavailableText(unavailable) {
  return unavailable.length ? ` (could not reach ${unavailable.join(', ')})` : '';
}

async function select({ lat, lon }, wider = false) {
  const point = { lat: Number(lat.toFixed(6)), lon: Number(wrapLongitude(lon).toFixed(6)) };
  latitude.value = point.lat;
  longitude.value = point.lon;
  const signal = beginRequest();
  markers?.clearLayers();
  mark(point, '#0b7661', 'Selected location');
  nearby.replaceChildren();
  nearby.hidden = true;
  status.textContent = 'Searching for nearby 360° panoramas…';
  try {
    const options = { token: token.value.trim(), mapillaryEndpoint: await localMapillary, signal };
    const providerCount = options.token || options.mapillaryEndpoint ? 4 : 3;
    signal.throwIfAborted();
    if (!wider) {
      const exact = await findPanoramas(point, { ...options, radius });
      if (exact.candidates.length) {
        await loadPanorama(exact.candidates, exact.unavailable, signal);
        return;
      }
      if (exact.unavailable.length === providerCount) {
        status.textContent = `Panorama search is unavailable${unavailableText(exact.unavailable)}.`;
        return;
      }
      status.textContent = 'No panorama found within 50 m. Looking for nearby capture points…';
    }
    const around = await findPanoramas(point, { ...options, radius: nearbyRadius });
    showNearby(point, around.candidates, around.unavailable);
    const info = unavailableText(around.unavailable);
    status.textContent = around.candidates.length
      ? `Nearby panoramas found. Choose a blue marker or a capture point from the list${info}.`
      : around.unavailable.length === providerCount
        ? `Panorama search is unavailable${info}.`
        : `No 360° panoramas found within 1 km${info}. Try another location.`;
  } catch (error) {
    showSearchError(error, signal);
  }
}

function showSearchError(error, signal) {
  if (!signal.aborted) status.textContent = error.message === 'WebGL'
    ? 'This browser could not start WebGL.'
    : 'Panorama search failed. Try again.';
}

async function loadPanorama(candidates, unavailable, signal) {
  const sourcesDown = unavailableText(unavailable);
  try {
    status.textContent = 'Panorama found. Loading image…';
    for (const candidate of candidates.slice(0, 5)) {
      let photo;
      try {
        photo = await fetchPhoto(candidate.image, signal);
      } catch {
        signal.throwIfAborted();
        continue;
      }
      signal.throwIfAborted();
      viewer ??= createViewer(stage);
      viewer.show(photo);
      photoMarker = mark(candidate, '#d68020', 'Capture location');
      showCredit(candidate);
      cardboard.disabled = false;
      cardboardInstall.hidden = navigator.standalone !== false || document.fullscreenEnabled;
      status.textContent = `Showing a 360° panorama from ${candidate.provider}${sourcesDown}.`;
      return;
    }
    status.textContent = `Panoramas were found. The images are temporarily unavailable${sourcesDown}.`;
  } catch (error) {
    showSearchError(error, signal);
  }
}

function setCardboard(enabled, track = false) {
  cardboardSession += 1;
  document.body.classList.toggle('explore-cardboard', enabled);
  cardboard.textContent = enabled ? 'Exit Cardboard' : 'Cardboard';
  cardboard.setAttribute('aria-pressed', String(enabled));
  cardboardNote.hidden = !enabled;
  viewer.setCardboard(enabled, track);
  if (!enabled) fullscreen.exit();
}

cardboard.addEventListener('click', async () => {
  if (cardboard.getAttribute('aria-pressed') === 'true') {
    setCardboard(false);
    return;
  }
  const permission = requestOrientation();
  cardboardNote.textContent = 'Hold your phone sideways and turn to look around. Drag if motion controls are unavailable.';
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
    rotate(-(event.clientX - drag.x) * .005, (event.clientY - drag.y) * .005);
    drag.x = event.clientX;
    drag.y = event.clientY;
  });
  canvas.addEventListener('lostpointercapture', () => { drag = undefined; });
  canvas.addEventListener('keydown', (event) => {
    const direction = { ArrowLeft: [.09, 0], ArrowRight: [-.09, 0], ArrowUp: [0, .09], ArrowDown: [0, -.09] }[event.key];
    if (!direction) return;
    event.preventDefault();
    rotate(...direction);
  });

  return {
    show(image) {
      const texture = new THREE.Texture(image);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.needsUpdate = true;
      surface.material.map = texture;
      surface.material.needsUpdate = true;
      camera.rotation.set(0, 0, 0, 'YXZ');
      canvas.hidden = false;
      resize();
    },
    clear() {
      surface.material.map?.dispose();
      surface.material.map = null;
      canvas.hidden = true;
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
