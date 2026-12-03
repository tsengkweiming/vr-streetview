import { basemap, basemapAttribution } from './basemap.js';

const tileSize = 256;
const maxLatitude = 85.05112878;

function locate(node) {
  const { latitude, longitude } = node;
  if (!Number.isFinite(latitude) || Math.abs(latitude) > maxLatitude ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180) return;
  try {
    const source = new URL(node.source_url);
    if (source.protocol !== 'https:' || !['www.mapillary.com', 'mapillary.com'].includes(source.hostname)) return;
  } catch {
    return;
  }
  return {
    x: (longitude + 180) / 360,
    y: (1 - Math.asinh(Math.tan(latitude * Math.PI / 180)) / Math.PI) / 2,
  };
}

export function createMinimap(panel, graph) {
  const start = locate(graph.nodes.get(graph.start_id));
  if (!start) return;

  const points = new Map();
  for (const node of graph.nodes.values()) {
    const point = locate(node);
    if (!point) continue;
    point.x += Math.round(start.x - point.x);
    points.set(node.id, point);
  }

  const canvas = panel.querySelector('canvas');
  const context = canvas.getContext('2d');
  if (!context) return;
  const current = panel.querySelector('#minimap-current');
  const status = panel.querySelector('#minimap-status');
  panel.querySelector('#minimap-attribution').innerHTML = basemapAttribution;
  const { width, height } = canvas;
  const xs = Array.from(points.values(), point => point.x);
  const ys = Array.from(points.values(), point => point.y);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  const fit = Math.min((width - 40) / (right - left), (height - 40) / (bottom - top));
  const zoom = Math.max(0, Math.min(19, Math.floor(Math.log2(fit / tileSize))));
  const worldTiles = 2 ** zoom;
  const scale = tileSize * worldTiles;
  const originX = (left + right) * scale / 2 - width / 2;
  const originY = (top + bottom) * scale / 2 - height / 2;
  for (const point of points.values()) {
    point.x = point.x * scale - originX;
    point.y = point.y * scale - originY;
  }

  const tiles = [];
  let active;

  function draw() {
    context.fillStyle = '#dce8e4';
    context.fillRect(0, 0, width, height);
    for (const { image, x, y } of tiles) context.drawImage(image, x, y, tileSize, tileSize);

    context.beginPath();
    for (const { from, to } of graph.edges) {
      const a = points.get(from), b = points.get(to);
      if (!a || !b) continue;
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
    }
    context.lineCap = 'round';
    context.lineWidth = 5;
    context.strokeStyle = '#fff';
    context.stroke();
    context.lineWidth = 2.5;
    context.strokeStyle = '#007f76';
    context.stroke();

    for (const point of points.values()) {
      context.beginPath();
      context.arc(point.x, point.y, 2.5, 0, Math.PI * 2);
      context.fillStyle = '#005c58';
      context.fill();
    }
    if (active) {
      context.beginPath();
      context.arc(active.x, active.y, 7, 0, Math.PI * 2);
      context.fillStyle = '#e84c35';
      context.strokeStyle = '#fff';
      context.lineWidth = 2;
      context.fill();
      context.stroke();
    }
  }

  panel.hidden = false;
  draw();
  // The route is static, so only request the tiles inside this viewport once.
  for (let row = Math.max(0, Math.floor(originY / tileSize));
    row < Math.min(worldTiles, Math.ceil((originY + height) / tileSize)); row++) {
    for (let column = Math.floor(originX / tileSize); column < Math.ceil((originX + width) / tileSize); column++) {
      const wrapped = (column % worldTiles + worldTiles) % worldTiles;
      const image = new Image();
      image.onload = () => {
        tiles.push({ image, x: column * tileSize - originX, y: row * tileSize - originY });
        draw();
      };
      image.onerror = () => { status.hidden = false; };
      image.src = basemap.replace('{z}', zoom).replace('{x}', wrapped).replace('{y}', row);
    }
  }

  return (node, label) => {
    active = points.get(node.id);
    current.hidden = !active;
    canvas.setAttribute('aria-label', active ? `Capture route. Current location: ${label}` : 'Capture route');
    if (active) {
      const { latitude, longitude } = node;
      current.href = `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=${zoom}/${latitude}/${longitude}`;
    }
    draw();
  };
}
