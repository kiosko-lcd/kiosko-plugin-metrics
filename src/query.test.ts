import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keep, type Conn } from './http.ts';
import { parseResult } from './prom.ts';
import { intervalWhile, mergeSeries, queryEmpty, runQuery, type Want } from './query.ts';
import { PROMETHEUS } from './sources.ts';
import { answer, failed, fakeFetch, fixture, fixtureJson, refused } from './test-helpers.ts';

const conn: Conn = { base: 'http://prom:9090', headers: {} };
const handle = keep('prometheus', 'test-query', conn);
const sources = { [PROMETHEUS]: { conn: handle, configured: true } };
const lights: Want = { instant: true, windowMs: 0, maxSeries: 60, legend: '' };
const NOW = Date.parse('2026-12-01T12:00:00Z');

test('before anything can be asked: waiting for the source, not set up, no query', async () => {
  const none = fakeFetch(() => answer('{}'));
  assert.equal((await runQuery({ options: { query: 'up' }, sources: {} }, lights, NOW, none.fetch)).state, 'waiting');
  assert.equal((await runQuery({ options: { query: 'up' }, sources: { [PROMETHEUS]: { conn: 'prometheus:', configured: false } } }, lights, NOW, none.fetch)).state, 'setup');
  assert.equal((await runQuery({ options: { query: '  ' }, sources }, lights, NOW, none.fetch)).state, 'noquery');
  // A handle this process doesn't know (Kiosko reloading the plugin): wait for the source's next read.
  assert.equal((await runQuery({ options: { query: 'up' }, sources: { [PROMETHEUS]: { conn: 'prometheus:gone', configured: true } } }, lights, NOW, none.fetch)).state, 'waiting');
  assert.equal(none.asked.length, 0);
  assert.equal(intervalWhile(undefined), 5_000);
  assert.equal(intervalWhile({ state: 'setup', at: 0, series: [], total: 0 }), 15_000);
  assert.equal(intervalWhile({ state: 'ok', at: 0, series: [], total: 0 }), undefined);
});

test('an instant query: the series named and in order, capped, the server named', async () => {
  const { fetch } = fakeFetch(() => answer(fixture('prometheus-query-vector.json')));
  const d = await runQuery({ options: { query: 'up' }, sources }, { ...lights, maxSeries: 3 }, NOW, fetch);
  assert.equal(d.state, 'ok');
  assert.equal(d.kind, 'vector');
  assert.equal(d.total, 4);
  // Named by the labels that differ (instance and job, in the order Prometheus gives them), sorted by name.
  assert.deepEqual(d.series.map((s) => [s.name, s.value]), [
    ['localhost:9090 · prometheus', 1],
    ['metrics-e2e-am:9093 · alertmanager', 1],
    ['metrics-e2e-down-1:8080 · checkout-api', 0],
  ]);
  assert.equal(d.host, 'prom:9090');
  assert.equal(queryEmpty(d), false);
});

test("a stat's value now and its curve: the two answers joined by their labels", async () => {
  const { fetch, asked } = fakeFetch((a) => answer(fixture(a.url.pathname.endsWith('query_range') ? 'prometheus-range-matrix.json' : 'prometheus-query-vector.json')));
  const d = await runQuery({ options: { query: 'x' }, sources, timeoutMs: 30_000 }, { instant: true, windowMs: 3_600_000, maxSeries: 1, legend: '{{job}}' }, NOW, fetch);
  assert.equal(asked.length, 2);
  assert.equal(d.windowMs, 3_600_000);
  assert.equal(d.end, NOW);
  // The fixtures are of two queries: series of the instant one that the range lacks get no points.
  assert.equal(d.series.length, 1);
  assert.equal(typeof d.series[0]!.value, 'number');
  const both = mergeSeries(parseResult(fixtureJson('prometheus-range-matrix.json')), parseResult(fixtureJson('prometheus-range-matrix.json')), { maxSeries: 9, legend: '' });
  assert.ok(both.series.every((s) => (s.points?.length ?? 0) > 10 && s.value === s.points!.at(-1)![1]));
});

test('a range alone (the chart): every series with its points', async () => {
  const { fetch } = fakeFetch(() => answer(fixture('prometheus-range-matrix.json')));
  const d = await runQuery({ options: { query: 'scrape_duration_seconds' }, sources }, { instant: false, windowMs: 600_000, maxSeries: 6, legend: '{{job}}' }, NOW, fetch);
  assert.equal(d.kind, 'matrix');
  assert.deepEqual(d.series.map((s) => s.name), ['alertmanager', 'checkout-api', 'checkout-api', 'prometheus']);
  assert.ok(d.series.every((s) => s.points!.length > 10));
});

test('when the server goes away, the last answer stays, marked stale; a wrong query or token does not', async () => {
  let reply: () => Response = () => answer(fixture('prometheus-query-vector.json'));
  const { fetch } = fakeFetch(() => reply());
  const opts = { options: { query: 'up{stale="test"}' }, sources };
  const good = await runQuery(opts, lights, NOW, fetch);
  reply = () => {
    throw refused();
  };
  const stale = await runQuery(opts, lights, NOW + 60_000, fetch);
  assert.equal(stale.state, 'error');
  assert.equal(stale.stale, true);
  assert.equal(stale.at, good.at);
  assert.equal(stale.series.length, 4);
  assert.equal(stale.error?.problem, 'network');
  assert.match(stale.error!.detail, /connection refused/);
  reply = () => failed('prometheus-query-parse-error');
  const wrong = await runQuery(opts, lights, NOW + 120_000, fetch);
  assert.deepEqual([wrong.state, wrong.stale, wrong.series.length, wrong.error?.problem], ['error', undefined, 0, 'query']);
  assert.match(wrong.error!.detail, /unclosed left parenthesis/);
});

test('nothing to show: no series, not set up, no query; a string result is something', async () => {
  const empty = fakeFetch(() => answer(fixture('prometheus-query-empty.json')));
  const d = await runQuery({ options: { query: 'up{job="nothing-here"}' }, sources }, lights, NOW, empty.fetch);
  assert.equal(queryEmpty(d), true);
  const str = fakeFetch(() => answer(fixture('prometheus-query-string.json')));
  const s = await runQuery({ options: { query: '"kiosko"' }, sources }, lights, NOW, str.fetch);
  assert.deepEqual([s.kind, s.text, queryEmpty(s)], ['string', 'kiosko', false]);
  assert.equal(queryEmpty({ state: 'setup', at: 0, series: [], total: 0 }), true);
  assert.equal(queryEmpty({ state: 'error', at: 0, series: [], total: 0 }), false);
});
