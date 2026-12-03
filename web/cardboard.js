import * as THREE from './vendor/three.module.js';

export async function requestOrientation() {
  const sensor = window.DeviceOrientationEvent;
  if (!sensor) throw new Error('This browser does not provide orientation data');
  if (typeof sensor.requestPermission !== 'function') return;

  let permission;
  try {
    permission = await sensor.requestPermission();
  } catch {
    throw new Error('Could not request permission to use orientation');
  }
  if (permission !== 'granted') {
    throw new Error('Permission to use orientation was not granted');
  }
}

export function createCardboardFullscreen(onExit) {
  const screen = document.documentElement;
  let requested = false;
  document.addEventListener('fullscreenchange', () => {
    if (requested && !document.fullscreenElement) {
      requested = false;
      onExit();
    }
  });

  return {
    enter() {
      if (!document.fullscreenEnabled || document.fullscreenElement ||
          typeof screen.requestFullscreen !== 'function') return;
      requested = true;
      screen.requestFullscreen().then(() => {
        if (!requested && document.fullscreenElement === screen) {
          void document.exitFullscreen().catch(() => {});
        }
      }, () => { requested = false; });
    },
    exit() {
      const owned = requested;
      requested = false;
      if (owned && document.fullscreenElement === screen) {
        void document.exitFullscreen().catch(() => {});
      }
    },
  };
}

export function trackOrientation(camera, onReading) {
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const device = new THREE.Quaternion();
  const inverseStart = new THREE.Quaternion();
  const initialView = new THREE.Quaternion();
  const screenRotation = new THREE.Quaternion();
  const screenAxis = new THREE.Vector3(0, 0, 1);
  const phoneRotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  const radians = Math.PI / 180;
  let ready = false;

  function receive({ alpha, beta, gamma }) {
    if (![alpha, beta, gamma].every(Number.isFinite)) return;
    const screenAngle = window.screen.orientation?.angle ?? window.orientation ?? 0;
    euler.set(beta * radians, alpha * radians, -gamma * radians);
    screenRotation.setFromAxisAngle(screenAxis, -screenAngle * radians);
    device.setFromEuler(euler).multiply(phoneRotation).multiply(screenRotation);
    if (!ready) {
      inverseStart.copy(device).invert();
      initialView.copy(camera.quaternion);
      ready = true;
    }
    camera.quaternion.copy(initialView).multiply(inverseStart).multiply(device);
    onReading?.();
  }

  return {
    start() {
      ready = false;
      window.addEventListener('deviceorientation', receive);
    },
    stop() {
      window.removeEventListener('deviceorientation', receive);
      ready = false;
    },
  };
}

export function renderSplit(renderer, scene, camera, stereo, width, height) {
  camera.updateMatrixWorld();
  stereo.update(camera);
  const left = Math.floor(width / 2);
  renderer.setScissorTest(true);
  renderer.setScissor(0, 0, left, height);
  renderer.setViewport(0, 0, left, height);
  renderer.render(scene, stereo.cameraL);
  renderer.setScissor(left, 0, width - left, height);
  renderer.setViewport(left, 0, width - left, height);
  renderer.render(scene, stereo.cameraR);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, width, height);
}
