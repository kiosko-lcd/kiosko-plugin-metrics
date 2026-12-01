/**
 * Sample data for the gallery, the editor and the tests: an invented shop
 * (checkout, cart, search, payments…) on a few made-up hosts, with
 * plausible numbers. No real infrastructure anywhere.
 */
import type { AlertsData, AmAlert } from './alertmanager.ts';
import type { QueryData } from './query.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
/** The step a one-hour range takes (see `stepFor`): 240 points. */
const STEP = 15_000;

/** A smooth, deterministic wiggle around `mid` for `n` points ending at `end`. */
function wave(end: number, mid: number, swing: number, seed: number, last: number, n = 240): [number, number][] {
  const t0 = Math.floor(end / STEP) * STEP - (n - 1) * STEP;
  const f = (i: number) => Math.sin((i + seed * 17) / 23) * 0.6 + Math.sin((i + seed * 5) / 7.3) * 0.25 + Math.sin(i / 2.1 + seed) * 0.15;
  const shift = last - (mid + swing * f(n - 1));
  return Array.from({ length: n }, (_, i) => [t0 + i * STEP, Math.max(0, mid + swing * f(i) + shift * (i / (n - 1)) ** 3)] as [number, number]);
}

const pick = <T>(locale: string, table: Record<string, T>): T => {
  const l = locale.toLowerCase();
  if (l.startsWith('zh')) return /hant|tw|hk|mo/.test(l) ? table['zh-Hant']! : table['zh-Hans']!;
  return table[l.split('-')[0]!] ?? table.en!;
};

export function demoStat(now: number, locale = 'en') {
  const end = Math.floor(now / STEP) * STEP;
  const data: QueryData = { state: 'ok', at: now, kind: 'vector', series: [{ name: '', value: 0.312, points: wave(end, 0.24, 0.05, 1, 0.312) }], total: 1, windowMs: HOUR, end, host: 'prometheus.example:9090' };
  return {
    options: {
      query: 'histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket{service="checkout"}[5m])))',
      label: pick(locale, { en: 'Checkout p99', es: 'Pago p99', de: 'Kasse p99', 'zh-Hans': '结账 p99', 'zh-Hant': '結帳 p99' }),
      scale: 'seconds' as const,
      thresholds: [
        { when: '>= 0.5', tone: 'alert' as const },
        { when: '>= 0.3', tone: 'warn' as const },
      ],
    },
    data,
  };
}

export function demoChart(now: number, _locale = 'en') {
  const end = Math.floor(now / STEP) * STEP;
  const data: QueryData = {
    state: 'ok',
    at: now,
    kind: 'matrix',
    series: [
      { name: 'db-1', value: 0.78, points: wave(end, 0.58, 0.08, 2, 0.78) },
      { name: 'web-1', value: 0.41, points: wave(end, 0.44, 0.1, 3, 0.41) },
      { name: 'web-2', value: 0.36, points: wave(end, 0.38, 0.09, 4, 0.36) },
    ],
    total: 3,
    windowMs: HOUR,
    end,
    host: 'prometheus.example:9090',
  };
  return {
    options: {
      query: '1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m]))',
      legend: '{{instance}}',
      scale: 'ratio' as const,
      decimals: 0,
      thresholds: [
        { when: '>= 0.9', tone: 'alert' as const },
        { when: '>= 0.75', tone: 'warn' as const },
      ],
    },
    data,
  };
}

export function demoLights(now: number, _locale = 'en') {
  const data: QueryData = {
    state: 'ok',
    at: now,
    kind: 'vector',
    series: [
      { name: 'auth', value: 0.0002 },
      { name: 'cart', value: 0.0041 },
      { name: 'checkout', value: 0.0173 },
      { name: 'payments', value: 0 },
      { name: 'search', value: 0.0011 },
    ],
    total: 5,
    host: 'prometheus.example:9090',
  };
  return {
    options: {
      query: 'sum by (service) (rate(http_requests_total{code=~"5.."}[5m])) / sum by (service) (rate(http_requests_total[5m]))',
      legend: '{{service}}',
      scale: 'ratio' as const,
      decimals: 1,
      thresholds: [
        { when: '>= 0.05', tone: 'alert' as const },
        { when: '>= 0.01', tone: 'warn' as const },
      ],
    },
    data,
  };
}

const ALERT_TEXTS: Record<string, { disk: string; diskWhy: string; latency: string; cert: string }> = {
  en: { disk: 'Disk of db-2 will fill in 4 hours', diskWhy: '/var/lib/postgresql is at 91% and growing.', latency: 'Checkout p99 latency over 300 ms', cert: 'TLS certificate of shop.example.com expires in 14 days' },
  es: { disk: 'El disco de db-2 se llenará en 4 horas', diskWhy: '/var/lib/postgresql está al 91 % y creciendo.', latency: 'Latencia p99 del pago por encima de 300 ms', cert: 'El certificado TLS de shop.example.com caduca en 14 días' },
  de: { disk: 'Platte von db-2 ist in 4 Stunden voll', diskWhy: '/var/lib/postgresql ist zu 91 % belegt und wächst.', latency: 'p99-Latenz der Kasse über 300 ms', cert: 'TLS-Zertifikat von shop.example.com läuft in 14 Tagen ab' },
  'zh-Hans': { disk: 'db-2 的磁盘将在 4 小时内写满', diskWhy: '/var/lib/postgresql 已用 91%，仍在增长。', latency: '结账 p99 延迟超过 300 ms', cert: 'shop.example.com 的 TLS 证书将在 14 天后过期' },
  'zh-Hant': { disk: 'db-2 的磁碟將在 4 小時內寫滿', diskWhy: '/var/lib/postgresql 已用 91%，仍在增加。', latency: '結帳 p99 延遲超過 300 ms', cert: 'shop.example.com 的 TLS 憑證將在 14 天後到期' },
};

export function demoAlerts(now: number, locale = 'en'): AlertsData {
  const t = pick(locale, ALERT_TEXTS);
  const alerts: AmAlert[] = [
    {
      id: '3f1c9a7e52b04d18',
      name: 'DiskWillFillIn4Hours',
      level: 'critical',
      severity: 'critical',
      summary: t.disk,
      description: t.diskWhy,
      target: 'db-2:9100',
      startsAt: now - 18 * MIN,
      labels: { alertname: 'DiskWillFillIn4Hours', severity: 'critical', instance: 'db-2:9100', mountpoint: '/var/lib/postgresql' },
    },
    {
      id: '8a24e0c6d1f97b35',
      name: 'HighRequestLatency',
      level: 'warn',
      severity: 'warning',
      summary: t.latency,
      target: 'checkout',
      startsAt: now - 42 * MIN,
      labels: { alertname: 'HighRequestLatency', severity: 'warning', service: 'checkout' },
    },
    {
      id: 'c57d2b9e04a6f813',
      name: 'CertificateExpiresSoon',
      level: 'info',
      severity: 'info',
      summary: t.cert,
      target: 'ingress',
      startsAt: now - 3 * HOUR - 5 * MIN,
      labels: { alertname: 'CertificateExpiresSoon', severity: 'info', job: 'ingress' },
    },
  ];
  return { at: now, alerts, total: alerts.length, gone: [], configured: true };
}
