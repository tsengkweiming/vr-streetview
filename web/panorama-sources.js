const mapillaryLicense = 'https://creativecommons.org/licenses/by-sa/4.0/';
const commonsCategory = 'Category:360° panoramas with equirectangular projection';

function numeric(value) {
  return value == null || value === '' ? NaN : Number(value);
}

export function wrapLongitude(lon) {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

export function distanceMetres(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = wrapLongitude(b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) *
    Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function compassHeading(value) {
  const heading = numeric(value);
  if (heading >= 0 && heading <= 360) return heading % 360;
}

function endpoint(base, params) {
  const url = new URL(base);
  url.search = new URLSearchParams(params).toString();
  return url;
}

async function nearbyKartaView(point, radius, read) {
  const result = await read(endpoint('https://api.kartaview.org/2.0/photo/', {
    lat: point.lat, lng: point.lon, radius: Math.min(500, radius),
  }));
  if (result.status?.httpCode && Number(result.status.httpCode) !== 200 ||
      !Array.isArray(result.result?.data)) throw new Error('Unexpected KartaView response');
  return result.result.data.filter((photo) =>
    photo.projection === 'SPHERE' && Number(photo.fieldOfView) === 360
  ).map((photo) => ({
    provider: 'KartaView', id: photo.id, lat: numeric(photo.lat), lon: numeric(photo.lng),
    image: photo.imageProcUrl,
    source: photo.sequenceId != null
      ? `https://kartaview.org/details/${encodeURIComponent(photo.sequenceId)}/${encodeURIComponent(photo.sequenceIndex ?? 0)}`
      : `https://kartaview.org/map/@${numeric(photo.lat)},${numeric(photo.lng)},18z`,
    creator: photo.user?.name || photo.user?.username || 'KartaView contributors',
    license: 'CC BY-SA 4.0', licenseUrl: mapillaryLicense,
  }));
}

async function nearbyCommons(point, radius, read) {
  const result = await read(endpoint('https://commons.wikimedia.org/w/api.php', {
    action: 'query', format: 'json', formatversion: '2', origin: '*',
    generator: 'geosearch', ggscoord: `${point.lat}|${point.lon}`,
    ggsradius: Math.max(10, radius), ggsnamespace: '6', ggslimit: '50',
    prop: 'coordinates|categories|imageinfo', clcategories: commonsCategory,
    iiprop: 'url|size|metadata|extmetadata|user', iiurlwidth: '4096',
    iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl',
  }));
  return (result.query?.pages ?? []).flatMap((page) => {
    const info = page.imageinfo?.[0];
    const coordinate = page.coordinates?.[0];
    if (!info || !coordinate) return [];
    const projected = info.metadata?.some(({ name, value }) =>
      name.toLowerCase() === 'projectiontype' && String(value).toLowerCase() === 'equirectangular'
    );
    const categorized = page.categories?.some((category) => category.title === commonsCategory);
    const metadata = info.extmetadata;
    if ((!projected && !categorized) || Number(info.width) !== Number(info.height) * 2 ||
        !metadata?.LicenseUrl?.value || !metadata.LicenseShortName?.value) return [];
    return [{
      provider: 'Wikimedia Commons', id: page.pageid, lat: numeric(coordinate.lat),
      lon: numeric(coordinate.lon), image: info.thumburl ?? info.url,
      source: info.descriptionurl, creator: metadata.Artist?.value || info.user || 'Wikimedia Commons',
      creatorIsMarkup: Boolean(metadata.Artist?.value),
      license: metadata.LicenseShortName.value, licenseUrl: metadata.LicenseUrl.value,
    }];
  });
}

function searchBoxes({ lat, lon }, radius) {
  const dLat = radius / 111_100;
  const dLon = Math.min(180, dLat / Math.max(1e-8, Math.cos(lat * Math.PI / 180)));
  const south = Math.max(-90, lat - dLat);
  const north = Math.min(90, lat + dLat);
  const west = lon - dLon;
  const east = lon + dLon;
  if (west < -180) return [[west + 360, south, 180, north], [-180, south, east, north]];
  if (east > 180) return [[west, south, 180, north], [-180, south, east - 360, north]];
  return [[west, south, east, north]];
}

async function nearbyPanoramax(point, radius, read) {
  const results = await Promise.all(searchBoxes(point, radius).map((box) =>
    read(endpoint('https://api.panoramax.xyz/api/search', { bbox: box.join(','), limit: '100' }))
  ));
  return results.flatMap((result) => {
    if (!Array.isArray(result.features)) throw new Error('Unexpected Panoramax response');
    return result.features.flatMap((photo) => {
      const properties = photo.properties;
      if (photo.geometry?.type !== 'Point' ||
          Number(properties?.['pers:interior_orientation']?.field_of_view) !== 360 ||
          !properties.license) return [];
      const [lon, lat] = photo.geometry.coordinates ?? [];
      return [{
        provider: 'Panoramax', id: photo.id, lat: numeric(lat), lon: numeric(lon),
        sequence: typeof photo.collection === 'string' ? photo.collection : undefined,
        heading: compassHeading(properties['view:azimuth']),
        image: photo.assets?.hd?.href ?? photo.assets?.sd?.href,
        source: photo.links?.find((link) => link.rel === 'self')?.href,
        creator: properties['geovisio:producer'] ||
          photo.providers?.find((provider) => provider.roles?.includes('producer'))?.name || 'Panoramax contributors',
        license: properties.license,
        licenseUrl: photo.links?.find((link) => link.rel === 'license')?.href,
      }];
    });
  });
}

async function nearbyMapillary(point, radius, token, mapillaryEndpoint, read) {
  const results = await Promise.all(searchBoxes(point, radius).map((box) => {
    const bbox = box.join(',');
    return read(token
      ? endpoint('https://graph.mapillary.com/images', {
        bbox, is_pano: 'true', limit: '100', access_token: token,
        fields: 'id,camera_type,geometry,computed_geometry,thumb_2048_url,creator,sequence,computed_compass_angle,compass_angle',
      })
      : endpoint(mapillaryEndpoint, { bbox }));
  }));
  return results.flatMap((result) => {
    if (!Array.isArray(result.data)) throw new Error('Unexpected Mapillary response');
    return result.data.flatMap((photo) => {
      if (!['spherical', 'equirectangular'].includes(photo.camera_type)) return [];
      const [lon, lat] = photo.computed_geometry?.coordinates ?? photo.geometry?.coordinates ?? [];
      return [{
        provider: 'Mapillary', id: photo.id, lat: numeric(lat), lon: numeric(lon),
        sequence: typeof photo.sequence === 'string' ? photo.sequence : undefined,
        heading: compassHeading(photo.computed_compass_angle) ?? compassHeading(photo.compass_angle),
        image: photo.thumb_2048_url, source: `https://www.mapillary.com/app/?pKey=${encodeURIComponent(photo.id)}`,
        creator: photo.creator?.username || 'Mapillary contributors',
        license: 'CC BY-SA 4.0', licenseUrl: mapillaryLicense,
      }];
    });
  });
}

export function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export async function findPanoramas(point, {
  radius = 50, token = '', mapillaryEndpoint, signal, fetcher = fetch, provider,
} = {}) {
  if (!Number.isFinite(point.lat) || Math.abs(point.lat) > 90 || !Number.isFinite(point.lon) ||
      !Number.isInteger(radius) || radius < 1 || radius > 1000) throw new RangeError('Invalid panorama search');
  point = { lat: point.lat, lon: wrapLongitude(point.lon) };
  async function read(url) {
    const timeout = AbortSignal.timeout(9_000);
    const response = await fetcher(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new Error('Panorama provider unavailable');
    const result = await response.json();
    if (result.error) throw new Error('Panorama provider returned an error');
    return result;
  }
  const providers = [
    ['KartaView', () => nearbyKartaView(point, radius, read)],
    ['Wikimedia Commons', () => nearbyCommons(point, radius, read)],
    ['Panoramax', () => nearbyPanoramax(point, radius, read)],
  ];
  if (token || mapillaryEndpoint) providers.push(['Mapillary', () => nearbyMapillary(point, radius, token, mapillaryEndpoint, read)]);
  const sources = providers.filter(([name]) => !provider || name === provider);
  const results = await Promise.allSettled(sources.map(([, request]) => request()));
  signal?.throwIfAborted();
  const candidates = [];
  const unavailable = [];
  const seen = new Set();
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') {
      unavailable.push(sources[index][0]);
      continue;
    }
    for (const candidate of result.value) {
      const key = `${candidate.provider}:${candidate.id}`;
      const distance = distanceMetres(point, candidate);
      if (candidate.id == null || seen.has(key) || !httpsUrl(candidate.image) ||
          !httpsUrl(candidate.source) || !httpsUrl(candidate.licenseUrl) ||
          Math.abs(candidate.lat) > 90 || Math.abs(candidate.lon) > 180 ||
          !Number.isFinite(distance) || distance > radius) continue;
      candidates.push({ ...candidate, distance });
      seen.add(key);
    }
  }
  candidates.sort((a, b) => a.distance - b.distance);
  return { candidates, unavailable };
}
