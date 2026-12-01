import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceAlerts } from '@kiosko/sdk/testing';
import { fullScreenAlerts, GONE_KEEP_MS, levelOf, parseAlerts, readAlerts, remember, type AlertsData, type GoneAlert } from './alertmanager.ts';
import type { Conn } from './http.ts';
import { alertmanagerSource, readAlertmanager } from './sources.ts';
import { answer, fakeFetch, fixture, fixtureJson } from './test-helpers.ts';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const conn: Conn = { base: 'http://am:9093', headers: {} };

test("severity: critical is critical, warning is warn, anything else is info", () => {
  assert.equal(levelOf('critical'), 'critical');
  assert.equal(levelOf('CRITICAL'), 'critical');
  assert.equal(levelOf('warning'), 'warn');
  assert.equal(levelOf('warn'), 'warn');
  for (const s of ['info', 'none', '', undefined, 'page', 'high']) assert.equal(levelOf(s), 'info');
});

test("Alertmanager 0.35's alerts: critical first, their summary, description and what they are about", () => {
  const alerts = parseAlerts(fixtureJson('alertmanager-alerts.json'), NOW);
  assert.deepEqual(alerts.map((a) => [a.name, a.level]), [['TargetDown', 'critical'], ['TargetDown', 'critical'], ['SlowScrapes', 'warn']]);
  const down = alerts.find((a) => a.target === 'metrics-e2e-down-1:8080')!;
  assert.match(down.id, /^[0-9a-f]{16}$/);
  assert.equal(down.summary, 'checkout-api is down on metrics-e2e-down-1:8080');
  assert.equal(down.description, 'Prometheus cannot scrape metrics-e2e-down-1:8080.');
  assert.equal(down.severity, 'critical');
  assert.ok(down.startsAt > 1.7e12 && down.startsAt <= Date.now());
  assert.equal(down.muted, undefined);
  assert.match(alerts.find((a) => a.name === 'SlowScrapes')!.summary!, /^Scrapes of prometheus take/);
});

test('silenced alerts come marked, and Watchdog (severity none) is info', () => {
  const all = parseAlerts(fixtureJson('alertmanager-alerts-all.json'), NOW);
  const silenced = all.find((a) => a.name === 'SilencedNoise')!;
  assert.equal(silenced.muted, 'silenced');
  assert.equal(silenced.level, 'warn');
  assert.equal(all.find((a) => a.name === 'Watchdog')!.level, 'info');
  assert.equal(all.length, 5);
});

test('the read asks for the firing alerts, matchers as filters; silenced ones only when asked', async () => {
  const { fetch, asked } = fakeFetch(() => answer(fixture('alertmanager-alerts-all.json')));
  const quiet = await readAlerts(conn, { matchers: ['team="shop"', ' ', 'severity=~"critical|warning"'], includeSilenced: false, fetch }, NOW);
  const q = asked[0]!.url.searchParams;
  assert.equal(asked[0]!.url.pathname, '/api/v2/alerts');
  assert.deepEqual([q.get('active'), q.get('silenced'), q.get('inhibited'), q.get('unprocessed')], ['true', 'false', 'false', 'true']);
  assert.deepEqual(q.getAll('filter'), ['team="shop"', 'severity=~"critical|warning"']);
  // The fake answers with the silenced one anyway: it is left out.
  assert.equal(quiet.some((a) => a.muted), false);
  const loud = await readAlerts(conn, { matchers: [], includeSilenced: true, fetch }, NOW);
  assert.equal(asked[1]!.url.searchParams.get('silenced'), 'true');
  assert.equal(loud.filter((a) => a.muted).length, 1);
});

const data = (alerts: ReturnType<typeof parseAlerts>, gone: GoneAlert[] = []): AlertsData => ({ at: NOW, alerts, total: alerts.length, gone, configured: true });

test('full-screen alerts: from the chosen level up, with the fingerprint as id, never the silenced ones', () => {
  const all = parseAlerts(fixtureJson('alertmanager-alerts-all.json'), NOW);
  const crit = fullScreenAlerts(data(all), 'critical', NOW);
  assert.deepEqual(crit.map((a) => a.level), ['critical', 'critical']);
  const a = crit[0]!;
  assert.equal(a.id, all[0]!.id);
  assert.equal(a.title, all[0]!.summary);
  assert.match(String(a.text), /^TargetDown · metrics-e2e-down-\d:8080$/);
  assert.equal(a.detail, all[0]!.description);
  assert.equal(a.source, 'Alertmanager');
  assert.equal(a.icon, 'siren');
  assert.ok(a.expiresAt! > NOW);
  assert.deepEqual(fullScreenAlerts(data(all), 'warn', NOW).map((x) => x.level), ['critical', 'critical', 'warn']);
  assert.equal(fullScreenAlerts(data(all), 'info', NOW).length, 4);
  assert.deepEqual(fullScreenAlerts(data(all), 'off', NOW), []);
  assert.deepEqual(fullScreenAlerts(undefined, 'critical', NOW), []);
});

test('an alert that vanishes for a read keeps its id, expired, so "Seen" holds when it comes back', () => {
  const [one] = parseAlerts(fixtureJson('alertmanager-alerts.json'), NOW);
  const memory = new Map<string, GoneAlert>();
  const ids = (d: AlertsData, now: number) => fullScreenAlerts(d, 'critical', now).map((a) => [a.id, a.expiresAt! > now]);

  // Read 1: firing.
  let gone = remember(memory, [one!], NOW);
  assert.deepEqual(ids(data([one!], gone), NOW), [[one!.id, true]]);
  // Read 2, 30 s later: Alertmanager doesn't return it (a flap, a restart). Same id, already expired: hidden, not forgotten.
  gone = remember(memory, [], NOW + 30_000);
  assert.deepEqual(ids(data([], gone), NOW + 30_000), [[one!.id, false]]);
  // Read 3: back. The same id, live again (an explicit expiry, not the old one).
  gone = remember(memory, [one!], NOW + 60_000);
  assert.deepEqual(gone, []);
  assert.deepEqual(ids(data([one!], gone), NOW + 60_000), [[one!.id, true]]);
  // Gone for good: kept a while, then dropped.
  remember(memory, [], NOW + 90_000);
  assert.equal(remember(memory, [], NOW + 60_000 + GONE_KEEP_MS - 1).length, 1);
  assert.equal(remember(memory, [], NOW + 60_000 + GONE_KEEP_MS + 1).length, 0);
  assert.equal(memory.size, 0);
});

test('an alert silenced while showing leaves the panel, and keeps its "Seen" if unsilenced soon', () => {
  const [one] = parseAlerts(fixtureJson('alertmanager-alerts.json'), NOW);
  const memory = new Map<string, GoneAlert>();
  remember(memory, [one!], NOW);
  const muted = { ...one!, muted: 'silenced' as const };
  const gone = remember(memory, [muted], NOW + 30_000);
  const shown = fullScreenAlerts(data([muted], gone), 'critical', NOW + 30_000);
  assert.deepEqual(shown.map((a) => [a.id, a.expiresAt! <= NOW + 30_000]), [[one!.id, true]]);
});

test('the source keeps what went per profile and address; without an address, it says so', async () => {
  const opts = { url: 'http://am:9093', token: '', user: 'kiosko', password: 'pw', tenant: '', matchers: [], includeSilenced: false, fullScreen: 'critical' as const };
  let body = fixture('alertmanager-alerts.json');
  const { fetch, asked } = fakeFetch(() => answer(body));
  const first = await readAlertmanager(opts, { now: NOW, profile: 'prod' }, fetch);
  assert.equal(asked[0]!.headers.authorization, `Basic ${Buffer.from('kiosko:pw').toString('base64')}`);
  assert.equal(first.alerts.length, 3);
  assert.deepEqual(first.gone, []);
  body = '[]';
  const second = await readAlertmanager(opts, { now: NOW + 30_000, profile: 'prod' }, fetch);
  assert.equal(second.gone.length, 3);
  const other = await readAlertmanager(opts, { now: NOW + 30_000, profile: 'staging' }, fetch);
  assert.equal(other.gone.length, 0);
  assert.deepEqual(await readAlertmanager({ ...opts, url: '' }, { now: NOW }), { at: NOW, alerts: [], total: 0, gone: [], configured: false });
});

test("the source's alerts, asked the way Kiosko does (demo data: only the critical one by default)", () => {
  const shown = sourceAlerts(alertmanagerSource, { now: NOW });
  assert.deepEqual(shown.map((a) => a.level), ['critical']);
  assert.deepEqual(sourceAlerts(alertmanagerSource, { now: NOW, options: { fullScreen: 'info' } }).map((a) => a.level), ['critical', 'warn', 'info']);
  assert.deepEqual(sourceAlerts(alertmanagerSource, { now: NOW, options: { fullScreen: 'off' } }), []);
  assert.deepEqual(sourceAlerts(alertmanagerSource, { now: NOW, data: undefined, demo: false }), []);
});
