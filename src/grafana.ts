/**
 * A Grafana panel as a picture, through Grafana's render API
 * (`/render/d-solo/<uid>/<slug>?panelId=…&width=…&height=…`), which needs
 * Grafana's image renderer (the `grafana-image-renderer` plugin or its
 * service). The panel is named by its link, as Grafana's Share → Link gives
 * it: the dashboard, the panel, its variables and time range come from it;
 * the host in it is not used, the request always goes to the source's
 * Grafana with its token.
 */
import { ApiError, call, hostOf, type Conn, type Fetch } from './http.ts';

/** Most a picture may weigh. */
export const MAX_BYTES = 8 * 1024 * 1024;

export interface PanelRef {
  uid: string;
  slug: string;
  /** `2`, or `panel-2` as Grafana 11 and later write it. */
  panelId: string;
  orgId?: string;
  from?: string;
  to?: string;
  /** `var-…` of the link, as they are. */
  vars: [string, string][];
}

/**
 * The panel a link names: `https://grafana/d/<uid>/<slug>?orgId=1&viewPanel=2`,
 * a solo panel (`/d-solo/…?panelId=2`), an embed's iframe address, or the
 * short form `<uid>/<panel>`. Undefined when it names no panel.
 */
export function parsePanelLink(link: string): PanelRef | undefined {
  const raw = link.trim().replace(/^<iframe[^>]*\bsrc="([^"]+)".*$/is, '$1').replace(/&amp;/g, '&');
  if (!raw) return undefined;
  const short = /^([A-Za-z0-9_-]{1,64})\/(?:panel-)?(\d{1,9})$/.exec(raw);
  if (short) return { uid: short[1]!, slug: '_', panelId: short[2]!, vars: [] };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://host/${raw.replace(/^\/+/, '')}`);
  } catch {
    return undefined;
  }
  const m = /\/d(?:-solo)?\/([A-Za-z0-9_-]{1,64})(?:\/([^/?#]*))?/.exec(u.pathname);
  if (!m) return undefined;
  const q = u.searchParams;
  const panel = q.get('viewPanel') ?? q.get('panelId') ?? q.get('editPanel');
  if (!panel || !/^(panel-)?\d{1,9}$/.test(panel)) return undefined;
  const vars = [...q.entries()].filter(([k]) => k.startsWith('var-'));
  return {
    uid: m[1]!,
    slug: m[2] || '_',
    panelId: panel,
    ...(q.get('orgId') ? { orgId: q.get('orgId')! } : {}),
    ...(q.get('from') ? { from: q.get('from')! } : {}),
    ...(q.get('to') ? { to: q.get('to')! } : {}),
    vars,
  };
}

export interface RenderSize {
  /** In CSS pixels: the panel's layout. */
  width: number;
  height: number;
  /** Device pixels per CSS pixel: the picture is `width * scale` × `height * scale`, the text that much bigger. 1 if missing. */
  scale?: number;
}

export interface RenderOptions extends RenderSize {
  theme: 'dark' | 'light';
  /** `now-1h` … `now` instead of the link's range; 0 keeps the link's (or the dashboard's). */
  historyMs: number;
  /** The machine's time zone, so the axis says the panel's local time. */
  tz?: string;
}

/** `3600000` → `now-1h`; minutes, hours or days, the largest that is whole. */
export function relative(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m % 1440 === 0 ? `now-${m / 1440}d` : m % 60 === 0 ? `now-${m / 60}h` : `now-${m}m`;
}

/** The path and query of the render API for a panel (under the Grafana's address). */
export function renderPath(ref: PanelRef, o: RenderOptions): string {
  const q = new URLSearchParams();
  if (ref.orgId) q.set('orgId', ref.orgId);
  q.set('panelId', ref.panelId);
  q.set('width', String(Math.round(o.width)));
  q.set('height', String(Math.round(o.height)));
  if (o.scale !== undefined && o.scale !== 1) q.set('scale', String(Math.round(o.scale * 100) / 100));
  q.set('theme', o.theme);
  // Without Grafana's «Powered by» badge, which covers the title of a small panel.
  q.set('hideLogo', 'true');
  if (o.historyMs > 0) {
    q.set('from', relative(o.historyMs));
    q.set('to', 'now');
  } else {
    if (ref.from) q.set('from', ref.from);
    if (ref.to) q.set('to', ref.to);
  }
  if (o.tz) q.set('tz', o.tz);
  for (const [k, v] of ref.vars) q.append(k, v);
  return `/render/d-solo/${encodeURIComponent(ref.uid)}/${encodeURIComponent(ref.slug)}?${q.toString()}`;
}

/** The PNG of a panel. Grafana answers a missing or wrong token by sending to its login page. */
export async function renderPanel(conn: Conn, ref: PanelRef, o: RenderOptions & { signal?: AbortSignal; fetch?: Fetch }): Promise<Buffer> {
  const a = await call(conn, renderPath(ref, o), { maxBytes: MAX_BYTES, accept: 'image/png', redirect: 'manual', ...(o.signal ? { signal: o.signal } : {}) }, o.fetch);
  if (!/^image\//i.test(a.type)) {
    const text = a.body.subarray(0, 2000).toString('utf8');
    if (/login/i.test(text)) throw new ApiError('auth', `${hostOf(conn)} asked to log in: check the token`);
    throw new ApiError('answer', `${hostOf(conn)} did not answer a picture: is its image renderer installed?`);
  }
  return a.body;
}
