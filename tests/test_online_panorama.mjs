import assert from 'node:assert/strict';
import test from 'node:test';

import { findPanoramas } from '../web/panorama-sources.js';
import mapillaryProxy from '../workers/mapillary-proxy.mjs';

const center = { lat: 25, lon: 121 };
const kartaHost = 'api.kartaview.org';
const commonsHost = 'commons.wikimedia.org';
const mapillaryHost = 'graph.mapillary.com';
const panoramaxHost = 'api.panoramax.xyz';
const localMapillaryEndpoint = 'https://demo.example/nearby';
const pagesOrigin = 'https://tsengkweiming.github.io';
const proxyRoot = 'https://proxy.example/api/mapillary/panoramas';
const validBbox = '120.999,24.999,121.001,25.001';
const workerToken = 'fixture-worker-token';
const workerEnv = { MAPILLARY_ACCESS_TOKEN: workerToken };

function proxyRequest(bbox = validBbox, { origin = pagesOrigin, method = 'GET', url = proxyRoot } = {}) {
  const address = new URL(url);
  address.searchParams.set('bbox', bbox);
  return new Request(address, { method, headers: { Origin: origin } });
}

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

test('includes spherical panoramas just inside 150 metres and sorts across providers', async () => {
  const justInside = kartaPhoto('inside', { lat: center.lat + 0.00134 });
  const justOutside = kartaPhoto('outside', { lat: center.lat + 0.00136 });
  const near = panoramaxPhoto('near', center.lon + 0.0003);
  const { fetcher, requests } = mockProviders({ karta: [justOutside, justInside], panoramax: [near] });

  const { candidates, unavailable } = await findPanoramas(center, { radius: 150, fetcher });

  assert.deepEqual(candidates.map(({ id, provider }) => [id, provider]), [
    ['near', 'Panoramax'],
    ['inside', 'KartaView'],
  ]);
  assert.ok(candidates[0].distance < candidates[1].distance);
  assert.ok(candidates[1].distance >= 149 && candidates[1].distance < 150);
  assert.equal(requests.find(({ url }) => url.hostname === kartaHost).url.searchParams.get('radius'), '150');
  assert.deepEqual(unavailable, []);
});

test('Mapillary proxy keeps the server token in the upstream Authorization header', async (t) => {
  const geometry = { type: 'Point', coordinates: [121, 25] };
  const photo = {
    id: '123',
    camera_type: 'spherical',
    geometry,
    computed_geometry: geometry,
    thumb_2048_url: 'https://scontent-nrt1-2.xx.fbcdn.net/mapillary/123.jpg',
    creator: { username: 'fixture-contributor' },
  };
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [{ ...photo, debug: workerToken }],
    paging: { next: `https://${mapillaryHost}/images?access_token=${workerToken}` },
  }));

  const response = await mapillaryProxy.fetch(proxyRequest(), workerEnv);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), pagesOrigin);
  assert.equal(upstream.mock.callCount(), 1);
  const [input, init] = upstream.mock.calls[0].arguments;
  const url = new URL(input instanceof Request ? input.url : input);
  assert.equal(url.origin + url.pathname, `https://${mapillaryHost}/images`);
  assert.equal(url.searchParams.get('bbox'), validBbox);
  assert.equal(url.searchParams.get('is_pano'), 'true');
  assert.ok(!url.href.includes(workerToken));
  assert.equal(new Headers(init?.headers ?? input?.headers).get('Authorization'), `OAuth ${workerToken}`);
  assert.deepEqual(await response.json(), { data: [photo] });
});

test('Mapillary proxy rejects invalid boxes, foreign origins, and other routes or methods', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [] }));

  for (const bbox of ['120.999,,121.001,25.001', '121.001,24.999,120.999,25.001',
    '120.999,24.98,121.001,25.001', '120.75,24.999,121.01,25.001', '120.999,-91,121.001,-90.999']) {
    assert.equal((await mapillaryProxy.fetch(proxyRequest(bbox), workerEnv)).status, 400, bbox);
  }
  const foreign = await mapillaryProxy.fetch(proxyRequest(validBbox, { origin: 'https://other.example' }), workerEnv);
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal((await mapillaryProxy.fetch(proxyRequest(validBbox, { url: 'https://proxy.example/other' }), workerEnv)).status, 404);
  assert.equal((await mapillaryProxy.fetch(proxyRequest(validBbox, { method: 'POST' }), workerEnv)).status, 405);
  assert.equal(upstream.mock.callCount(), 0);
});

test('Mapillary proxy hides upstream errors and malformed responses', async (t) => {
  const responses = [
    () => Response.json({ error: workerToken }, { status: 401 }),
    () => Response.json({ data: workerToken }),
    () => { throw new Error(workerToken); },
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift()());

  for (let index = 0; index < 3; index += 1) {
    const response = await mapillaryProxy.fetch(proxyRequest(), workerEnv);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), pagesOrigin);
    const result = await response.json();
    assert.equal(typeof result.error, 'string');
    assert.ok(!JSON.stringify(result).includes(workerToken));
  }
});
