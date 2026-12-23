import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadImage } from '@napi-rs/canvas';
import { themeById } from '@kiosko/sdk';
import { renderWidget, widgetState } from '@kiosko/sdk/testing';
import type { AlertsData } from './alertmanager.ts';
import { alertsList } from './alerts-list.ts';
import { chart } from './chart.ts';
import { SERIES_COLORS, SERIES_ON_LIGHT, seriesColor } from './draw.ts';
import { demoAlerts } from './demo.ts';
import { lights } from './lights.ts';
import { panel, type PanelData } from './panel.ts';
import type { QueryData } from './query.ts';
import { ALERTMANAGER } from './sources.ts';
import { stat } from './stat.ts';
import { fixtureBytes } from './test-helpers.ts';

const NOW = Date.UTC(2026, 11, 1, 11, 0);
const q = (o: Partial<QueryData>): QueryData => ({ state: 'ok', at: NOW, kind: 'vector', series: [], total: 0, ...o });
const has = (texts: string[], re: RegExp) => texts.some((t) => re.test(t));
/**
 * `full` is drawn whole, or cut with "…" where the tile ends keeping at least
 * half of it: where exactly it is cut depends on the panel's font.
 */
const shows = (texts: string[], full: string) =>
  texts.some((t) => t === full || (t.endsWith('…') && t.length > full.length / 2 && full.startsWith(t.slice(0, -1).trimEnd())));

test('every widget paints its demo inside its box, at its smallest and its preferred size', () => {
  for (const w of [stat, chart, lights, alertsList, panel]) {
    for (const size of [w.size!.min!, w.size!.preferred!]) {
      for (const theme of ['midnight', 'paper', 'ink']) {
        const r = renderWidget(w, { size, theme, now: NOW });
        assert.equal(r.error, undefined, `${w.id} ${size.w}x${size.h} ${theme}`);
        assert.equal(r.outside, 0, `${w.id} ${size.w}x${size.h} ${theme}`);
      }
    }
  }
});

test('Metric: the value scaled, its unit and label; red takes the tile', () => {
  const r = renderWidget(stat, { now: NOW });
  assert.ok(r.texts.includes('312'));
  assert.ok(r.texts.includes('ms'));
  assert.ok(r.texts.includes('Checkout p99'));
  const hot = q({ series: [{ name: '', value: 0.61 }], total: 1 });
  assert.equal(widgetState(stat, 'urgent', { now: NOW, data: hot }), true);
  assert.equal(widgetState(stat, 'urgent', { now: NOW }), false);
  const many = renderWidget(stat, { now: NOW, options: { query: 'up', label: '' }, data: q({ series: [{ name: 'web-1', value: 1 }], total: 4 }) });
  assert.ok(many.texts.includes('web-1 · 1/4'));
  assert.ok(renderWidget(stat, { now: NOW, data: q({ series: [{ name: '', value: Number.NaN }], total: 1 }) }).texts.includes('–'));
});

test('what a query tile says while it has nothing to draw', () => {
  const said = (d: QueryData | undefined, locale = 'en') => renderWidget(stat, { now: NOW, locale, data: d }).texts.join(' ');
  assert.match(said(q({ state: 'setup' })), /Settings → Data sources/);
  assert.match(said(q({ state: 'setup' }), 'es'), /Ajustes → Fuentes de datos/);
  assert.match(said(q({ state: 'noquery' })), /PromQL query/);
  assert.match(said(q({ state: 'waiting' })), /Waiting for Prometheus/);
  assert.match(said(q({ series: [] })), /No data/);
  assert.match(said(q({ kind: 'string', text: 'kiosko' })), /kiosko/);
  const err = said(q({ state: 'error', error: { problem: 'query', detail: '1:16: parse error: unclosed left parenthesis' } }));
  assert.match(err, /Error in the query/);
  assert.match(err, /unclosed left parenthesis/);
  for (const s of ['setup', 'noquery'] as const) assert.equal(widgetState(stat, 'empty', { data: q({ state: s }) }), true);
  assert.equal(widgetState(stat, 'empty', { data: q({ state: 'error', error: { problem: 'network', detail: '' } }) }), false);
});

test('a stale answer is painted with a line saying why and how old', () => {
  const r = renderWidget(stat, { now: NOW + 5 * 60_000, data: q({ state: 'error', stale: true, error: { problem: 'network', detail: 'connection refused' }, series: [{ name: '', value: 0.2 }], total: 1 }) });
  assert.ok(has(r.texts, /^Can't reach the server · 5 min ago$/), r.texts.join('|'));
});

test('Metric chart: a line per series with its latest value, the span, "+N more"', () => {
  const r = renderWidget(chart, { now: NOW });
  assert.ok(['db-1', 'web-1', 'web-2', '78%', '41%', '1 h'].every((t) => r.texts.includes(t)), r.texts.join('|'));
  assert.equal(widgetState(chart, 'urgent', { now: NOW }), false);
  const pts = (v: number): [number, number][] => Array.from({ length: 30 }, (_, i) => [NOW - (29 - i) * 60_000, v + (i % 5) * 0.01]);
  const nine = q({ kind: 'matrix', windowMs: 30 * 60_000, end: NOW, total: 9, series: Array.from({ length: 6 }, (_, i) => ({ name: `node-${i + 1}`, value: 0.95, points: pts(0.9) })) });
  // Names on the right of a wide tile, under the chart of a square one: as many as fit.
  const wide = renderWidget(chart, { now: NOW, data: nine, size: { w: 600, h: 260 } });
  assert.ok(wide.texts.includes('node-6') && wide.texts.includes('+3 more'), wide.texts.join('|'));
  const square = renderWidget(chart, { now: NOW, data: nine, size: { w: 480, h: 320 } });
  assert.ok(square.texts.includes('node-3') && square.texts.includes('+6 more'), square.texts.join('|'));
  assert.equal(widgetState(chart, 'urgent', { now: NOW, data: nine }), true);
});

test('Traffic lights: a light per series, the ones that need a look first when not all fit', () => {
  const r = renderWidget(lights, { now: NOW });
  assert.deepEqual(r.texts.filter((t) => /%$/.test(t)), ['0.0%', '0.4%', '1.7%', '0.0%', '0.1%']);
  const tiny = renderWidget(lights, { now: NOW, size: { w: 200, h: 70 } });
  assert.equal(tiny.texts[0], '1.7%');
  assert.ok(tiny.texts.includes('checkout'));
  assert.ok(has(tiny.texts, /^\+\d more$/));
  const up = { query: 'up', legend: '', scale: 'none', thresholds: [{ when: '= 0', tone: 'alert' }], decimals: 0, label: 'Checkout' };
  const one = renderWidget(lights, { now: NOW, options: up, data: q({ series: [{ name: 'up', value: 0 }], total: 1 }) });
  assert.deepEqual(one.texts, ['Checkout', '0']);
  assert.equal(widgetState(lights, 'urgent', { options: up, data: q({ series: [{ name: 'up', value: 0 }], total: 1 }) }), true);
  const green = renderWidget(lights, { now: NOW, locale: 'zh-Hans', options: { ...up, hideOk: true }, data: q({ series: [{ name: 'a', value: 1 }], total: 1 }) });
  assert.deepEqual(green.texts, ['全部正常']);
  assert.equal(widgetState(lights, 'empty', { options: { ...up, hideOk: true }, data: q({ series: [{ name: 'a', value: 1 }], total: 1 }) }), true);
});

test('Alerts: the firing ones, critical first, with what, where and for how long', () => {
  const r = renderWidget(alertsList, { now: NOW, size: { w: 480, h: 240 } });
  assert.deepEqual(r.texts.filter((t) => /^\d+ (min|h)$/.test(t)), ['18 min', '42 min', '3 h']);
  assert.ok(shows(r.texts, 'Disk of db-2 will fill in 4 hours'), r.texts.join('|'));
  assert.ok(r.texts.includes('db-2:9100 · DiskWillFillIn4Hours'), r.texts.join('|'));
  assert.equal(widgetState(alertsList, 'urgent', { now: NOW }), true);
  const filtered = { alerts: ['!DiskWill*'], rows: 0, layout: 'auto' };
  assert.equal(widgetState(alertsList, 'urgent', { now: NOW, options: filtered }), false);
  const quiet: AlertsData = { ...demoAlerts(NOW), alerts: [], total: 0 };
  const none = renderWidget(alertsList, { now: NOW, sources: { [ALERTMANAGER]: quiet } });
  assert.deepEqual(none.texts, ['No alerts firing']);
  assert.equal(widgetState(alertsList, 'empty', { sources: { [ALERTMANAGER]: quiet } }), true);
  const old = renderWidget(alertsList, { now: NOW + 12 * 60_000, sources: { [ALERTMANAGER]: demoAlerts(NOW) } });
  assert.ok(old.texts.includes('Read 12 min ago'), old.texts.join('|'));
  const unset = renderWidget(alertsList, { now: NOW, sources: { [ALERTMANAGER]: { ...quiet, configured: false } } });
  assert.match(unset.texts.join(' '), /Alertmanager address/);
});

test('Grafana panel: the picture fitted whole; the preview says when the tile has another shape', async () => {
  const img = await loadImage(fixtureBytes('grafana-render-320x200.png'));
  const d: PanelData = { state: 'ok', at: NOW, img: img as never, width: 320, height: 200 };
  const fit = renderWidget(panel, { now: NOW, data: d, size: { w: 320, h: 200 }, preview: true });
  assert.deepEqual(fit.texts, []);
  const wide = renderWidget(panel, { now: NOW, data: d, size: { w: 600, h: 200 }, preview: true });
  assert.deepEqual(wide.texts, ['Grafana draws 320 × 200; this tile is 600 × 200']);
  assert.deepEqual(renderWidget(panel, { now: NOW, data: d, size: { w: 600, h: 200 } }).texts, []);
  const stale = renderWidget(panel, { now: NOW + 3 * 60_000, data: { ...d, state: 'error', stale: true, error: { problem: 'timeout', detail: '' } } });
  assert.deepEqual(stale.texts, ['The query took too long · 3 min ago']);
  assert.match(renderWidget(panel, { now: NOW, data: { state: 'badlink', at: NOW } }).texts.join(' '), /names no panel/);
  assert.match(renderWidget(panel, { now: NOW, data: { state: 'error', at: NOW, error: { problem: 'auth', detail: 'g asked to log in' } } }).texts.join(' '), /refused the credentials/);
});

test('Alerts: two that differ only at the end of their names are cut in the middle, so they read apart', () => {
  const down = (n: number) => ({
    id: `fp${n}`,
    name: 'TargetDown',
    level: 'critical' as const,
    severity: 'critical',
    summary: `checkout-api is down on metrics-e2e-down-${n}:8080`,
    target: `metrics-e2e-down-${n}:8080`,
    startsAt: NOW - 36 * 60_000,
    labels: { alertname: 'TargetDown', instance: `metrics-e2e-down-${n}:8080` },
  });
  const data: AlertsData = { ...demoAlerts(NOW), alerts: [down(1), down(2)], total: 2 };
  for (const layout of ['detailed', 'one-line']) {
    for (const w of [300, 200]) {
      const r = renderWidget(alertsList, { now: NOW, size: { w, h: 160 }, options: { alerts: [], rows: 0, layout }, sources: { [ALERTMANAGER]: data } });
      // Each row's words, without its age: the two rows must not read the same.
      const words = r.texts.filter((t) => !/^\d+ (min|h)$/.test(t));
      const half = words.length / 2;
      assert.notEqual(words.slice(0, half).join(' · '), words.slice(half).join(' · '), `${layout} ${w}: ${r.texts.join(' | ')}`);
    }
  }
});

test('series colours: darker ones on a light theme, each readable on its card; the ink alone on e-ink', () => {
  const lum = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i]!, 0);
  const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
  for (const [id, set] of [['midnight', SERIES_COLORS], ['phosphor', SERIES_COLORS], ['paper', SERIES_ON_LIGHT]] as const) {
    const theme = themeById(id);
    set.forEach((c, i) => {
      assert.equal(seriesColor({ theme }, i + 1), c);
      assert.ok(contrast(c, theme.colors.surface) >= 4.5, `${c} on ${id}: ${contrast(c, theme.colors.surface).toFixed(1)}`);
    });
  }
  const ink = themeById('ink');
  assert.equal(seriesColor({ theme: ink }, 3), ink.colors.ink);
});
