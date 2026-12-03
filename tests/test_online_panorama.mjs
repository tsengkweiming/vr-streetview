import assert from 'node:assert/strict';
import test from 'node:test';

import { findPanoramas } from '../web/panorama-sources.js';

const center = { lat: 25, lon: 121 };
const kartaHost = 'api.kartaview.org';
const commonsHost = 'commons.wikimedia.org';
const mapillaryHost = 'graph.mapillary.com';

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

function mockProviders({ karta = [], failedHost } = {}) {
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
      case mapillaryHost:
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

test('only sends the optional Mapillary token to Mapillary', async () => {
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
