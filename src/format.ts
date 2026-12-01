/**
 * How a metric's value is written on the panel (prefix, decimals, unit, and
 * a scale for what Prometheus counts in base units: ratios, bytes, seconds,
 * big numbers) and what colour it takes (thresholds). The approach of
 * Kiosko's JSON widget (core's json-format.ts: a plugin may only import the
 * SDK), with Prometheus' units on top. Pure: the widgets, the tests and the
 * demo use the same functions.
 */

/** The theme's colours a threshold may give a value. */
export const TONES = ['ok', 'info', 'warn', 'alert', 'accent', 'dim'] as const;
export type Tone = (typeof TONES)[number];

/** How the number is scaled before it is written. */
export const SCALES = ['none', 'ratio', 'bytes', 'seconds', 'short'] as const;
export type Scale = (typeof SCALES)[number];

/** A number from a value: numbers, and text that is only a number (`"21.5"`, `" 3 "`). */
export function toNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(v)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export interface ValueFormat {
  /** Digits after the decimal point; -1 = automatic (fewer as the number grows). */
  decimals: number;
  prefix: string;
  /** Written after the number (and after the scale's unit: `MiB` + `/s`). */
  unit: string;
  scale: Scale;
  locale: string;
}

const formats = new Map<string, Intl.NumberFormat>();
function nf(locale: string, min: number, max: number): Intl.NumberFormat {
  const k = `${locale}|${min}|${max}`;
  let f = formats.get(k);
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, { minimumFractionDigits: min, maximumFractionDigits: max });
    } catch {
      f = new Intl.NumberFormat('en', { minimumFractionDigits: min, maximumFractionDigits: max });
    }
    if (formats.size > 200) formats.clear();
    formats.set(k, f);
  }
  return f;
}

/** Automatic decimals: fewer as the number grows (`0.284`, `28.4`, `284`). */
export const autoDecimals = (n: number): number => {
  const a = Math.abs(n);
  return a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : a === 0 ? 0 : 3;
};

/** A number in the user's way of writing numbers, with `decimals` (-1: automatic). */
export function formatNumber(n: number, decimals: number, locale: string): string {
  const d = Math.max(-1, Math.min(6, Math.round(decimals)));
  return d < 0 ? nf(locale, 0, autoDecimals(n)).format(n) : nf(locale, d, d).format(n);
}

const IEC = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB'];
const SHORT = ['', 'k', 'M', 'G', 'T', 'P', 'E'];

/** The number scaled and the unit the scale gives it: `[1.5, 'GiB']`, `[284, 'ms']`, `[42, '%']`. */
export function scaled(n: number, scale: Scale): [number, string] {
  const a = Math.abs(n);
  switch (scale) {
    case 'ratio':
      return [n * 100, '%'];
    case 'bytes': {
      let i = 0;
      let v = n;
      while (Math.abs(v) >= 1024 && i < IEC.length - 1) {
        v /= 1024;
        i++;
      }
      return [v, IEC[i]!];
    }
    case 'seconds':
      if (a === 0) return [0, 's'];
      if (a < 1e-6) return [n * 1e9, 'ns'];
      if (a < 1e-3) return [n * 1e6, 'µs'];
      if (a < 1) return [n * 1e3, 'ms'];
      if (a < 60) return [n, 's'];
      if (a < 3600) return [n / 60, 'min'];
      if (a < 86_400) return [n / 3600, 'h'];
      return [n / 86_400, 'd'];
    case 'short': {
      let i = 0;
      let v = n;
      while (Math.abs(v) >= 1000 && i < SHORT.length - 1) {
        v /= 1000;
        i++;
      }
      return [v, SHORT[i]!];
    }
    default:
      return [n, ''];
  }
}

/** Units written right after the number, with no space: `21°`, `50%`, `1.2k`. The rest get one. */
const TIGHT_UNIT = /^(%|°|′|″|‰|k\b|M\b|G\b|T\b|P\b|E\b)/;

/** A value in two parts, so the unit can be painted smaller: `{ number: '$1,234', unit: 'MiB/s' }`. */
export interface Formatted {
  number: string;
  unit: string;
  /** The unit goes right after the number, without a space. */
  tight: boolean;
}

/**
 * A value as the panel writes it. Not a number (Prometheus' NaN, a 0/0) is
 * `–`, infinities `∞`; nothing at all is `—`.
 */
export function formatParts(v: number | undefined, o: ValueFormat): Formatted {
  if (v === undefined) return { number: '—', unit: '', tight: false };
  if (Number.isNaN(v)) return { number: '–', unit: '', tight: false };
  if (!Number.isFinite(v)) return { number: v > 0 ? '∞' : '−∞', unit: '', tight: false };
  const [n, scaleUnit] = scaled(v, o.scale);
  const own = o.unit.trim();
  // `/s` and the like join the scale's unit: `MiB/s`, `k req/s`.
  const unit = scaleUnit && own ? (/^[/·]/.test(own) ? `${scaleUnit}${own}` : `${scaleUnit} ${own}`) : scaleUnit || own;
  return { number: `${o.prefix}${formatNumber(n, o.decimals, o.locale)}`, unit, tight: TIGHT_UNIT.test(unit) };
}

/** The whole text: `$1,234.50`, `284 ms`, `42%`, `1.5 GiB/s`. */
export function formatValue(v: number | undefined, o: ValueFormat): string {
  const p = formatParts(v, o);
  return p.unit ? `${p.number}${p.tight ? '' : ' '}${p.unit}` : p.number;
}

/** One rule of a threshold list: when it holds, the value takes `tone`. */
export interface Threshold {
  /** `>= 30`, `> 30`, `< 0`, `<= 5`, `= 0`, `!= 1`, or a bare number (`30`, meaning `>= 30`). */
  when: string;
  tone: Tone;
}

const RULE = /^\s*(>=|<=|!=|==|=|>|<)?\s*(.*?)\s*$/s;

/** Whether `v` meets a rule's condition. A rule that compares numbers never holds for something that isn't one. */
export function meets(v: unknown, when: string): boolean {
  const m = RULE.exec(when);
  if (!m) return false;
  const op = m[1] ?? (toNumber(m[2]) !== undefined ? '>=' : '=');
  const rhs = m[2]!;
  if (op === '=' || op === '==' || op === '!=') {
    const n = toNumber(v), r = toNumber(rhs);
    const equal = n !== undefined && r !== undefined ? n === r : String(v ?? '').trim().toLowerCase() === rhs.toLowerCase();
    return op === '!=' ? !equal : equal;
  }
  const n = toNumber(v), r = toNumber(rhs);
  if (n === undefined || r === undefined) return false;
  return op === '>=' ? n >= r : op === '>' ? n > r : op === '<' ? n < r : n <= r;
}

/** The tone of the first rule that holds, in the order given, or undefined. */
export function toneFor(v: unknown, rules: readonly Threshold[]): Tone | undefined {
  for (const r of rules) if (r.when.trim() && meets(v, r.when)) return r.tone;
  return undefined;
}

/** How much a tone asks of the user: alert over warn over the rest. */
export const toneRank = (t: Tone | undefined): number => (t === 'alert' ? 2 : t === 'warn' ? 1 : 0);

/** The numbers of the rules (`>= 0.5` → 0.5), to draw them as lines on a chart. */
export function thresholdLines(rules: readonly Threshold[]): { value: number; tone: Tone }[] {
  const out: { value: number; tone: Tone }[] = [];
  for (const r of rules) {
    const m = RULE.exec(r.when);
    if (!m || m[1] === '=' || m[1] === '==' || m[1] === '!=') continue;
    const n = toNumber(m[2]);
    if (n !== undefined && (r.tone === 'warn' || r.tone === 'alert')) out.push({ value: n, tone: r.tone });
  }
  return out;
}
