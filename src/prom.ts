/**
 * Prometheus' HTTP API (`/api/v1/query`, `/api/v1/query_range`), which
 * VictoriaMetrics, Thanos, Mimir and Cortex answer the same way: a query
 * sent as a form, the answer turned into a few named series of numbers.
 */
import { ApiError, call, type Conn, type Fetch } from './http.ts';

/** Most a query may answer with: 4 MB of JSON is tens of thousands of series. */
export const MAX_BYTES = 4 * 1024 * 1024;

/** One series of the answer: its labels and its latest value, or its points. */
export interface PromSeries {
  labels: Record<string, string>;
  /** The value of an instant query, or the last point of a range. */
  value?: number;
  /** When `value` was evaluated, epoch ms. */
  at?: number;
  /** `[epoch ms, value]`, for a range query. */
  points?: [number, number][];
}

export interface PromResult {
  kind: 'vector' | 'matrix' | 'scalar' | 'string';
  series: PromSeries[];
  /** A string result's text. */
  text?: string;
  /** What the server warns about (a partial answer from Thanos, a counter without `rate`). */
  warnings: string[];
}

/** Prometheus writes numbers as text, with `NaN`, `+Inf` and `-Inf`. */
export function promNumber(s: unknown): number {
  if (typeof s === 'number') return s;
  if (typeof s !== 'string') return Number.NaN;
  const t = s.trim();
  if (t === '+Inf' || t === 'Inf') return Number.POSITIVE_INFINITY;
  if (t === '-Inf') return Number.NEGATIVE_INFINITY;
  return Number(t);
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

function labelsOf(x: unknown): Record<string, string> {
  if (!isObj(x)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(x)) if (typeof v === 'string') out[k] = v;
  return out;
}

/** `[1764583200.123, "0.42"]` → `[1764583200123, 0.42]`. A native histogram's sample counts its observations. */
function sample(x: unknown): [number, number] | undefined {
  if (!Array.isArray(x) || x.length < 2) return undefined;
  const at = Math.round(Number(x[0]) * 1000);
  if (!Number.isFinite(at)) return undefined;
  const v = isObj(x[1]) ? promNumber((x[1] as { count?: unknown }).count) : promNumber(x[1]);
  return [at, v];
}

/** The `data` of a successful answer as series; throws an `ApiError` for an answer that says it failed. */
export function parseResult(body: unknown): PromResult {
  if (!isObj(body)) throw new ApiError('answer', 'the answer is not a Prometheus API answer');
  if (body.status === 'error') throw new ApiError('query', typeof body.error === 'string' ? body.error : 'the query failed');
  const data = body.data;
  if (body.status !== 'success' || !isObj(data)) throw new ApiError('answer', 'the answer is not a Prometheus API answer');
  const warnings = [...(Array.isArray(body.warnings) ? body.warnings : []), ...(Array.isArray(body.infos) ? body.infos : [])].filter((w): w is string => typeof w === 'string');
  const kind = data.resultType;
  const result = data.result;
  if (kind === 'scalar' || kind === 'string') {
    const s = Array.isArray(result) ? result : [];
    const at = Math.round(Number(s[0]) * 1000);
    if (kind === 'string') return { kind, series: [], text: typeof s[1] === 'string' ? s[1] : '', warnings };
    return { kind, series: [{ labels: {}, value: promNumber(s[1]), ...(Number.isFinite(at) ? { at } : {}) }], warnings };
  }
  if (kind !== 'vector' && kind !== 'matrix') throw new ApiError('answer', `unknown result type ${String(kind)}`);
  const series: PromSeries[] = [];
  for (const r of Array.isArray(result) ? result : []) {
    if (!isObj(r)) continue;
    const labels = labelsOf(r.metric);
    if (kind === 'vector') {
      const s = sample(r.value ?? r.histogram);
      if (s) series.push({ labels, value: s[1], at: s[0] });
      continue;
    }
    const raw = [...(Array.isArray(r.values) ? r.values : []), ...(Array.isArray(r.histograms) ? r.histograms : [])];
    const points = raw.map(sample).filter((p): p is [number, number] => !!p);
    if (Array.isArray(r.histograms) && Array.isArray(r.values)) points.sort((a, b) => a[0] - b[0]);
    const last = points.at(-1);
    series.push({ labels, points, ...(last ? { value: last[1], at: last[0] } : {}) });
  }
  return { kind, series, warnings };
}

/** Steps a range query takes, in seconds: round ones, so query front-ends (Thanos, Mimir) can cache them. */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10_800, 21_600, 43_200, 86_400];

/** The step for `windowMs` in about `points` points (Prometheus allows 11,000 a series). */
export function stepFor(windowMs: number, points = 240): number {
  const raw = windowMs / 1000 / Math.max(10, points);
  return STEPS.find((s) => s >= raw) ?? Math.ceil(raw / 86_400) * 86_400;
}

/** The server's own query timeout, a little under ours, so it gives up (and frees its CPU) before we do. */
const serverTimeout = (timeoutMs: number | undefined) => (timeoutMs && timeoutMs >= 2000 ? `${Math.floor(timeoutMs / 1000) - 1}s` : undefined);

const secs = (ms: number) => (ms / 1000).toFixed(3);

export interface QueryOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetch?: Fetch;
}

async function post(conn: Conn, path: string, params: Record<string, string | undefined>, o: QueryOptions): Promise<PromResult> {
  let a;
  try {
    a = await call(conn, path, { method: 'POST', params, maxBytes: MAX_BYTES, ...(o.signal ? { signal: o.signal } : {}) }, o.fetch);
  } catch (err) {
    // A failed query says why in its body: `bad_data: parse error at char 5…`.
    if (err instanceof ApiError && err.problem === 'query') throw new ApiError('query', err.message.replace(/^invalid parameter "query":\s*/, ''), err.status);
    throw err;
  }
  let body: unknown;
  try {
    body = JSON.parse(a.body.toString('utf8'));
  } catch {
    throw new ApiError('answer', 'the server did not answer JSON: is this the address of Prometheus (or VictoriaMetrics, Thanos, Mimir)?');
  }
  return parseResult(body);
}

/** The query's value now (or at `time`). */
export function instant(conn: Conn, query: string, o: QueryOptions & { time?: number } = {}): Promise<PromResult> {
  return post(conn, '/api/v1/query', { query, time: o.time !== undefined ? secs(o.time) : undefined, timeout: serverTimeout(o.timeoutMs) }, o);
}

/** The query over the last `windowMs` up to `end`, a point every `step` seconds; `end` is rounded down to the step. */
export function range(conn: Conn, query: string, o: QueryOptions & { end: number; windowMs: number; step?: number }): Promise<PromResult> {
  const step = o.step ?? stepFor(o.windowMs);
  const end = Math.floor(o.end / (step * 1000)) * step * 1000;
  return post(conn, '/api/v1/query_range', { query, start: secs(end - o.windowMs), end: secs(end), step: String(step), timeout: serverTimeout(o.timeoutMs) }, o);
}

/* Naming series ------------------------------------------------------------------------------ */

/** The labels whose values differ between the series: what tells them apart. */
export function varyingLabels(all: readonly Record<string, string>[]): string[] {
  if (all.length < 2) return [];
  const keys = new Set(all.flatMap((l) => Object.keys(l)));
  return [...keys].filter((k) => new Set(all.map((l) => l[k] ?? '')).size > 1).sort((a, b) => (a === '__name__' ? -1 : b === '__name__' ? 1 : 0));
}

/**
 * A name for each series: the legend template with `{{label}}` filled in
 * (Grafana's legend format), else the values of the labels that tell them
 * apart (`web-1 · 5xx`), else the metric's name.
 */
export function seriesNames(all: readonly Record<string, string>[], template: string): string[] {
  if (template.trim()) return all.map((l) => template.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_, k: string) => l[k] ?? '').trim());
  const vary = varyingLabels(all);
  return all.map((l) => (vary.length ? vary.map((k) => l[k] ?? '').filter(Boolean).join(' · ') : (l.__name__ ?? '')));
}
