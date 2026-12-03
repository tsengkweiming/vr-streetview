import * as THREE from './vendor/three.module.js';
import { findPanoramas, wrapLongitude } from './panorama-sources.js';

const radius = 50;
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
const L = window.L;
let map;
let markers;
let pending;
let viewer;

if (L) {
  map = L.map('pick-map', { worldCopyJump: true }).setView([35.6975, 139.77178], 14);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
  }).addTo(map);
  markers = L.layerGroup().addTo(map);
  map.on('click', ({ latlng }) => select({ lat: latlng.lat, lon: latlng.lng }));
} else {
  document.querySelector('#pick-map').hidden = true;
  document.querySelector('#map-error').hidden = false;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const point = { lat: latitude.valueAsNumber, lon: longitude.valueAsNumber };
  map?.setView([point.lat, point.lon], Math.max(14, map.getZoom()));
  select(point);
});

function mark(point, color, label) {
  if (!markers) return;
  L.circleMarker([point.lat, point.lon], { radius: 7, color, fillOpacity: .75 })
    .bindTooltip(label).addTo(markers);
}

async function select({ lat, lon }) {
  const point = { lat: Number(lat.toFixed(6)), lon: Number(wrapLongitude(lon).toFixed(6)) };
  latitude.value = point.lat;
  longitude.value = point.lon;
  pending?.abort();
  pending = new AbortController();
  const { signal } = pending;
  const mapillaryToken = token.value.trim();
  markers?.clearLayers();
  mark(point, '#0b7661', '選定位置');
  credit.hidden = true;
  viewer?.clear();
  status.textContent = '正在查詢附近的 360° 全景…';
  try {
    const { candidates, unavailable } = await findPanoramas(point, {
      radius, token: mapillaryToken, signal,
    });
    const sourcesDown = unavailable.length ? `（暫時無法查詢 ${unavailable.join('、')}）` : '';
    if (!candidates.length) {
      status.textContent = unavailable.length === (mapillaryToken ? 3 : 2)
        ? `目前無法查詢全景${sourcesDown}。`
        : `${radius} 公尺內沒有查到 360° 全景${sourcesDown}。`;
      return;
    }
    status.textContent = '已找到全景，正在載入影像…';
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
      mark(candidate, '#d68020', '拍攝位置');
      showCredit(candidate);
      status.textContent = `正在顯示 ${candidate.provider} 的 360° 全景${sourcesDown}。`;
      return;
    }
    status.textContent = `找到候選全景，但影像暫時無法開啟${sourcesDown}。`;
  } catch (error) {
    if (!signal.aborted) status.textContent = error.message === 'WebGL'
      ? '此瀏覽器無法啟用 WebGL。'
      : '全景查詢遇到錯誤，請重試。';
  }
}

function showCredit(candidate) {
  let creator = candidate.creator;
  if (candidate.creatorIsMarkup) {
    const template = document.createElement('template');
    template.innerHTML = creator;
    creator = template.content.textContent.trim() || candidate.provider;
  }
  position.textContent = `拍攝點 ${candidate.lat.toFixed(6)}, ${candidate.lon.toFixed(6)} · 距選點 ${Math.round(candidate.distance)} 公尺`;
  source.href = candidate.source;
  source.textContent = `${creator}（${candidate.provider}）`;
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
  const surface = new THREE.Mesh(
    new THREE.SphereGeometry(10, 48, 24).scale(-1, 1, 1),
    new THREE.MeshBasicMaterial(),
  );
  scene.add(surface);
  const canvas = renderer.domElement;
  renderer.setPixelRatio(Math.min(1.6, window.devicePixelRatio));
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', '360 度全景，使用方向鍵旋轉視角');
  container.append(canvas);
  let yaw = 0;
  let pitch = 0;
  let drag;

  function draw() {
    if (!surface.material.map) return;
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
    renderer.render(scene, camera);
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = container;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    draw();
  }

  function rotate(horizontal, vertical) {
    yaw += horizontal;
    pitch = THREE.MathUtils.clamp(pitch + vertical, -1.53, 1.53);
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
      yaw = pitch = 0;
      canvas.hidden = false;
      resize();
    },
    clear() {
      surface.material.map?.dispose();
      surface.material.map = null;
      canvas.hidden = true;
    },
  };
}
