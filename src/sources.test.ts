import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, connection, type Conn } from './http.ts';
import { checkGrafana, checkPrometheus, readServer } from './sources.ts';
import { answer, failed, fakeFetch, fixture } from './test-helpers.ts';

const conn: Conn = { base: 'http://prom:9090', headers: {} };
const opts = (url: string) => ({ url, token: '', user: '', password: '' });

test("a connection source hands its handle to the widgets, never the address or the token", async () => {
  const d = await readServer('prometheus', { options: { ...opts('http://prom:9090'), token: 'secret-token' }, profile: 'handle-test' }, async () => ({ version: '3.16.0' }));
  assert.deepEqual(d, { conn: 'prometheus:handle-test', configured: true, version: '3.16.0' });
  assert.doesNotMatch(JSON.stringify(d), /secret-token|prom:9090/);
  assert.equal(connection(d.conn)?.headers.Authorization, 'Bearer secret-token');
  assert.deepEqual(await readServer('prometheus', { options: opts(''), profile: 'unset' }, async () => ({})), { conn: 'prometheus:unset', configured: false });
});

test('a server that does not answer: the first read still hands the handle, the next ones fail for Data sources to say', async () => {
  const down = async () => {
    throw new ApiError('network', 'cannot reach prom:9090: connection refused');
  };
  const first = await readServer('prometheus', { options: opts('http://prom:9090'), profile: 'down' }, down);
  assert.deepEqual(first, { conn: 'prometheus:down', configured: true, error: { problem: 'network', detail: 'cannot reach prom:9090: connection refused' } });
  await assert.rejects(readServer('prometheus', { options: opts('http://prom:9090'), profile: 'down' }, down), /connection refused/);
  // Other options are another connection, read anew: its first read hands the handle again.
  const moved = await readServer('prometheus', { options: opts('http://prom2:9090'), profile: 'down' }, down);
  assert.equal(moved.error?.problem, 'network');
  // Once it answered, a failure throws too.
  await readServer('prometheus', { options: opts('http://prom3:9090'), profile: 'flaky' }, async () => ({}));
  await assert.rejects(readServer('prometheus', { options: opts('http://prom3:9090'), profile: 'flaky' }, down));
});

test('Prometheus is checked by its build info; a server without it, by a query', async () => {
  const prom = fakeFetch(() => answer(fixture('prometheus-buildinfo.json')));
  assert.deepEqual(await checkPrometheus(conn, { fetch: prom.fetch }), { version: '3.16.0' });
  const vm = fakeFetch((a) => (a.url.pathname.endsWith('buildinfo') ? answer('404 page not found', 404, 'text/plain') : answer(fixture('prometheus-query-scalar.json'))));
  assert.deepEqual(await checkPrometheus(conn, { fetch: vm.fetch }), {});
  assert.deepEqual(vm.asked.map((a) => a.url.pathname), ['/api/v1/status/buildinfo', '/api/v1/query']);
  const nope = fakeFetch(() => answer('<!doctype html><title>Grafana</title>', 200, 'text/html'));
  await assert.rejects(checkPrometheus(conn, { fetch: nope.fetch }), (e: unknown) => e instanceof ApiError && e.problem === 'answer');
});

test('Grafana is checked by its health (its version) and a search with the token', async () => {
  const ok = fakeFetch((a) => answer(fixture(a.url.pathname === '/api/health' ? 'grafana-health.json' : 'grafana-search.json')));
  assert.deepEqual(await checkGrafana(conn, { fetch: ok.fetch }), { version: '13.3.2' });
  const bad = fakeFetch((a) => (a.url.pathname === '/api/health' ? answer(fixture('grafana-health.json')) : failed('grafana-search-bad-token')));
  await assert.rejects(checkGrafana(conn, { fetch: bad.fetch }), (e: unknown) => e instanceof ApiError && e.problem === 'auth' && /Invalid API key/.test(e.message));
});
