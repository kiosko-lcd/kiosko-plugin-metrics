/**
 * End to end, against real servers: skipped unless METRICS_E2E=1.
 *
 *   scripts/e2e.sh up && eval "$(scripts/e2e.sh env)" && npm test
 *   scripts/e2e.sh down
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { sourceAlerts } from '@kiosko/sdk/testing';
import { createBaseContext } from '@kiosko/sdk';
import { fetchPanel } from './panel.ts';
import { runQuery } from './query.ts';
import { alertmanagerSource, ALERTMANAGER, GRAFANA, grafanaSource, PROMETHEUS, prometheusSource, readAlertmanager, type ServerData } from './sources.ts';

const on = process.env.METRICS_E2E === '1';
const env = (k: string) => process.env[k] ?? '';
const skip = on ? false : 'METRICS_E2E is not 1 (see scripts/e2e.sh)';

/** A source's `read` as Kiosko calls it. */
async function read<O extends Record<string, unknown>>(src: typeof prometheusSource | typeof grafanaSource, options: O, profile?: string): Promise<ServerData> {
  const ctx = { ...createBaseContext({ now: Date.now(), locale: 'en' }), options, signal: AbortSignal.timeout(20_000), intervalMs: 60_000, timeoutMs: 20_000, ...(profile ? { profile } : {}) };
  return (await src.read!(ctx as never)) as ServerData;
}

const conn = (url: string, o: Record<string, string> = {}) => ({ url, token: '', user: '', password: '', tenant: '', ...o });

test('Prometheus: the source checks it, the widgets ask it', { skip }, async () => {
  const src = await read(prometheusSource, conn(env('E2E_PROMETHEUS')), 'e2e');
  assert.equal(src.error, undefined);
  assert.match(src.version ?? '', /^3\./);
  const sources = { [PROMETHEUS]: src };
  const up = await runQuery({ options: { query: 'up' }, sources, timeoutMs: 20_000 }, { instant: true, windowMs: 0, maxSeries: 60, legend: '{{instance}}' });
  assert.equal(up.state, 'ok');
  assert.ok(up.series.length >= 4);
  assert.equal(up.series.find((s) => s.name === 'metrics-e2e-down-1:8080')?.value, 0);
  const curve = await runQuery({ options: { query: 'sum(scrape_duration_seconds)' }, sources, timeoutMs: 20_000 }, { instant: true, windowMs: 10 * 60_000, maxSeries: 1, legend: '' });
  assert.equal(curve.state, 'ok');
  assert.ok((curve.series[0]?.points?.length ?? 0) > 5);
  const bad = await runQuery({ options: { query: 'sum(rate(up[5m]' }, sources }, { instant: true, windowMs: 0, maxSeries: 1, legend: '' });
  assert.deepEqual([bad.state, bad.error?.problem], ['error', 'query']);
  assert.match(bad.error!.detail, /parse error/);
});

test('VictoriaMetrics answers the same queries', { skip }, async () => {
  const src = await read(prometheusSource, conn(env('E2E_VICTORIAMETRICS')), 'vm');
  assert.equal(src.error, undefined);
  const sources = { [PROMETHEUS]: src };
  const d = await runQuery({ options: { query: 'up' }, sources }, { instant: true, windowMs: 10 * 60_000, maxSeries: 9, legend: '{{job}}' });
  assert.equal(d.state, 'ok');
  assert.ok(d.series.some((s) => s.name === 'prometheus' && s.value === 1));
});

test('A server that is not there, and a wrong address', { skip }, async () => {
  const gone = await read(prometheusSource, conn('http://127.0.0.1:9'), 'nothing');
  assert.equal(gone.error?.problem, 'network');
  const d = await runQuery({ options: { query: 'up' }, sources: { [PROMETHEUS]: gone } }, { instant: true, windowMs: 0, maxSeries: 1, legend: '' });
  assert.deepEqual([d.state, d.error?.problem], ['error', 'network']);
  const grafana = await read(prometheusSource, conn(env('E2E_GRAFANA')), 'grafana-as-prometheus');
  assert.ok(grafana.error, 'Grafana is not a Prometheus');
});

test('Alertmanager behind basic auth: the firing alerts, the silenced one left out, the critical ones full screen', { skip }, async () => {
  const o = { ...conn(env('E2E_ALERTMANAGER'), { user: env('E2E_ALERTMANAGER_USER'), password: env('E2E_ALERTMANAGER_PASSWORD') }), matchers: ['alertname!~"Watchdog|InfoInhibitor"'], includeSilenced: false, fullScreen: 'critical' as const };
  const now = Date.now();
  const d = await readAlertmanager(o, { now, profile: 'e2e' });
  const names = d.alerts.map((a) => a.name).sort();
  assert.deepEqual(names, ['SlowScrapes', 'TargetDown', 'TargetDown']);
  const shown = sourceAlerts(alertmanagerSource, { data: d, options: o, now });
  assert.deepEqual(shown.map((a) => [a.level, a.source]), [['critical', 'Alertmanager'], ['critical', 'Alertmanager']]);
  assert.ok(shown.every((a) => /^[0-9a-f]{16}$/.test(a.id) && a.expiresAt! > now));
  const all = await readAlertmanager({ ...o, matchers: [], includeSilenced: true }, { now, profile: 'e2e-all' });
  assert.equal(all.alerts.find((a) => a.name === 'SilencedNoise')?.muted, 'silenced');
  assert.equal(all.alerts.find((a) => a.name === 'Watchdog')?.level, 'info');
  await assert.rejects(readAlertmanager({ ...o, password: 'wrong' }, { now }), (e: unknown) => (e as { problem?: string }).problem === 'auth');
  await assert.rejects(readAlertmanager({ ...o, matchers: ['foo bar'] }, { now }), /bad matcher format/);
});

test('Grafana: the token opens it, the panel comes back at the size asked', { skip }, async () => {
  const token = readFileSync(env('E2E_GRAFANA_TOKEN_FILE'), 'utf8').trim();
  const src = await read(grafanaSource, conn(env('E2E_GRAFANA'), { token }), 'e2e');
  assert.equal(src.error, undefined);
  assert.match(src.version ?? '', /^\d+\./);
  const wrong = await read(grafanaSource, conn(env('E2E_GRAFANA'), { token: 'glsa_wrong_00000000000000000000000000000000_00000000' }), 'wrong');
  assert.equal(wrong.error?.problem, 'auth');
  const options = { link: 'http://anywhere.example/d/kiosko-e2e/kiosko-e2e?orgId=1&var-job=prometheus&viewPanel=panel-2', width: 400, height: 240, historyMs: 30 * 60_000, theme: 'dark' as const };
  const canvas = { createCanvas, loadImage } as never;
  const d = await fetchPanel({ options, sources: { [GRAFANA]: src }, canvas, signal: AbortSignal.timeout(60_000) });
  assert.equal(d.state, 'ok', JSON.stringify(d.error));
  assert.deepEqual([d.width, d.height], [400, 240]);
  const denied = await fetchPanel({ options, sources: { [GRAFANA]: wrong }, canvas });
  assert.deepEqual([d.state, denied.error?.problem], ['ok', 'auth']);
});

test('the alerts source as Kiosko asks it (no live server needed for the shape)', () => {
  assert.ok(alertmanagerSource.background);
  assert.equal(ALERTMANAGER, 'metrics/alertmanager');
});
