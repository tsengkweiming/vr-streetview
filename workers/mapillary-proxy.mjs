const pagesOrigin = 'https://tsengkweiming.github.io';
const route = '/api/mapillary/panoramas';
const fields = 'id,camera_type,geometry,computed_geometry,thumb_2048_url,creator,sequence,computed_compass_angle,compass_angle';

function response(body, status, cacheControl = 'no-store') {
  const headers = { 'Cache-Control': cacheControl };
  if (status !== 403) headers['Access-Control-Allow-Origin'] = pagesOrigin;
  return Response.json(body, {
    status,
    headers,
  });
}

function parseBox(value) {
  const parts = value?.split(',') ?? [];
  if (parts.length !== 4 || parts.some((part) => !part.trim())) return;
  const bounds = parts.map(Number);
  const [west, south, east, north] = bounds;
  if (bounds.every(Number.isFinite) && west >= -180 && east <= 180 &&
      south >= -90 && north <= 90 && west < east && south < north &&
      east - west <= .25 && north - south <= .019) return bounds.join(',');
}

function coordinates(geometry) {
  const point = geometry?.coordinates;
  if (geometry?.type === 'Point' && Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)) {
    return { type: 'Point', coordinates: point };
  }
}

function publicPhoto(photo) {
  if (!['spherical', 'equirectangular'].includes(photo?.camera_type) ||
      typeof photo.id !== 'string' || !/^\d+$/.test(photo.id)) return [];
  const geometry = coordinates(photo.geometry);
  const computed = coordinates(photo.computed_geometry);
  if (!geometry && !computed) return [];
  try {
    const image = new URL(photo.thumb_2048_url);
    if (image.protocol !== 'https:' || image.username || image.password ||
        image.searchParams.has('access_token')) return [];
    return [{
      id: photo.id, camera_type: photo.camera_type, geometry, computed_geometry: computed,
      thumb_2048_url: image.href,
      sequence: typeof photo.sequence === 'string' ? photo.sequence : undefined,
      computed_compass_angle: Number.isFinite(photo.computed_compass_angle) ? photo.computed_compass_angle : undefined,
      compass_angle: Number.isFinite(photo.compass_angle) ? photo.compass_angle : undefined,
      creator: typeof photo.creator?.username === 'string' ? { username: photo.creator.username } : undefined,
    }];
  } catch {
    return [];
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== route) return response({ error: 'Not found' }, 404);
    if (request.method !== 'GET') return response({ error: 'Method not allowed' }, 405);
    const origin = request.headers.get('Origin');
    if (origin && origin !== pagesOrigin) return response({ error: 'Origin not allowed' }, 403);
    const bbox = url.searchParams.size === 1 && parseBox(url.searchParams.get('bbox'));
    if (!bbox) return response({ error: 'Invalid bounding box' }, 400);
    if (!env.MAPILLARY_ACCESS_TOKEN) return response({ error: 'Mapillary is unavailable' }, 503);

    const upstream = new URL('https://graph.mapillary.com/images');
    upstream.search = new URLSearchParams({ bbox, fields, is_pano: 'true', limit: '100' });
    try {
      const result = await fetch(upstream, {
        headers: { Authorization: `OAuth ${env.MAPILLARY_ACCESS_TOKEN}` },
        signal: AbortSignal.timeout(7000),
        redirect: 'error',
      });
      if (!result.ok) throw new Error('Upstream request failed');
      const { data } = await result.json();
      if (!Array.isArray(data)) throw new Error('Invalid upstream response');
      return response({ data: data.slice(0, 100).flatMap(publicPhoto) }, 200, 'public, max-age=45');
    } catch {
      return response({ error: 'Mapillary is temporarily unavailable' }, 502);
    }
  },
};
