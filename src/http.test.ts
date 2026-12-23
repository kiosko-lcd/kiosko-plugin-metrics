import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApiError, call, callJson, connection, connOf, errorText, failureOf, keep, type Conn, VERSION } from './http.ts';
import { answer, ERRORS, failed, fakeFetch, refused } from './test-helpers.ts';

const opts = (o: Partial<Parameters<typeof connOf>[0]>) => ({ url: '', token: '', user: '', password: '', ...o });

test('an address becomes a base without API paths, pages or credentials', () => {
  assert.equal(connOf(opts({ url: 'prometheus:9090' }))?.base, 'http://prometheus:9090');
  assert.equal(connOf(opts({ url: ' https://mimir.example.com/prometheus/ ' }))?.base, 'https://mimir.example.com/prometheus');
  assert.equal(connOf(opts({ url: 'http://prom:9090/graph' }))?.base, 'http://prom:9090');
  assert.equal(connOf(opts({ url: 'http://prom:9090/api/v1/query?query=up' }))?.base, 'http://prom:9090');
  assert.equal(connOf(opts({ url: 'http://am:9093/#/alerts' }))?.base, 'http://am:9093');
  assert.equal(connOf(opts({ url: 'https://grafana.example.com/d/abc/api?viewPanel=2' }))?.base, 'https://grafana.example.com');
  assert.equal(connOf(opts({ url: 'http://vm:8481/select/0/prometheus' }))?.base, 'http://vm:8481/select/0/prometheus');
  assert.equal(connOf(opts({ url: '' })), undefined);
  assert.equal(connOf(opts({ url: 'ftp://x' })), undefined);
  assert.equal(connOf(opts({ url: 'http://' })), undefined);
});

test('credentials become headers: a token, else basic auth (also from the address); a tenant', () => {
  assert.deepEqual(connOf(opts({ url: 'http://p', token: ' tk ' }))?.headers, { Authorization: 'Bearer tk' });
  assert.deepEqual(connOf(opts({ url: 'http://p', user: 'me', password: 'pw' }))?.headers, { Authorization: `Basic ${Buffer.from('me:pw').toString('base64')}` });
  assert.deepEqual(connOf(opts({ url: 'http://me:p%40ss@p:9090' })), { base: 'http://p:9090', headers: { Authorization: `Basic ${Buffer.from('me:p@ss').toString('base64')}` } });
  assert.deepEqual(connOf(opts({ url: 'http://p', token: 'tk', user: 'me', password: 'pw', tenant: 'team-a' }))?.headers, { Authorization: 'Bearer tk', 'X-Scope-OrgID': 'team-a' });
});

test('a source keeps its connection under a handle; its data carries only the handle', () => {
  const conn: Conn = { base: 'http://p', headers: { Authorization: 'Bearer secret' } };
  assert.equal(keep('prometheus', undefined, conn), 'prometheus:');
  assert.equal(keep('prometheus', 'work', conn), 'prometheus:work');
  assert.equal(connection('prometheus:work'), conn);
  keep('prometheus', 'work', undefined);
  assert.equal(connection('prometheus:work'), undefined);
  assert.equal(connection(undefined), undefined);
});

const conn: Conn = { base: 'http://am:9093', headers: { Authorization: 'Basic c2VjcmV0OnNlY3JldA==' } };

test("failures are said in the user's terms, in the server's words when it gives them, never with the credentials", async () => {
  const cases: [Response | Error, string, RegExp][] = [
    [failed('alertmanager-unauthorized'), 'auth', /refused the credentials \(HTTP 401\): Unauthorized/],
    [failed('grafana-search-bad-token'), 'auth', /Invalid API key/],
    [failed('grafana-render-no-token', { location: '/login?redirectTo=%2Frender' }), 'auth', /asked to log in/],
    [answer('<html>404</html>', 404, 'text/html'), 'notfound', /nothing at \/api\/v2\/alerts on am:9093/],
    [failed('prometheus-query-exec-error'), 'query', /many-to-many matching not allowed/],
    [answer('"bad matcher format: foo bar"\n', 400), 'query', /^bad matcher format: foo bar$/],
    [answer('{"status":"error","errorType":"timeout","error":"query timed out in expression evaluation"}', 503), 'timeout', /timed out/],
    [answer('oops', 500, 'text/plain'), 'server', /HTTP 500 from am:9093: oops/],
    [refused(), 'network', /cannot reach am:9093: connection refused/],
  ];
  for (const [reply, problem, message] of cases) {
    const { fetch } = fakeFetch(() => {
      if (reply instanceof Error) throw reply;
      return reply;
    });
    const err = await call(conn, '/api/v2/alerts', { maxBytes: 1e6, redirect: 'manual' }, fetch).then(() => undefined, (e: unknown) => e);
    assert.ok(err instanceof ApiError, String(err));
    assert.equal(err.problem, problem, err.message);
    assert.match(err.message, message);
    assert.doesNotMatch(err.message, /c2VjcmV0|secret/);
  }
});

test('an answer larger than allowed is refused, by its length or as it arrives', async () => {
  const big = 'x'.repeat(5000);
  const declared = fakeFetch(() => answer(big, 200, 'application/json'));
  await assert.rejects(call(conn, '/x', { maxBytes: 1000 }, declared.fetch), (e: unknown) => e instanceof ApiError && e.problem === 'toobig');
  const streamed = fakeFetch(() => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); } }), { headers: { 'content-type': 'application/json' } }));
  await assert.rejects(call(conn, '/x', { maxBytes: 1000 }, streamed.fetch), (e: unknown) => e instanceof ApiError && e.problem === 'toobig');
});

test('an aborted request is a timeout; an answer that is not JSON says so', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const { fetch } = fakeFetch(() => answer('{}'));
  await assert.rejects(call(conn, '/x', { maxBytes: 1e6, signal: ctrl.signal }, fetch), (e: unknown) => e instanceof ApiError && e.problem === 'timeout');
  const html = fakeFetch(() => answer('<!doctype html><title>Grafana</title>', 200, 'text/html'));
  await assert.rejects(callJson(conn, '/api/v1/query', { maxBytes: 1e6 }, html.fetch), (e: unknown) => e instanceof ApiError && e.problem === 'answer');
});

test("errorText reads Prometheus' error, Grafana's message, Alertmanager's string, and skips HTML", () => {
  const e = ERRORS['prometheus-query-parse-error']!;
  assert.match(errorText(Buffer.from(e.body), e.contentType), /parse error: unclosed left parenthesis/);
  assert.equal(errorText(Buffer.from('<!doctype html><p>no</p>'), 'text/html'), '');
  assert.deepEqual(failureOf(new Error('boom')), { problem: 'server', detail: 'boom' });
});

test('through real HTTP: POST form, credentials, tenant and our User-Agent reach the server', async () => {
  let seen: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string } = { headers: {}, body: '' };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      seen = { ...(req.method ? { method: req.method } : {}), ...(req.url ? { url: req.url } : {}), headers: req.headers, body };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = (server.address() as AddressInfo).port;
    const c = connOf(opts({ url: `http://127.0.0.1:${port}/prometheus/`, user: 'me', password: 'pw', tenant: 'team-a' }))!;
    const r = await callJson<{ ok: boolean }>(c, '/api/v1/query', { method: 'POST', params: { query: 'sum(up{job="a b"})', time: '1.5' }, maxBytes: 1e6 });
    assert.equal(r.ok, true);
    assert.equal(seen.method, 'POST');
    assert.equal(seen.url, '/prometheus/api/v1/query');
    assert.equal(seen.headers.authorization, `Basic ${Buffer.from('me:pw').toString('base64')}`);
    assert.equal(seen.headers['x-scope-orgid'], 'team-a');
    assert.match(String(seen.headers['user-agent']), new RegExp(`^kiosko-plugin-metrics/${VERSION.replaceAll('.', '\\.')} Kiosko`));
    assert.equal(new URLSearchParams(seen.body).get('query'), 'sum(up{job="a b"})');
    const g = await callJson(c, '/api/v2/alerts', { params: { filter: ['a="1"', 'b!="2"'] }, maxBytes: 1e6 });
    assert.ok(g);
    const asked = new URL(seen.url ?? '', 'http://x');
    assert.equal(asked.pathname, '/prometheus/api/v2/alerts');
    assert.deepEqual(asked.searchParams.getAll('filter'), ['a="1"', 'b!="2"']);
  } finally {
    server.close();
  }
});
