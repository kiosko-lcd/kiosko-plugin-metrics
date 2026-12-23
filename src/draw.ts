/** Drawing shared by the widgets: fitted text, messages, curves and lights, all sized from the box. */
import type { Graphics, RenderContext } from '@kiosko/sdk';
import type { Tone } from './format.ts';

export type Ctx = RenderContext<any, any>;
export type Box = { x: number; y: number; w: number; h: number };

/** The smallest text drawn, in px of the box: readable on a panel across the room. */
export const MIN_PX = 11;

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Chinese lines need the height of the panel's legible minimum, which Kiosko paints small CJK text at. */
export const lineHeight = (ctx: Pick<Ctx, 'locale'>, size: number) => Math.round(/^zh/i.test(ctx.locale) ? Math.max(size * 1.45, 21) : size * 1.4);

/** Paints inside the box only, whatever happens. */
export function clipped(g: Graphics, box: Box, paint: () => void): void {
  g.save();
  g.beginPath();
  g.rect(box.x, box.y, box.w, box.h);
  g.clip();
  try {
    paint();
  } finally {
    g.restore();
  }
}

/** The colour of a tone in the theme; `base` when there is none. */
export function toneColor(ctx: Pick<Ctx, 'theme'>, tone: Tone | undefined, base?: string): string {
  const c = ctx.theme.colors;
  if (tone === undefined) return base ?? c.ink;
  return tone === 'dim' ? c.inkDim : c[tone];
}

/** The largest size, up to `font.size`, at which `text` fits in `maxW`: one measure and a rule of three, then a check. */
export function fitText(ctx: Pick<Ctx, 'kit'>, g: Graphics, text: string, maxW: number, font: { size: number; family: string }, min = MIN_PX): number {
  const w = ctx.kit.measureTracked(g, text, { ...font, size: 100 });
  let size = w > 0 ? Math.min(font.size, Math.floor((100 * maxW) / w)) : font.size;
  while (size > min && ctx.kit.measureTracked(g, text, { ...font, size }) > maxW) size--;
  return Math.max(min, size);
}

/** `color` with `alpha`, for fills under curves (themes give `#rrggbb`). */
export function alpha(ctx: Pick<Ctx, 'kit'>, color: string, a: number): string {
  return /^#[0-9a-f]{6}$/i.test(color) ? ctx.kit.css(ctx.kit.hex(color), a) : color;
}

/**
 * A message in the box: a line in `color` (dim by default), and under it
 * the detail in small monospace, wrapped, as far as it fits.
 */
export function drawMessage(g: Graphics, ctx: Ctx, title: string, o: { detail?: string; color?: string; box?: Box } = {}): void {
  const box = o.box ?? ctx.box;
  const { kit, theme } = ctx;
  // As big as reads well, smaller when the words need more lines than fit.
  let size = clamp(Math.round(Math.min(box.h * 0.2, box.w / 12)), MIN_PX, 28);
  let titleLines: string[] = [];
  for (;; size--) {
    const lines = Math.max(1, Math.min(4, Math.floor((box.h * (o.detail ? 0.6 : 1)) / lineHeight(ctx, size))));
    titleLines = kit.wrapLines(g, title, box.w, lines, { size, family: theme.fonts.sans });
    if (size <= MIN_PX || !titleLines.at(-1)?.endsWith('…')) break;
  }
  const font = { size, family: theme.fonts.sans, color: o.color ?? theme.colors.inkDim };
  const dsize = clamp(Math.round(size * 0.66), MIN_PX, 18);
  const dfont = { size: dsize, family: theme.fonts.mono, color: theme.colors.inkFaint };
  const lh = lineHeight(ctx, size);
  const dlh = lineHeight(ctx, dsize);
  const room = Math.floor((box.h - titleLines.length * lh) / dlh);
  const detail = o.detail && room > 0 ? kit.wrapLines(g, o.detail, box.w, Math.min(4, room), dfont) : [];
  const blockH = titleLines.length * lh + detail.length * dlh;
  let y = box.y + Math.max(0, (box.h - blockH) / 2) + size * 0.95;
  for (const l of titleLines) {
    kit.drawTracked(g, l, box.x, y, font);
    y += lh;
  }
  // From the title's baselines to the detail's.
  y += dsize * 0.95 - size * 0.95;
  for (const l of detail) {
    kit.drawTracked(g, l, box.x, y, dfont);
    y += dlh;
  }
}

export interface CurveStyle {
  color: string;
  /** Fill under the line. */
  fill?: boolean;
  /** The range the curve is drawn against; by default its own. */
  lo?: number;
  hi?: number;
  /** Line width; by default from the box. */
  width?: number;
  /** A dot on the last point. */
  dot?: boolean;
  dash?: number[];
}

/** The range of points (and of extra values: threshold lines), widened when flat. */
export function rangeOf(series: readonly (readonly [number, number])[][], extra: number[] = []): { lo: number; hi: number } {
  let lo = Infinity, hi = -Infinity;
  for (const s of series) for (const [, v] of s) if (Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  for (const v of extra) if (Number.isFinite(v)) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
  if (!Number.isFinite(lo)) return { lo: 0, hi: 1 };
  if (hi === lo) {
    const pad = Math.abs(hi) * 0.1 || 1;
    return { lo: lo - pad, hi: hi + pad };
  }
  return { lo, hi };
}

/**
 * A line of `points` in `b`, from `t0` to `t1` (epoch ms) and between `lo`
 * and `hi`. Gaps (NaN, missing steps) break the line instead of joining
 * across them.
 */
export function drawCurve(g: Graphics, ctx: Pick<Ctx, 'kit'>, points: readonly (readonly [number, number])[], b: Box, t0: number, t1: number, s: CurveStyle): void {
  const pts = points.filter(([, v]) => Number.isFinite(v));
  if (!pts.length || b.w < 4 || b.h < 4) return;
  const { lo, hi } = s.lo !== undefined && s.hi !== undefined ? { lo: s.lo, hi: s.hi } : rangeOf([pts]);
  const lw = s.width ?? Math.max(1.5, Math.min(3, b.h / 28));
  const span = t1 - t0 || 1;
  const x = (t: number) => b.x + ((t - t0) / span) * b.w;
  const y = (v: number) => b.y + lw / 2 + (1 - (clamp(v, lo, hi) - lo) / (hi - lo || 1)) * (b.h - lw);
  // A step bigger than twice the usual is a gap.
  const steps = pts.slice(1).map((p, i) => p[0] - pts[i]![0]).sort((a, z) => a - z);
  const usual = steps[Math.floor(steps.length / 2)] ?? span;
  const runs: (readonly [number, number])[][] = [];
  let run: (readonly [number, number])[] = [];
  for (const p of pts) {
    const prev = run.at(-1);
    if (prev && p[0] - prev[0] > usual * 2.5) {
      runs.push(run);
      run = [];
    }
    run.push(p);
  }
  runs.push(run);
  g.save();
  for (const r of runs) {
    if (s.fill && r.length > 1) {
      g.beginPath();
      g.moveTo(x(r[0]![0]), b.y + b.h);
      for (const [t, v] of r) g.lineTo(x(t), y(v));
      g.lineTo(x(r.at(-1)![0]), b.y + b.h);
      g.closePath();
      g.fillStyle = alpha(ctx, s.color, 0.16);
      g.fill();
    }
    g.beginPath();
    r.forEach(([t, v], i) => (i ? g.lineTo(x(t), y(v)) : g.moveTo(x(t), y(v))));
    if (r.length === 1) g.lineTo(x(r[0]![0]) + 0.5, y(r[0]![1]));
    g.strokeStyle = s.color;
    g.lineWidth = lw;
    g.setLineDash(s.dash ?? []);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.stroke();
  }
  if (s.dot) {
    const [lt, lv] = pts.at(-1)!;
    g.fillStyle = s.color;
    g.beginPath();
    g.arc(x(lt), y(lv), lw * 1.5, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
}

/** A dashed horizontal line at `v`, for a threshold on a chart. */
export function drawLevel(g: Graphics, b: Box, lo: number, hi: number, v: number, color: string): void {
  if (v < lo || v > hi) return;
  const y = Math.round(b.y + (1 - (v - lo) / (hi - lo || 1)) * b.h) + 0.5;
  g.save();
  g.strokeStyle = color;
  g.globalAlpha = 0.7;
  g.lineWidth = 1;
  g.setLineDash([4, 4]);
  g.beginPath();
  g.moveTo(b.x, y);
  g.lineTo(b.x + b.w, y);
  g.stroke();
  g.restore();
}

/**
 * A light: a disc in `color` with a soft halo when it is lit (not the calm
 * green). On e-ink, where every tone is black: a ring when calm, a ring
 * with a dot for amber, a full disc for red.
 */
export function drawLight(g: Graphics, ctx: Pick<Ctx, 'kit' | 'theme'>, cx: number, cy: number, r: number, color: string, glow: boolean, tone?: Tone): void {
  g.save();
  if (isInk(ctx)) {
    g.strokeStyle = g.fillStyle = ctx.theme.colors.ink;
    g.lineWidth = Math.max(1.5, r * 0.22);
    g.beginPath();
    g.arc(cx, cy, r - g.lineWidth / 2, 0, Math.PI * 2);
    if (tone === 'alert') g.fill();
    else g.stroke();
    if (tone === 'warn') {
      g.beginPath();
      g.arc(cx, cy, r * 0.4, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
    return;
  }
  if (glow) {
    g.fillStyle = alpha(ctx, color, 0.22);
    g.beginPath();
    g.arc(cx, cy, r * 1.45, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = color;
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fill();
  g.restore();
}

/**
 * Series colours after the first (which takes the theme's accent): apart
 * from each other, and none of them the red, amber or green a threshold
 * paints. `SERIES_ON_LIGHT` are the same hues, darker, for light themes.
 */
export const SERIES_COLORS = ['#a78bfa', '#2dd4bf', '#f472b6', '#38bdf8', '#e879f9', '#94a3b8', '#818cf8', '#22d3ee'];
export const SERIES_ON_LIGHT = ['#7c3aed', '#0f766e', '#be185d', '#0369a1', '#a21caf', '#475569', '#4338ca', '#0e7490'];

/** On e-ink (the `ink` themes) there is only black: series are told apart by their dashes. */
export const isInk = (ctx: Pick<Ctx, 'theme'>) => ctx.theme.id.startsWith('ink');

/** Whether a colour is dark. The SDK's `isDarkTheme` says the same from Kiosko 0.2.21; this works with older ones too. */
export const darkColour = (c: string): boolean => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  const n = m ? parseInt(m[1]!, 16) : 0;
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) < 128;
};

/** The colour of series `i`. */
export function seriesColor(ctx: Pick<Ctx, 'theme'>, i: number): string {
  if (isInk(ctx)) return ctx.theme.colors.ink;
  if (i === 0) return ctx.theme.colors.accent;
  const set = darkColour(ctx.theme.colors.surface) ? SERIES_COLORS : SERIES_ON_LIGHT;
  return set[(i - 1) % set.length]!;
}

/** The dashes of series `i` on e-ink; solid elsewhere. */
export const seriesDash = (ctx: Pick<Ctx, 'theme'>, i: number): number[] => (isInk(ctx) && i > 0 ? [[6, 4], [2, 3], [8, 3, 2, 3]][(i - 1) % 3]! : []);
