import * as THREE from './vendor/three.module.js';
import { loadFrame, panoramaBackdrop, releaseFrame, setBlend, updateBackdrop, worldPosition } from './panorama.js';
import { createMinimap } from './minimap.js';
import { createCardboardFullscreen, renderSplit, requestOrientation, trackOrientation } from './cardboard.js';

const view = document.querySelector('#view');
const status = document.querySelector('#status');
const position = document.querySelector('#current');
const routes = document.querySelector('#routes');
const waypoints = document.querySelector('#waypoints');
const attribution = document.querySelector('#attribution');
const cardboardButton = document.querySelector('#cardboard');
const xrButton = document.querySelector('#webxr');
const root = new URL('./data/', import.meta.url);
const duration = 800;

function message(text = '') {
  status.textContent = text;
  status.hidden = !text;
}

class ViewerError extends Error {}

function graphFrom(value) {
  const validVector = (vector) => Array.isArray(vector) && vector.length === 3 && vector.every(Number.isFinite);
  if (value.schema_version !== 1 || value.rotation_convention !== 'mapillary_angle_axis_world_to_camera_radians' ||
      !Array.isArray(value.nodes) || !Array.isArray(value.edges)) {
    throw new ViewerError('The navigation graph has an unsupported format.');
  }
  const nodes = new Map();
  const adjacent = new Map();
  for (const node of value.nodes) {
    if (typeof node.id !== 'string' || nodes.has(node.id) || !validVector(node.enu) || !validVector(node.rotation)) {
      throw new ViewerError('The navigation graph contains an invalid panorama.');
    }
    nodes.set(node.id, node);
    adjacent.set(node.id, []);
  }
  for (const edge of value.edges) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to) || edge.from === edge.to || !(edge.distance_m > 0)) {
      throw new ViewerError('The navigation graph contains an invalid connection.');
    }
    adjacent.get(edge.from).push({ node: nodes.get(edge.to), distance: edge.distance_m });
    adjacent.get(edge.to).push({ node: nodes.get(edge.from), distance: edge.distance_m });
  }
  if (!nodes.has(value.start_id)) throw new ViewerError('The navigation graph is missing a starting panorama.');
  return { ...value, nodes, adjacent };
}

function safeLink(text, href) {
  try {
    const address = new URL(href);
    if (address.protocol !== 'https:') return;
    const link = document.createElement('a');
    link.textContent = text;
    link.href = address.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    attribution.append(link);
  } catch {
    return;
  }
}

function idLabel(node) {
  const sample = /^sample-(\d+)$/.exec(node.id);
  if (sample) return `Test Point ${sample[1]}`;
  return node.label_en || `Panorama ${node.id}`;
}

async function start() {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    throw new ViewerError('WebGL 2 is unavailable on this device.');
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.6));
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  renderer.domElement.tabIndex = 0;
  renderer.domElement.setAttribute('aria-label', 'Street view');
  view.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#182a30');
  const camera = new THREE.PerspectiveCamera(64, 1, 0.04, 180);
  const rig = new THREE.Group();
  rig.add(camera);
  scene.add(rig);
  const stereo = new THREE.StereoCamera();
  stereo.aspect = .5;
  const orientation = trackOrientation(camera);
  const backdrop = panoramaBackdrop();
  scene.add(backdrop);

  const graphResponse = await fetch(new URL('graph.json', root));
  if (!graphResponse.ok) throw new ViewerError('The street view data is unavailable.');
  const graph = graphFrom(await graphResponse.json());
  const updateMinimap = createMinimap(document.querySelector('#minimap'), graph);
  const cache = new Map();
  let active;
  let travel;
  let pending = false;
  let yaw = 0;
  let pitch = 0;
  let isCardboard = false;
  let cardboardSession = 0;
  const fullscreen = createCardboardFullscreen(() => setCardboard(false));
  let pointer;
  const keys = new Set();
  const move = new THREE.Vector3();
  const lean = new THREE.Vector3();
  const screen = new THREE.Vector3();
  const direction = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const temporary = new THREE.Vector3();
  const yawAxis = new THREE.Vector3(0, 1, 0);
  const markers = [];
  let width = 1;
  let height = 1;
  let previousTime = performance.now();

  function read(node) {
    if (!cache.has(node.id)) {
      const frame = loadFrame(node, root).catch((error) => {
        if (cache.get(node.id) === frame) cache.delete(node.id);
        throw error;
      });
      cache.set(node.id, frame);
    }
    return cache.get(node.id);
  }

  function retainNeighborhood() {
    const nearby = graph.adjacent.get(active.node.id).map(({ node }) => node);
    const required = new Set([active.node.id, ...nearby.map(({ id }) => id)]);
    for (const [id, promise] of cache) {
      if (required.has(id)) continue;
      cache.delete(id);
      promise.then(releaseFrame, () => {});
    }
    for (const node of nearby) read(node).catch(() => {});
  }

  function refreshNavigation() {
    const label = idLabel(active.node);
    position.textContent = label;
    updateMinimap?.(active.node, label);
    attribution.replaceChildren(document.createTextNode(graph.attribution ?? ''));
    if (active.node.creator) {
      safeLink(active.node.creator, `https://www.mapillary.com/app/?username=${encodeURIComponent(active.node.creator)}`);
    }
    safeLink('Photo Source', active.node.source_url);
    safeLink('License', graph.license_url);
    routes.replaceChildren();
    waypoints.replaceChildren();
    markers.length = 0;
    for (const { node, distance } of graph.adjacent.get(active.node.id)) {
      const label = `${idLabel(node)} · ${distance.toFixed(1)} m`;
      const button = document.createElement('button');
      button.textContent = label;
      button.addEventListener('click', () => navigate(node));
      routes.append(button);
      const marker = document.createElement('button');
      marker.textContent = '•';
      marker.setAttribute('aria-label', `Go to ${label}`);
      marker.addEventListener('click', () => navigate(node));
      waypoints.append(marker);
      markers.push({ node, button: marker, location: worldPosition(node).add(new THREE.Vector3(0, -1.3, 0)) });
    }
  }

  function navigateFacing(viewpoint = camera) {
    viewpoint.getWorldDirection(direction);
    viewpoint.getWorldPosition(temporary);
    let best = .72;
    let node;
    for (const marker of markers) {
      const angle = screen.copy(marker.location).sub(temporary).normalize().dot(direction);
      if (angle > best) {
        best = angle;
        node = marker.node;
      }
    }
    if (node) navigate(node);
  }

  async function navigate(node) {
    if (pending || travel) return;
    pending = true;
    try {
      const frame = await read(node);
      scene.add(frame.mesh);
      travel = { frame, start: performance.now() };
      message();
    } catch {
      message('Could not load this panorama.');
    } finally {
      pending = false;
    }
  }

  function fitViewport() {
    width = Math.max(1, view.clientWidth);
    height = Math.max(1, view.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (!renderer.xr.isPresenting) renderer.setSize(width, height, false);
  }

  renderer.domElement.addEventListener('pointerdown', (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    renderer.domElement.focus({ preventScroll: true });
    renderer.domElement.setPointerCapture(event.pointerId);
  });
  renderer.domElement.addEventListener('pointermove', (event) => {
    if (!pointer || isCardboard || renderer.xr.isPresenting) return;
    yaw -= (event.clientX - pointer.x) * .004;
    pitch = THREE.MathUtils.clamp(pitch - (event.clientY - pointer.y) * .004, -1.48, 1.48);
    pointer = { x: event.clientX, y: event.clientY };
  });
  renderer.domElement.addEventListener('lostpointercapture', () => { pointer = undefined; });
  renderer.domElement.addEventListener('pointerup', () => { if (isCardboard) navigateFacing(); });
  renderer.domElement.addEventListener('keydown', (event) => {
    if (/^Key[WASD]$/.test(event.code)) {
      keys.add(event.code);
      event.preventDefault();
    }
  });
  window.addEventListener('keyup', (event) => keys.delete(event.code));
  window.addEventListener('blur', () => keys.clear());
  new ResizeObserver(fitViewport).observe(view);

  function setCardboard(enabled) {
    cardboardSession += 1;
    isCardboard = enabled;
    if (!enabled) {
      orientation.stop();
      fullscreen.exit();
    }
    document.body.classList.toggle('stereo', isCardboard);
    cardboardButton.textContent = isCardboard ? 'Exit Cardboard' : 'Cardboard';
    cardboardButton.setAttribute('aria-pressed', String(isCardboard));
    fitViewport();
    message();
  }

  cardboardButton.addEventListener('click', async () => {
    if (isCardboard) {
      setCardboard(false);
      return;
    }
    const permission = requestOrientation();
    lean.set(0, 0, 0);
    setCardboard(true);
    const session = cardboardSession;
    fullscreen.enter();
    try {
      await permission;
      if (session === cardboardSession) orientation.start();
    } catch (error) {
      if (session === cardboardSession) {
        setCardboard(false);
        message(error.message);
      }
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isCardboard) setCardboard(false);
  });

  if (navigator.xr) {
    navigator.xr.isSessionSupported('immersive-vr').then((supported) => { xrButton.hidden = !supported; }).catch(() => {});
    xrButton.addEventListener('click', async () => {
      try {
        const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['bounded-floor'] });
        await renderer.xr.setSession(session);
      } catch {
        message('Could not start VR.');
      }
    });
    renderer.xr.addEventListener('sessionend', fitViewport);
    for (let index = 0; index < 2; index += 1) {
      const controller = renderer.xr.getController(index);
      controller.addEventListener('select', () => navigateFacing(renderer.xr.getCamera()));
      rig.add(controller);
    }
  }

  active = await read(graph.nodes.get(graph.start_id));
  scene.add(active.mesh);
  const forward = active.direction;
  yaw = Math.atan2(-forward.x, -forward.z);
  pitch = Math.asin(forward.y);
  fitViewport();
  refreshNavigation();
  retainNeighborhood();
  message();

  renderer.setAnimationLoop((now) => {
    const dt = Math.min(.05, Math.max(0, (now - previousTime) / 1000));
    previousTime = now;
    worldPosition(active.node, origin);
    let other;
    let weight = 0;
    if (travel) {
      weight = Math.min(1, (now - travel.start) / duration);
      other = travel.frame;
      origin.lerp(worldPosition(other.node, temporary), weight);
      if (weight === 1) {
        active.mesh.removeFromParent();
        active = other;
        travel = undefined;
        other = undefined;
        weight = 0;
        refreshNavigation();
        retainNeighborhood();
      }
    }

    if (!renderer.xr.isPresenting && !isCardboard) {
      camera.rotation.set(pitch, yaw, 0, 'YXZ');
      move.set(Number(keys.has('KeyD')) - Number(keys.has('KeyA')), 0,
        Number(keys.has('KeyS')) - Number(keys.has('KeyW'))).clampLength(0, 1).multiplyScalar(travel ? 0 : .5);
      lean.lerp(move, Math.min(1, dt * 10));
      origin.add(temporary.copy(lean).applyAxisAngle(yawAxis, yaw));
    }
    rig.position.copy(origin);
    rig.updateMatrixWorld(true);
    setBlend(active, other, weight);
    if (other) setBlend(other, active, 1 - weight);
    updateBackdrop(backdrop, origin, active, other, weight);

    for (const marker of markers) {
      screen.copy(marker.location).project(camera);
      const visible = !travel && screen.z > -1 && screen.z < 1 && Math.abs(screen.x) < .95 && Math.abs(screen.y) < .92;
      marker.button.hidden = !visible;
      if (visible) {
        marker.button.style.left = `${(screen.x + 1) * 50}%`;
        marker.button.style.top = `${(1 - screen.y) * 50}%`;
      }
    }

    if (isCardboard && !renderer.xr.isPresenting) {
      renderSplit(renderer, scene, camera, stereo, width, height);
    } else {
      renderer.render(scene, camera);
    }
  });
}

start().catch((error) => {
  message(error instanceof ViewerError ? error.message : 'Could not load the street view.');
  cardboardButton.disabled = true;
});
