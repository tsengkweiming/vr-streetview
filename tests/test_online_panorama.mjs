import assert from 'node:assert/strict';
import test from 'node:test';

import { findPanoramas } from '../web/panorama-sources.js';

const center = { lat: 25, lon: 121 };
const kartaHost = 'api.kartaview.org';
const commonsHost = 'commons.wikimedia.org';
const mapillaryHost = 'graph.mapillary.com';
const panoramaxHost = 'api.panoramax.xyz';
const localMapillaryEndpoint = 'https://demo.example/nearby';

function kartaPhoto(id, overrides = {}) {
  return {
    id,
    lat: center.lat,
    lng: center.lon,
    projection: 'SPHERE',
    fieldOfView: '360',
    imageProcUrl: `https://cdn.kartaview.org/test/${id}.jpg`,
    ...overrides,
  };
}

function panoramaxPhoto(id, lng, fieldOfView = 360) {
  return {
    type: 'Feature',
    id,
    geometry: { type: 'Point', coordinates: [lng, center.lat] },
    properties: { license: 'CC BY-SA 4.0', 'pers:interior_orientation': { field_of_view: fieldOfView } },
    assets: { hd: { href: `https://api.panoramax.xyz/test/${id}/hd.jpg` } },
    links: [
      { rel: 'self', href: `https://api.panoramax.xyz/test/${id}` },
      { rel: 'license', href: 'https://creativecommons.org/licenses/by-sa/4.0/' },
    ],
  };
}

function mockProviders({ karta = [], panoramax = [], failedHost } = {}) {
  const requests = [];
  async function fetcher(input, init) {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers ?? input?.headers);
    requests.push({ url, headers });
    if (url.hostname === failedHost) return new Response(null, { status: 503 });
    switch (url.hostname) {
      case kartaHost:
        return Response.json({ result: { data: karta } });
      case commonsHost:
        return Response.json({ query: { pages: [] } });
      case panoramaxHost:
        return Response.json({ type: 'FeatureCollection', features: panoramax });
      case mapillaryHost:
        return Response.json({ data: [] });
      case 'demo.example':
        assert.equal(url.pathname, '/nearby');
        return Response.json({ data: [] });
      default:
        assert.fail(`Unexpected provider host: ${url.hostname}`);
    }
  }
  return { fetcher, requests };
}

test('sorts nearby spherical panoramas and rejects flat, distant, or non-HTTPS images', async () => {
  const far = kartaPhoto(1, { lng: center.lon + 0.0003 });
  const near = kartaPhoto(2, { lng: center.lon + 0.0001 });
  const { fetcher } = mockProviders({
    karta: [
      far,
      kartaPhoto(3, { projection: 'PLANE' }),
      kartaPhoto(4, { lng: center.lon + 0.01 }),
      kartaPhoto(5, { imageProcUrl: 'http://cdn.kartaview.org/test/5.jpg' }),
      near,
    ],
  });

  const { candidates, unavailable } = await findPanoramas(center, { fetcher });

  assert.deepEqual(candidates.map(({ id, provider, image }) => [String(id), provider, image]), [
    ['2', 'KartaView', near.imageProcUrl],
    ['1', 'KartaView', far.imageProcUrl],
  ]);
  assert.ok(candidates[0].distance > 0 && candidates[0].distance < candidates[1].distance);
  assert.ok(candidates[1].distance < 50);
  assert.deepEqual(unavailable, []);
});

test('reports upstream errors separately from empty results', async () => {
  const { fetcher, requests } = mockProviders({ failedHost: kartaHost });

  const result = await findPanoramas(center, { fetcher });

  assert.deepEqual(result, { candidates: [], unavailable: ['KartaView'] });
  assert.ok(requests.some(({ url }) => url.hostname === commonsHost));
  assert.ok(requests.every(({ url }) => url.hostname !== mapillaryHost));
});

test('only sends the optional Mapillary token to Mapillary and supports tokenless proxy queries', async () => {
  const token = 'test-mapillary-token';
  const { fetcher, requests } = mockProviders();

  await findPanoramas(center, { token, fetcher });

  function sendsToken({ url, headers }) {
    return url.href.includes(token) || [...headers.values()].some(value => value.includes(token));
  }
  assert.ok(requests.some(request => request.url.hostname === mapillaryHost && sendsToken(request)));
  assert.ok(requests.some(({ url }) => url.hostname === kartaHost));
  assert.ok(requests.some(({ url }) => url.hostname === commonsHost));
  assert.ok(requests.filter(({ url }) => url.hostname !== mapillaryHost).every(request => !sendsToken(request)));

  const proxy = mockProviders();
  assert.deepEqual(await findPanoramas(center, { mapillaryEndpoint: localMapillaryEndpoint, fetcher: proxy.fetcher }),
    { candidates: [], unavailable: [] });
  const proxiedRequest = proxy.requests.find(({ url }) => url.hostname === 'demo.example');
  assert.ok(proxiedRequest);
  assert.deepEqual([...proxiedRequest.url.searchParams.keys()], ['bbox']);
  assert.ok(proxy.requests.every(({ url }) => url.hostname !== mapillaryHost));
});

test('splits Mapillary bounding boxes across the antimeridian', async () => {
  const { fetcher, requests } = mockProviders();

  await findPanoramas({ lat: 0, lon: 179.9999 }, { token: 'test-mapillary-token', fetcher });

  const boxes = requests.filter(({ url }) => url.hostname === mapillaryHost)
    .map(({ url }) => url.searchParams.get('bbox'));
  assert.equal(boxes.length, 2);
  const coordinates = boxes.map(box => box.split(',').map(Number));
  assert.ok(coordinates.every(([west, south, east, north]) => -180 <= west && west < east && east <= 180 && south < 0 && 0 < north));
  assert.ok(coordinates.some(([west]) => west === -180));
  assert.ok(coordinates.some(([, , east]) => east === 180));
});

test('includes full Panoramax panoramas out to the requested radius and caps the KartaView request', async () => {
  const full = panoramaxPhoto('full', center.lon + 0.007);
  const { fetcher, requests } = mockProviders({
    panoramax: [full, panoramaxPhoto('narrow', center.lon + 0.001, 90), panoramaxPhoto('distant', center.lon + 0.015)],
  });

  const { candidates, unavailable } = await findPanoramas(center, { radius: 1000, fetcher });

  assert.deepEqual(candidates.map(({ provider, id, image }) => [provider, id, image]), [
    ['Panoramax', 'full', full.assets.hd.href],
  ]);
  assert.ok(candidates[0].distance > 500 && candidates[0].distance < 1000);
  assert.deepEqual(unavailable, []);
  assert.equal(requests.find(({ url }) => url.hostname === panoramaxHost).url.pathname, '/api/search');
  assert.equal(requests.find(({ url }) => url.hostname === kartaHost).url.searchParams.get('radius'), '500');
});
