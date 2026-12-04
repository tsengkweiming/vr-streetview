import { distanceMetres, wrapLongitude } from './panorama-sources.js';

const radians = Math.PI / 180;
export const navigationRadius = 50;

export function navigationNeighbors(current, candidates) {
  if (!current.sequence || !Number.isFinite(current.heading)) return [];
  const nearby = [];
  const seen = new Set([String(current.id)]);
  for (const candidate of candidates) {
    if (candidate.provider !== current.provider || candidate.sequence !== current.sequence ||
        !Number.isFinite(candidate.heading) || seen.has(String(candidate.id))) continue;
    const distance = distanceMetres(current, candidate);
    if (!Number.isFinite(distance) || distance < 2 || distance > navigationRadius) continue;
    seen.add(String(candidate.id));
    const start = current.lat * radians;
    const end = candidate.lat * radians;
    const longitude = wrapLongitude(candidate.lon - current.lon) * radians;
    const east = Math.sin(longitude) * Math.cos(end);
    const north = Math.cos(start) * Math.sin(end) - Math.sin(start) * Math.cos(end) * Math.cos(longitude);
    const bearing = (Math.atan2(east, north) / radians + 360) % 360;
    nearby.push({ candidate, bearing, distance });
  }
  const directions = [];
  for (const link of nearby.sort((a, b) => a.distance - b.distance)) {
    if (directions.some(({ bearing }) => Math.abs(wrapLongitude(bearing - link.bearing)) < 45)) continue;
    directions.push(link);
    if (directions.length === 6) break;
  }
  return directions;
}

export function createPanoramaTargets(container, camera, onMove) {
  const overlay = document.createElement('div');
  overlay.className = 'panorama-targets';
  overlay.hidden = true;
  container.append(overlay);
  const eyes = Array.from({ length: 2 }, () => {
    const pane = document.createElement('div');
    pane.className = 'panorama-eye';
    const reticle = document.createElement('span');
    reticle.className = 'panorama-reticle';
    reticle.hidden = true;
    reticle.setAttribute('aria-hidden', 'true');
    const feedback = document.createElement('span');
    feedback.className = 'panorama-feedback';
    feedback.hidden = true;
    pane.append(reticle, feedback);
    overlay.append(pane);
    return { pane, reticle, feedback };
  });
  eyes[1].pane.setAttribute('aria-hidden', 'true');
  const projected = camera.position.clone();
  const look = camera.position.clone();
  const gazeThreshold = Math.cos(5.5 * radians);
  const rearmThreshold = Math.cos(10 * radians);
  let targets = [];
  let dwell;
  let gazeAnchor;
  let busy = false;

  function cancelDwell() {
    clearTimeout(dwell?.timer);
    dwell = undefined;
    for (const { reticle } of eyes) reticle.classList.remove('is-aimed');
  }

  function move(target) {
    if (busy) return;
    cancelDwell();
    onMove(target.candidate);
  }

  function updateGaze(enabled) {
    if (!enabled) {
      cancelDwell();
      gazeAnchor = undefined;
      return;
    }
    camera.getWorldDirection(look);
    if (gazeAnchor && gazeAnchor.dot(look) < rearmThreshold) gazeAnchor = undefined;
    const aimed = busy || gazeAnchor ? undefined : targets.find(({ direction }) => direction.dot(look) >= gazeThreshold);
    if (dwell?.target === aimed) return;
    cancelDwell();
    if (!aimed) return;
    for (const { reticle } of eyes) reticle.classList.add('is-aimed');
    dwell = { target: aimed, timer: setTimeout(() => {
      if (document.hidden) {
        cancelDwell();
      } else {
        gazeAnchor = camera.getWorldDirection(look).clone();
        move(aimed);
      }
    }, 1500) };
  }

  return {
    setLinks(links) {
      cancelDwell();
      for (const { buttons } of targets) buttons.forEach((button) => button.remove());
      targets = links.map(({ candidate, bearing, distance }) => {
        const angle = bearing * radians;
        const direction = camera.position.clone().set(Math.sin(angle), -.27, -Math.cos(angle)).normalize();
        const buttons = eyes.map(({ pane }, index) => {
          const button = document.createElement('button');
          button.className = 'panorama-step';
          button.type = 'button';
          button.textContent = '↑';
          button.setAttribute('aria-label', `Move to panorama ${Math.round(distance)} m away`);
          if (index) button.tabIndex = -1;
          button.disabled = busy;
          button.addEventListener('click', () => move({ candidate }));
          pane.append(button);
          return button;
        });
        return { candidate, direction, point: direction.clone().multiplyScalar(4), buttons };
      });
    },
    setFeedback(message, pending = false) {
      busy = pending;
      if (pending) cancelDwell();
      for (const { buttons } of targets) buttons.forEach((button) => { button.disabled = pending; });
      for (const { feedback } of eyes) {
        feedback.textContent = message;
        feedback.hidden = !message;
      }
    },
    render(cameras, tracking) {
      overlay.hidden = false;
      const split = cameras.length === 2;
      overlay.classList.toggle('is-split', split);
      for (const [index, eye] of eyes.entries()) {
        eye.pane.hidden = !cameras[index];
        eye.reticle.hidden = !tracking || (!targets.length && !busy);
        if (!cameras[index]) continue;
        for (const { point, buttons } of targets) {
          const button = buttons[index];
          projected.copy(point).project(cameras[index]);
          button.hidden = projected.z < -1 || projected.z > 1 ||
            Math.abs(projected.x) > .94 || Math.abs(projected.y) > .9;
          if (button.hidden) continue;
          button.style.left = `${(projected.x + 1) * 50}%`;
          button.style.top = `${(1 - projected.y) * 50}%`;
        }
      }
      updateGaze(split && tracking);
    },
    step(sign) {
      camera.getWorldDirection(look);
      const length = Math.hypot(look.x, look.z);
      let best;
      let alignment = .5;
      for (const target of targets) {
        const { x, z } = target.direction;
        const score = sign * (x * look.x + z * look.z) / (length * Math.hypot(x, z));
        if (score > alignment) {
          alignment = score;
          best = target;
        }
      }
      if (best) move(best);
    },
    hide() {
      overlay.hidden = true;
      this.setLinks([]);
      this.setFeedback('');
      gazeAnchor = undefined;
    },
  };
}
