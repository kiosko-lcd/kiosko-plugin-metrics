/**
 * Records the answers of real servers as the tests' fixtures
 * (src/fixtures): Prometheus, VictoriaMetrics, Alertmanager and Grafana, as
 * scripts/e2e.sh starts them. Bodies are kept as they came; failed answers
 * go to errors.json with their status and content type.
 *
 *   scripts/e2e.sh up && eval "$(scripts/e2e.sh env)"
 *   node --conditions=source scripts/capture-fixtures.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: run eval "$(scripts/e2e.sh env)"`);
  return v;
};
const out = new URL('../src/fixtures/', import.meta.url);
const PROM = env('E2E_PROMETHEUS');
const VM = env('E2E_VICTORIAMETRICS');
const AM = env('E2E_ALERTMANAGER');
const AM_AUTH = `Basic ${Buffer.from(`${env('E2E_ALERTMANAGER_USER')}:${env('E2E_ALERTMANAGER_PASSWORD')}`).toString('base64')}`;
const GRAFANA = env('E2E_GRAFANA');
const GRAFANA_TOKEN = readFileSync(env('E2E_GRAFANA_TOKEN_FILE'), 'utf8').trim();

const errors: Record<string, { status: number; contentType: string; body: string }> = {};

async function get(name: string, url: string, init: RequestInit = {}, ext = 'json'): Promise<void> {
  const res = await fetch(url, { redirect: 'manual', ...init });
  const body = Buffer.from(await res.arrayBuffer());
  const contentType = res.headers.get('content-type') ?? '';
  if (res.status >= 200 && res.status < 300) {
    writeFileSync(new URL(`${name}.${ext}`, out), body);
    console.log(`${name}.${ext}: ${res.status} ${contentType} ${body.length} B`);
  } else {
    errors[name] = { status: res.status, contentType, body: body.toString('utf8') };
    console.log(`errors.json ${name}: ${res.status} ${contentType}`);
  }
}

const form = (params: Record<string, string>) => ({ method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
const now = Date.now() / 1000;
const range = (query: string, minutes = 10, step = 15) => form({ query, start: (Math.floor(now / step) * step - minutes * 60).toFixed(3), end: (Math.floor(now / step) * step).toFixed(3), step: String(step) });

for (const [prefix, base] of [['prometheus', PROM], ['victoriametrics', VM]] as const) {
  await get(`${prefix}-buildinfo`, `${base}/api/v1/status/buildinfo`);
  await get(`${prefix}-query-vector`, `${base}/api/v1/query`, form({ query: 'up', time: now.toFixed(3) }));
  await get(`${prefix}-range-matrix`, `${base}/api/v1/query_range`, range('scrape_duration_seconds'));
  await get(`${prefix}-query-parse-error`, `${base}/api/v1/query`, form({ query: 'sum(rate(up[5m]' }));
}
await get('prometheus-query-scalar', `${PROM}/api/v1/query`, form({ query: 'scalar(sum(up))' }));
await get('prometheus-query-string', `${PROM}/api/v1/query`, form({ query: '"kiosko"' }));
await get('prometheus-query-nan-inf', `${PROM}/api/v1/query`, form({ query: 'label_replace(vector(0) / 0, "case", "nan", "", "") or label_replace(vector(1) / 0, "case", "inf", "", "") or label_replace(vector(-1) / 0, "case", "-inf", "", "")' }));
await get('prometheus-query-info', `${PROM}/api/v1/query`, form({ query: 'rate(prometheus_build_info[1m])' }));
await get('prometheus-query-exec-error', `${PROM}/api/v1/query`, form({ query: 'up + on() up' }));
await get('prometheus-query-empty', `${PROM}/api/v1/query`, form({ query: 'up{job="nothing-here"}' }));

await get('alertmanager-alerts-all', `${AM}/api/v2/alerts?active=true&silenced=true&inhibited=true&unprocessed=true`, { headers: { Authorization: AM_AUTH } });
await get(
  'alertmanager-alerts',
  `${AM}/api/v2/alerts?${new URLSearchParams([['active', 'true'], ['silenced', 'false'], ['inhibited', 'false'], ['unprocessed', 'true'], ['filter', 'alertname!~"Watchdog|InfoInhibitor"']]).toString()}`,
  { headers: { Authorization: AM_AUTH } },
);
await get('alertmanager-unauthorized', `${AM}/api/v2/alerts`);
await get('alertmanager-bad-matcher', `${AM}/api/v2/alerts?filter=${encodeURIComponent('foo bar')}`, { headers: { Authorization: AM_AUTH } });

await get('grafana-health', `${GRAFANA}/api/health`);
await get('grafana-search', `${GRAFANA}/api/search?limit=1`, { headers: { Authorization: `Bearer ${GRAFANA_TOKEN}` } });
await get('grafana-search-bad-token', `${GRAFANA}/api/search?limit=1`, { headers: { Authorization: 'Bearer glsa_not_a_token_0000000000000000_00000000' } });
await get('grafana-render-320x200', `${GRAFANA}/render/d-solo/kiosko-e2e/kiosko-e2e?orgId=1&panelId=2&width=320&height=200&theme=dark&from=now-1h&to=now&tz=UTC&var-job=prometheus`, { headers: { Authorization: `Bearer ${GRAFANA_TOKEN}` } }, 'png');
await get('grafana-render-no-token', `${GRAFANA}/render/d-solo/kiosko-e2e/kiosko-e2e?orgId=1&panelId=2&width=320&height=200`);

writeFileSync(new URL('errors.json', out), `${JSON.stringify(errors, null, 1)}\n`);
console.log('done');
