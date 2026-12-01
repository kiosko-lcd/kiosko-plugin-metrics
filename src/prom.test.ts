import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, type Conn } from './http.ts';
import { instant, parseResult, promNumber, range, seriesNames, stepFor, varyingLabels } from './prom.ts';
import { answer, failed, fakeFetch, fixture, fixtureJson } from './test-helpers.ts';

const conn: Conn = { base: 'http://prom:9090', headers: { Authorization: 'Bearer tk' } };

test("an instant query's vector, as Prometheus 3 answers it", () => {
  const r = parseResult(fixtureJson('prometheus-query-vector.json'));
  assert.equal(r.kind, 'vector');
  assert.equal(r.series.length, 4);
  const byInstance = Object.fromEntries(r.series.map((s) => [s.labels.instance, s.value]));
  assert.equal(byInstance['localhost:9090'], 1);
  assert.equal(byInstance['metrics-e2e-down-1:8080'], 0);
  assert.equal(r.series[0]!.labels.__name__, 'up');
  assert.ok(r.series.every((s) => typeof s.at === 'number' && s.at > 1.7e12));
  assert.deepEqual(r.warnings, []);
});

test("a range query's matrix: points in epoch ms, the last one as the value", () => {
  const r = parseResult(fixtureJson('prometheus-range-matrix.json'));
  assert.equal(r.kind, 'matrix');
  assert.ok(r.series.length >= 3);
  for (const s of r.series) {
    assert.ok(s.points!.length > 10);
    assert.equal(s.value, s.points!.at(-1)![1]);
    const steps = new Set(s.points!.slice(1).map((p, i) => p[0] - s.points![i]![0]));
    assert.deepEqual([...steps], [15_000]);
  }
});

test('VictoriaMetrics answers the same API the same way', () => {
  const v = parseResult(fixtureJson('victoriametrics-query-vector.json'));
  assert.equal(v.kind, 'vector');
  assert.ok(v.series.length >= 1);
  assert.ok(v.series.every((s) => s.labels.__name__ === 'up' && s.value === 1));
  const m = parseResult(fixtureJson('victoriametrics-range-matrix.json'));
  assert.equal(m.kind, 'matrix');
  assert.ok(m.series.every((s) => (s.points?.length ?? 0) > 0));
});

test('scalars, strings, NaN and infinities, and info annotations as warnings', () => {
  const sc = parseResult(fixtureJson('prometheus-query-scalar.json'));
  assert.equal(sc.kind, 'scalar');
  assert.equal(sc.series[0]!.value, 2);
  const st = parseResult(fixtureJson('prometheus-query-string.json'));
  assert.deepEqual([st.kind, st.text, st.series.length], ['string', 'kiosko', 0]);
  const odd = parseResult(fixtureJson('prometheus-query-nan-inf.json'));
  const v = Object.fromEntries(odd.series.map((s) => [s.labels.case, s.value]));
  assert.ok(Number.isNaN(v.nan));
  assert.equal(v.inf, Number.POSITIVE_INFINITY);
  assert.equal(v['-inf'], Number.NEGATIVE_INFINITY);
  const info = parseResult(fixtureJson('prometheus-query-info.json'));
  assert.match(info.warnings[0]!, /might not be a counter/);
  assert.equal(parseResult(fixtureJson('prometheus-query-empty.json')).series.length, 0);
  assert.equal(promNumber('-Inf'), Number.NEGATIVE_INFINITY);
});

test('a native histogram sample counts its observations', () => {
  const r = parseResult({ status: 'success', data: { resultType: 'vector', result: [{ metric: {}, histogram: [1700000000, { count: '12', sum: '3.5', buckets: [] }] }] } });
  assert.equal(r.series[0]!.value, 12);
});

test('answers that are not Prometheus are refused', () => {
  assert.throws(() => parseResult('<html>'), (e: unknown) => e instanceof ApiError && e.problem === 'answer');
  assert.throws(() => parseResult({ status: 'error', errorType: 'bad_data', error: 'nope' }), (e: unknown) => e instanceof ApiError && e.problem === 'query');
});

test('instant and range queries go as a POST form, with a server timeout under ours and a round step', async () => {
  const { fetch, asked } = fakeFetch((a) => answer(fixture(a.url.pathname.endsWith('query_range') ? 'prometheus-range-matrix.json' : 'prometheus-query-vector.json')));
  await instant(conn, 'up', { fetch, time: 1_764_583_200_123, timeoutMs: 30_000 });
  assert.equal(asked[0]!.method, 'POST');
  assert.equal(asked[0]!.url.href, 'http://prom:9090/api/v1/query');
  assert.equal(asked[0]!.headers.authorization, 'Bearer tk');
  assert.equal(asked[0]!.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(Object.fromEntries(asked[0]!.form), { query: 'up', time: '1764583200.123', timeout: '29s' });
  await range(conn, 'rate(x[5m])', { fetch, end: 1_764_583_207_000, windowMs: 3_600_000 });
  const f = Object.fromEntries(asked[1]!.form);
  assert.deepEqual(f, { query: 'rate(x[5m])', start: '1764579600.000', end: '1764583200.000', step: '15' });
});

test("a query's error comes in Prometheus' and VictoriaMetrics' words, without the noise", async () => {
  for (const name of ['prometheus-query-parse-error', 'victoriametrics-query-parse-error', 'prometheus-query-exec-error']) {
    const { fetch } = fakeFetch(() => failed(name));
    const err = await instant(conn, 'sum(rate(up[5m]', { fetch }).then(() => undefined, (e: unknown) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.problem, 'query');
    assert.doesNotMatch(err.message, /^invalid parameter/);
  }
  const { fetch } = fakeFetch(() => failed('prometheus-query-parse-error'));
  await assert.rejects(instant(conn, 'x', { fetch }), /^ApiError: 1:16: parse error: unclosed left parenthesis$/);
});

test('steps: about 240 points, round values', () => {
  assert.equal(stepFor(3_600_000), 15);
  assert.equal(stepFor(5 * 60_000), 2);
  assert.equal(stepFor(24 * 3_600_000), 600);
  assert.equal(stepFor(7 * 24 * 3_600_000), 3600);
  assert.equal(stepFor(10 * 365 * 86_400_000), 16 * 86_400);
});

test('series are named by the labels that tell them apart, or by a legend template', () => {
  const all = [
    { __name__: 'up', job: 'api', instance: 'web-1:8080' },
    { __name__: 'up', job: 'api', instance: 'web-2:8080' },
  ];
  assert.deepEqual(varyingLabels(all), ['instance']);
  assert.deepEqual(seriesNames(all, ''), ['web-1:8080', 'web-2:8080']);
  assert.deepEqual(seriesNames(all, '{{job}} · {{ instance }}'), ['api · web-1:8080', 'api · web-2:8080']);
  assert.deepEqual(seriesNames(all, '{{nope}}'), ['', '']);
  assert.deepEqual(seriesNames([{ __name__: 'up', job: 'api' }], ''), ['up']);
  assert.deepEqual(seriesNames([{}], ''), ['']);
  const two = [
    { __name__: 'a', code: '500' },
    { __name__: 'b', code: '502' },
  ];
  assert.deepEqual(seriesNames(two, ''), ['a · 500', 'b · 502']);
});
