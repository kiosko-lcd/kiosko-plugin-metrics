import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { parsePanelLink, relative, renderPanel, renderPath, type RenderOptions } from './grafana.ts';
import { ApiError, keep, type Conn } from './http.ts';
import { askedSize, FALLBACK, fetchPanel } from './panel.ts';
import { GRAFANA } from './sources.ts';
import { answer, failed, fakeFetch, fixtureBytes } from './test-helpers.ts';

const conn: Conn = { base: 'https://grafana.example.com', headers: { Authorization: 'Bearer glsa_x' } };

test("a panel's link as Grafana gives it, in its many forms", () => {
  assert.deepEqual(parsePanelLink('https://grafana.example.com/d/kiosko-e2e/kiosko-e2e?orgId=1&from=now-6h&to=now&timezone=browser&var-job=prometheus&viewPanel=panel-2'), {
    uid: 'kiosko-e2e',
    slug: 'kiosko-e2e',
    panelId: 'panel-2',
    orgId: '1',
    from: 'now-6h',
    to: 'now',
    vars: [['var-job', 'prometheus']],
  });
  assert.equal(parsePanelLink('http://g:3000/d/abc/api?viewPanel=2')?.panelId, '2');
  assert.equal(parsePanelLink('http://g:3000/d-solo/abc/api?orgId=2&panelId=7')?.orgId, '2');
  assert.equal(parsePanelLink('<iframe src="http://g:3000/d-solo/abc/api?orgId=1&amp;panelId=4" width="450" height="200"></iframe>')?.panelId, '4');
  assert.deepEqual(parsePanelLink('abc/3'), { uid: 'abc', slug: '_', panelId: '3', vars: [] });
  assert.equal(parsePanelLink('/d/abc?editPanel=5')?.slug, '_');
  for (const bad of ['', 'https://grafana.example.com/d/abc/api', 'https://example.com/x?viewPanel=2', 'abc', 'http://g/d/abc/x?viewPanel=two']) assert.equal(parsePanelLink(bad), undefined, bad);
});

const ro: RenderOptions = { width: 320, height: 200, theme: 'dark', historyMs: 0, tz: 'Europe/Madrid' };

test('the render API: the panel at the size given, its variables, the time range of the link or the last N', () => {
  const ref = parsePanelLink('https://other.example.com/d/abc/api?orgId=1&from=now-6h&to=now&var-env=prod&var-env=stage&viewPanel=2')!;
  const p = new URL(renderPath(ref, ro), 'http://x');
  assert.equal(p.pathname, '/render/d-solo/abc/api');
  assert.deepEqual(Object.fromEntries([...p.searchParams].filter(([k]) => !k.startsWith('var-'))), { orgId: '1', panelId: '2', width: '320', height: '200', theme: 'dark', hideLogo: 'true', from: 'now-6h', to: 'now', tz: 'Europe/Madrid' });
  assert.deepEqual(p.searchParams.getAll('var-env'), ['prod', 'stage']);
  // A zoomed tile: the same layout, its picture that many times bigger.
  assert.equal(new URL(renderPath(ref, { ...ro, scale: 1.5 }), 'http://x').searchParams.get('scale'), '1.5');
  const last = new URL(renderPath(ref, { ...ro, historyMs: 3 * 3_600_000 }), 'http://x').searchParams;
  assert.deepEqual([last.get('from'), last.get('to')], ['now-3h', 'now']);
  assert.equal(relative(90 * 60_000), 'now-90m');
  assert.equal(relative(2 * 86_400_000), 'now-2d');
});

test('a picture comes back as it is; a login page or a missing renderer says so', async () => {
  const ref = parsePanelLink('abc/2')!;
  const png = fixtureBytes('grafana-render-320x200.png');
  const ok = fakeFetch(() => answer(png, 200, 'image/png'));
  const bytes = await renderPanel(conn, ref, { ...ro, fetch: ok.fetch });
  assert.equal(bytes.length, png.length);
  assert.equal(ok.asked[0]!.url.host, 'grafana.example.com');
  assert.equal(ok.asked[0]!.headers.authorization, 'Bearer glsa_x');
  assert.equal(ok.asked[0]!.headers.accept, 'image/png');
  const login = fakeFetch(() => failed('grafana-render-no-token', { location: '/login?redirectTo=%2Frender' }));
  await assert.rejects(renderPanel(conn, ref, { ...ro, fetch: login.fetch }), (e: unknown) => e instanceof ApiError && e.problem === 'auth');
  const page = fakeFetch(() => answer('<!doctype html><title>Grafana</title><a href="/login">Sign in</a>', 200, 'text/html'));
  await assert.rejects(renderPanel(conn, ref, { ...ro, fetch: page.fetch }), (e: unknown) => e instanceof ApiError && e.problem === 'auth');
  const json = fakeFetch(() => answer('{"message":"Rendering failed"}', 200));
  await assert.rejects(renderPanel(conn, ref, { ...ro, fetch: json.fetch }), /image renderer/);
});

test("the widget's fetch: the picture decoded at the size Grafana drew it; the link's host is never asked", async () => {
  const handle = keep('grafana', undefined, conn);
  const sources = { [GRAFANA]: { conn: handle, configured: true } };
  const canvas = { createCanvas, loadImage } as never;
  const options = { link: 'https://evil.example.net/d/kiosko-e2e/kiosko-e2e?viewPanel=2', width: 320, height: 200, historyMs: 0, theme: 'dark' as const };
  const { fetch, asked } = fakeFetch(() => answer(fixtureBytes('grafana-render-320x200.png'), 200, 'image/png'));
  const d = await fetchPanel({ options, sources, canvas }, 1, fetch);
  assert.equal(d.state, 'ok');
  assert.deepEqual([d.width, d.height], [320, 200]);
  assert.equal(asked[0]!.url.host, 'grafana.example.com');
  // States before there is anything to draw.
  assert.equal((await fetchPanel({ options, sources: {}, canvas }, 1, fetch)).state, 'waiting');
  assert.equal((await fetchPanel({ options, sources: { [GRAFANA]: { conn: 'grafana:', configured: false } }, canvas }, 1, fetch)).state, 'setup');
  assert.equal((await fetchPanel({ options: { ...options, link: '' }, sources, canvas }, 1, fetch)).state, 'nolink');
  assert.equal((await fetchPanel({ options: { ...options, link: 'https://g/d/x/y' }, sources, canvas }, 1, fetch)).state, 'badlink');
  // Out of reach: the last picture, marked stale; a wrong token: no picture.
  const down = fakeFetch(() => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  });
  const stale = await fetchPanel({ options, sources, canvas }, 2, down.fetch);
  assert.deepEqual([stale.state, stale.stale, stale.error?.problem, stale.at], ['error', true, 'network', 1]);
  const denied = fakeFetch(() => failed('grafana-render-no-token', { location: '/login' }));
  const no = await fetchPanel({ options, sources, canvas }, 3, denied.fetch);
  assert.deepEqual([no.state, no.stale, no.img, no.error?.problem], ['error', undefined, undefined, 'auth']);
});

test("the size asked of Grafana: a size given wins, else the tile's at its zoom, else the fallback", () => {
  const tile = { width: 470, height: 220, zoom: 1.5 };
  assert.deepEqual(askedSize({ width: 0, height: 0 }, tile), { width: 470, height: 220, scale: 1.5, tile: true });
  assert.deepEqual(askedSize({ width: 800, height: 0 }, tile), { width: 800, height: 220, scale: 1.5, tile: true });
  assert.deepEqual(askedSize({ width: 800, height: 400 }, tile), { width: 800, height: 400, scale: 1, tile: false });
  assert.deepEqual(askedSize({ width: 0, height: 0 }, undefined), { ...FALLBACK, scale: 1, tile: false });
  assert.equal(askedSize({ width: 0, height: 0 }, { ...tile, zoom: 9 }).scale, 4, "the renderer's largest scale");
});

test("the widget's fetch at the tile's size: asked at it, and a picture bigger than asked is the renderer's minimum", async () => {
  const handle = keep('grafana', undefined, conn);
  const sources = { [GRAFANA]: { conn: handle, configured: true } };
  const canvas = { createCanvas, loadImage } as never;
  const options = { link: 'abc/2', width: 0, height: 0, historyMs: 0, theme: 'dark' as const };
  // The fixture is 320 × 200: what a tile of 160 × 100 at zoom 2 asks for.
  const { fetch, asked } = fakeFetch(() => answer(fixtureBytes('grafana-render-320x200.png'), 200, 'image/png'));
  const fits = await fetchPanel({ options, sources, canvas, size: { width: 160, height: 100, zoom: 2 } }, 1, fetch);
  const q = asked[0]!.url.searchParams;
  assert.deepEqual([q.get('width'), q.get('height'), q.get('scale'), q.get('hideLogo')], ['160', '100', '2', 'true']);
  assert.deepEqual(fits.asked, { width: 160, height: 100, scale: 2, tile: true });
  assert.equal(fits.floor, undefined);
  // A tile of 120 × 80 gets 320 × 200 back: the renderer's minimum, said in CSS pixels.
  const small = await fetchPanel({ options, sources, canvas, size: { width: 120, height: 80, zoom: 1 } }, 1, fetch);
  assert.deepEqual(small.floor, { width: 320, height: 200 });
  // Kiosko before 0.2.21 says no size: the fallback.
  await fetchPanel({ options, sources, canvas }, 1, fetch);
  assert.deepEqual([asked[2]!.url.searchParams.get('width'), asked[2]!.url.searchParams.get('height'), asked[2]!.url.searchParams.get('scale')], [String(FALLBACK.width), String(FALLBACK.height), null]);
});
