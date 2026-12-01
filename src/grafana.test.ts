import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { parsePanelLink, relative, renderPanel, renderPath, type RenderOptions } from './grafana.ts';
import { ApiError, keep, type Conn } from './http.ts';
import { askedSize, FALLBACK, FLOOR_TTL_MS, fetchPanel, grafanaTheme } from './panel.ts';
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
  const tile = { width: 470, height: 220, zoom: 1.5, dark: true };
  assert.deepEqual(askedSize({ width: 0, height: 0 }, tile), { width: 470, height: 220, scale: 1.5, tile: true });
  assert.deepEqual(askedSize({ width: 800, height: 0 }, tile), { width: 800, height: 220, scale: 1.5, tile: true });
  assert.deepEqual(askedSize({ width: 800, height: 400 }, tile), { width: 800, height: 400, scale: 1, tile: false });
  assert.deepEqual(askedSize({ width: 0, height: 0 }, undefined), { ...FALLBACK, scale: 1, tile: false });
  assert.equal(askedSize({ width: 0, height: 0 }, { ...tile, zoom: 9, dark: true }).scale, 4, "the renderer's largest scale");
  // Under the renderer's minimum: the least that covers it, in the tile's shape.
  assert.deepEqual(askedSize({ width: 0, height: 0 }, { width: 470, height: 220, zoom: 1, dark: true }, { width: 1000, height: 500 }), { width: 1069, height: 500, scale: 1, tile: true, shrunk: true });
  assert.deepEqual(askedSize({ width: 0, height: 0 }, { width: 172, height: 320, zoom: 1, dark: true }, { width: 1000, height: 500 }), { width: 1000, height: 1861, scale: 1, tile: true, shrunk: true });
});

test("the widget's fetch at the tile's size: asked at it, and a picture bigger than asked is the renderer's minimum", async () => {
  const handle = keep('grafana', undefined, conn);
  const sources = { [GRAFANA]: { conn: handle, configured: true } };
  const canvas = { createCanvas, loadImage } as never;
  const options = { link: 'abc/2', width: 0, height: 0, historyMs: 0, theme: 'dark' as const };
  // The fixture is 320 × 200: what a tile of 160 × 100 at zoom 2 asks for.
  const { fetch, asked } = fakeFetch(() => answer(fixtureBytes('grafana-render-320x200.png'), 200, 'image/png'));
  const fits = await fetchPanel({ options, sources, canvas, size: { width: 160, height: 100, zoom: 2, dark: true } }, 1, fetch);
  const q = asked[0]!.url.searchParams;
  assert.deepEqual([q.get('width'), q.get('height'), q.get('scale'), q.get('hideLogo')], ['160', '100', '2', 'true']);
  assert.deepEqual(fits.asked, { width: 160, height: 100, scale: 2, tile: true });
  assert.equal(fits.floor, undefined);
  // A tile of 120 × 80 gets 320 × 200 back: the renderer's minimum, said in CSS pixels (and asked again in the tile's shape).
  const small = await fetchPanel({ options, sources, canvas, size: { width: 120, height: 80, zoom: 1, dark: true } }, 1, fetch);
  assert.deepEqual(small.floor, { width: 320, height: 200 });
  // Kiosko before 0.2.21 says no size: the fallback.
  await fetchPanel({ options, sources, canvas }, 1, fetch);
  const last = asked.at(-1)!.url.searchParams;
  assert.deepEqual([last.get('width'), last.get('height'), last.get('scale')], [String(FALLBACK.width), String(FALLBACK.height), null]);
});

/** A renderer as the real one: nothing under 160 × 100 CSS pixels, then `scale`. */
function renderer(min = { width: 160, height: 100 }) {
  return fakeFetch((a) => {
    const q = a.url.searchParams;
    const scale = Number(q.get('scale') ?? 1);
    const w = Math.round(Math.max(Number(q.get('width')), min.width) * scale);
    const h = Math.round(Math.max(Number(q.get('height')), min.height) * scale);
    return answer(createCanvas(w, h).toBuffer('image/png'), 200, 'image/png');
  });
}

test("a tile smaller than the renderer's minimum: drawn at the minimum in the tile's shape, shrunk here; learnt once, tried again later", async () => {
  const at = { base: 'https://small-renderer.example.com', headers: {} };
  const sources = { [GRAFANA]: { conn: keep('grafana', 'shrink', at), configured: true } };
  const canvas = { createCanvas, loadImage } as never;
  const options = { link: 'abc/2', width: 0, height: 0, historyMs: 0, theme: 'dark' as const };
  const tile = { width: 120, height: 80, zoom: 1, dark: true };
  const r = renderer();
  // First the tile's own size; the answer is the minimum, so asked again at once: 160 × 107, the tile's shape.
  const d = await fetchPanel({ options, sources, canvas, size: tile }, 1_000, r.fetch);
  const sizes = () => r.asked.map((a) => `${a.url.searchParams.get('width')}x${a.url.searchParams.get('height')}`);
  assert.deepEqual(sizes(), ['120x80', '160x107']);
  assert.deepEqual([d.width, d.height, d.asked?.shrunk, d.floor], [160, 107, true, { width: 160, height: 100 }]);
  // Next time it knows: one request, straight at the minimum.
  await fetchPanel({ options, sources, canvas, size: tile }, 2_000, r.fetch);
  assert.deepEqual(sizes().slice(2), ['160x107']);
  // A tile the renderer can draw is asked as it is, zoom and all.
  await fetchPanel({ options, sources, canvas, size: { width: 300, height: 200, zoom: 1.5, dark: true } }, 3_000, r.fetch);
  assert.deepEqual([sizes().at(-1), r.asked.at(-1)!.url.searchParams.get('scale')], ['300x200', '1.5']);
  // An hour on, the tile's own size is tried again: the renderer's minimum may have been lowered.
  const lowered = renderer({ width: 100, height: 60 });
  const later = await fetchPanel({ options, sources, canvas, size: tile }, 1_000 + FLOOR_TTL_MS + 1, lowered.fetch);
  assert.deepEqual([lowered.asked.length, later.width, later.height, later.asked?.shrunk, later.floor], [1, 120, 80, undefined, undefined]);
  // Width and height given in the options are not changed: fitted, and the preview says the minimum.
  const fixed = await fetchPanel({ options: { ...options, width: 120, height: 80 }, sources, canvas, size: tile }, 4_000, r.fetch);
  assert.deepEqual([fixed.width, fixed.height, fixed.asked?.shrunk, fixed.floor], [160, 100, undefined, { width: 160, height: 100 }]);
});

test("Grafana's theme: as Kiosko's follows the screen's, light or dark; one chosen is kept", async () => {
  assert.equal(grafanaTheme('kiosko', { dark: false }), 'light');
  assert.equal(grafanaTheme('kiosko', { dark: true }), 'dark');
  assert.equal(grafanaTheme('kiosko', undefined), 'dark', 'Kiosko before 0.2.21 says nothing: dark');
  assert.equal(grafanaTheme('dark', { dark: false }), 'dark');
  assert.equal(grafanaTheme('light', { dark: true }), 'light');
  const at = { base: 'https://themed.example.com', headers: {} };
  const sources = { [GRAFANA]: { conn: keep('grafana', 'themed', at), configured: true } };
  const canvas = { createCanvas, loadImage } as never;
  const options = { link: 'abc/2', width: 0, height: 0, historyMs: 0, theme: 'kiosko' as const };
  const r = renderer();
  // The screen turns light (paper, or by the time of day): Kiosko fetches again, and Grafana is asked for its light theme.
  await fetchPanel({ options, sources, canvas, size: { width: 300, height: 200, zoom: 1, dark: true } }, 1, r.fetch);
  await fetchPanel({ options, sources, canvas, size: { width: 300, height: 200, zoom: 1, dark: false } }, 2, r.fetch);
  assert.deepEqual(r.asked.map((a) => a.url.searchParams.get('theme')), ['dark', 'light']);
});
