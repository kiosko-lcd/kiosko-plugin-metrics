/**
 * Alertmanager's API v2 (`/api/v2/alerts`): the alerts firing now, with
 * their severity made Kiosko's level, and what full-screen alerts they make.
 *
 * An alert's id is its fingerprint (a hash of its labels): the same while
 * it fires, so "Seen" in Kiosko holds. An alert that stops being returned
 * for a moment (a rule that flaps, an Alertmanager restarting and waiting
 * for Prometheus to send its alerts again, one of a pair of Alertmanagers
 * that has not heard of it yet) is kept a few minutes as `gone`, returned to
 * Kiosko already expired: hidden, but with its id still there, so Kiosko
 * doesn't forget it was seen and doesn't light the panel up again when it
 * comes back.
 */
import type { Alert, AlertLevel } from '@kiosko/sdk';
import { ALERT_LEVELS } from '@kiosko/sdk';
import { callJson, type Conn, type Fetch } from './http.ts';

/** Most an Alertmanager may answer with: thousands of alerts. */
export const MAX_BYTES = 8 * 1024 * 1024;
/** How long an alert that stopped being returned is remembered. */
export const GONE_KEEP_MS = 5 * 60_000;
/** Most alerts kept in the data: a storm of thousands doesn't need to cross to the panel. */
export const MAX_ALERTS = 200;

export type Muted = 'silenced' | 'inhibited' | 'muted';

export interface AmAlert {
  /** Alertmanager's fingerprint. */
  id: string;
  /** The `alertname` label. */
  name: string;
  level: AlertLevel;
  /** The `severity` label as it is (`critical`, `warning`, `page`…), or ''. */
  severity: string;
  /** The `summary` annotation (or `title`, `message`), if it has one. */
  summary?: string;
  /** The `description` annotation, if it has one. */
  description?: string;
  /** What it is about, from its labels: `web-1:9100`, `checkout`, `db-0`. */
  target?: string;
  /** Epoch ms. */
  startsAt: number;
  /** Silenced, inhibited, or muted by a time interval (only there when the source asks for them). */
  muted?: Muted;
  labels: Record<string, string>;
}

/** An alert no longer returned: kept, already expired, so Kiosko remembers it was seen. */
export interface GoneAlert {
  id: string;
  level: AlertLevel;
  title: string;
  /** When it was last returned. */
  lastAt: number;
}

export interface AlertsData {
  at: number;
  alerts: AmAlert[];
  /** How many there were before `MAX_ALERTS`. */
  total: number;
  gone: GoneAlert[];
  /** The source's address is set. */
  configured: boolean;
}

/** `critical` → critical, `warning` → warn, anything else (`info`, `none`, nothing) → info. */
export function levelOf(severity: string | undefined): AlertLevel {
  const s = (severity ?? '').trim().toLowerCase();
  if (s === 'critical') return 'critical';
  if (s === 'warning' || s === 'warn') return 'warn';
  return 'info';
}

export const levelRank = (l: AlertLevel): number => ALERT_LEVELS.indexOf(l);

/** The labels that say what an alert is about, in the order they say it best. */
const TARGETS = ['instance', 'pod', 'service', 'deployment', 'statefulset', 'daemonset', 'job_name', 'persistentvolumeclaim', 'node', 'container', 'job', 'namespace', 'cluster'];

export function targetOf(labels: Record<string, string>): string | undefined {
  for (const k of TARGETS) if (labels[k]) return labels[k];
  return undefined;
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const strings = (x: unknown): Record<string, string> => (isObj(x) ? Object.fromEntries(Object.entries(x).filter((e): e is [string, string] => typeof e[1] === 'string')) : {});
const oneLine = (s: string | undefined) => s?.replace(/\s+/g, ' ').trim() || undefined;

/** The alerts of an answer of `/api/v2/alerts`, highest level first, then the newest. */
export function parseAlerts(body: unknown, now: number): AmAlert[] {
  if (!Array.isArray(body)) return [];
  const out: AmAlert[] = [];
  for (const a of body) {
    if (!isObj(a) || typeof a.fingerprint !== 'string') continue;
    const labels = strings(a.labels);
    const notes = strings(a.annotations);
    const status = isObj(a.status) ? a.status : {};
    // The API leaves resolved alerts out; its clock, not ours, says when one ends.
    if (status.state === 'resolved') continue;
    const by = (k: string) => Array.isArray(status[k]) && (status[k] as unknown[]).length > 0;
    const muted: Muted | undefined = by('silencedBy') ? 'silenced' : by('inhibitedBy') ? 'inhibited' : by('mutedBy') ? 'muted' : undefined;
    const starts = Date.parse(String(a.startsAt ?? ''));
    const summary = oneLine(notes.summary ?? notes.title ?? notes.message);
    const description = oneLine(notes.description);
    const target = targetOf(labels);
    out.push({
      id: a.fingerprint,
      name: labels.alertname ?? 'alert',
      level: levelOf(labels.severity),
      severity: labels.severity ?? '',
      ...(summary ? { summary } : {}),
      ...(description && description !== summary ? { description } : {}),
      ...(target ? { target } : {}),
      startsAt: Number.isFinite(starts) ? starts : now,
      ...(muted ? { muted } : {}),
      labels,
    });
  }
  return out.sort((x, y) => levelRank(y.level) - levelRank(x.level) || y.startsAt - x.startsAt || x.id.localeCompare(y.id));
}

export interface ReadOptions {
  /** Alertmanager matchers, sent as its `filter`: `team="shop"`, `severity=~"critical|warning"`. */
  matchers: string[];
  /** Also the silenced and inhibited ones. */
  includeSilenced: boolean;
  signal?: AbortSignal;
  fetch?: Fetch;
}

/** The alerts firing now on the Alertmanager of `conn`. */
export async function readAlerts(conn: Conn, o: ReadOptions, now: number): Promise<AmAlert[]> {
  const matchers = o.matchers.map((m) => m.trim()).filter(Boolean);
  const body = await callJson(
    conn,
    '/api/v2/alerts',
    {
      params: { active: 'true', silenced: String(o.includeSilenced), inhibited: String(o.includeSilenced), unprocessed: 'true', filter: matchers },
      maxBytes: MAX_BYTES,
      ...(o.signal ? { signal: o.signal } : {}),
    },
    o.fetch,
  );
  const alerts = parseAlerts(body, now);
  // Muted by a time interval comes whatever `silenced` says.
  return o.includeSilenced ? alerts : alerts.filter((a) => !a.muted);
}

/** What one alert says on the panel: its summary, else its name. */
export const titleOf = (a: Pick<AmAlert, 'summary' | 'name'>): string => a.summary ?? a.name;

/**
 * The alerts of this read, with the ones that stopped being returned in
 * the last `GONE_KEEP_MS` (from `memory`, which this updates: one per
 * profile, kept by the source).
 */
export function remember(memory: Map<string, GoneAlert>, alerts: readonly AmAlert[], now: number): GoneAlert[] {
  // A silenced or inhibited alert is gone from the panel as if it had stopped firing.
  const firing = alerts.filter((a) => !a.muted);
  for (const a of firing) memory.set(a.id, { id: a.id, level: a.level, title: titleOf(a), lastAt: now });
  const here = new Set(firing.map((a) => a.id));
  const gone: GoneAlert[] = [];
  for (const [id, g] of memory) {
    if (here.has(id)) continue;
    if (now - g.lastAt > GONE_KEEP_MS) memory.delete(id);
    else gone.push(g);
  }
  return gone;
}

/** Which levels go full screen. */
export const FULL_SCREEN = ['critical', 'warn', 'info', 'off'] as const;
export type FullScreen = (typeof FULL_SCREEN)[number];

const ICON: Record<AlertLevel, string> = { critical: 'siren', warn: 'triangle-alert', info: 'bell' };
const DAY = 86_400_000;

/**
 * The full-screen alerts of the data: the firing ones from `from` up (never
 * the silenced or inhibited), and the gone ones expired, so Kiosko keeps
 * their "Seen".
 */
export function fullScreenAlerts(data: AlertsData | undefined, from: FullScreen, now: number): Alert[] {
  if (!data || from === 'off') return [];
  const min = levelRank(from);
  const out: Alert[] = [];
  for (const a of data.alerts) {
    if (a.muted || levelRank(a.level) < min) continue;
    const title = titleOf(a);
    const text = [a.summary ? a.name : undefined, a.target].filter(Boolean).join(' · ');
    out.push({
      id: a.id,
      level: a.level,
      title,
      ...(text ? { text } : {}),
      ...(a.description ? { detail: a.description } : {}),
      source: 'Alertmanager',
      icon: ICON[a.level],
      // Said each time: an alert that comes back must not keep the expiry it had while gone.
      expiresAt: now + DAY,
    });
  }
  for (const g of data.gone) {
    if (levelRank(g.level) < min) continue;
    out.push({ id: g.id, level: g.level, title: g.title, source: 'Alertmanager', icon: ICON[g.level], expiresAt: g.lastAt });
  }
  return out;
}
