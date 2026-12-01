/**
 * What the three query widgets share: the PromQL query and its format
 * among their options, the `fetch` that asks it to the profile's
 * Prometheus, and what a tile says while there is nothing to show.
 */
import { t, type FetchContext, type Graphics, type Localized } from '@kiosko/sdk';
import { SCALES, TONES, type Scale, type Threshold, type Tone } from './format.ts';
import { connection, failureOf, hostOf, type Failure, type Fetch, type Problem } from './http.ts';
import { L } from './i18n.ts';
import { instant, range, seriesNames, type PromResult } from './prom.ts';
import { PROMETHEUS, type ServerData } from './sources.ts';
import { drawMessage, lineHeight, MIN_PX, type Box, type Ctx } from './draw.ts';

/* Options ---------------------------------------------------------------------------------- */

export const queryField = (placeholder: string) =>
  t.string({
    multiline: true,
    placeholder,
    label: L('PromQL query', 'Consulta PromQL', 'PromQL-Abfrage', 'PromQL 查询', 'PromQL 查詢'),
    help: L(
      'Asked to the Prometheus of the widget\'s profile at every refresh. An expensive one: give the tile a longer refresh interval.',
      'Se pregunta al Prometheus del perfil del widget en cada refresco. Si es cara, dale a la tesela un intervalo de refresco más largo.',
      'Wird bei jeder Aktualisierung an den Prometheus des Widget-Profils gestellt. Ist sie teuer, gib der Kachel ein längeres Aktualisierungsintervall.',
      '每次刷新时发送给小组件所选配置的 Prometheus。开销大的查询请给格子设置更长的刷新间隔。',
      '每次重新整理時傳送給小工具所選設定檔的 Prometheus。耗時的查詢請為方格設定較長的重新整理間隔。',
    ),
  });

const TONE_LABELS: Record<Tone, Localized> = {
  ok: L('Green (fine)', 'Verde (bien)', 'Grün (gut)', '绿色（正常）', '綠色（正常）'),
  info: L('Blue (note)', 'Azul (aviso)', 'Blau (Hinweis)', '蓝色（提示）', '藍色（提示）'),
  warn: L('Amber (watch)', 'Ámbar (ojo)', 'Bernstein (aufpassen)', '琥珀色（注意）', '琥珀色（注意）'),
  alert: L('Red (needs you)', 'Rojo (te necesita)', 'Rot (braucht dich)', '红色（需要处理）', '紅色（需要處理）'),
  accent: L('Accent', 'Acento', 'Akzent', '强调色', '強調色'),
  dim: L('Dim', 'Tenue', 'Gedämpft', '暗淡', '淡色'),
};

const SCALE_LABELS: Record<Scale, Localized> = {
  none: L('As it comes', 'Tal cual', 'Wie geliefert', '原样', '原樣'),
  ratio: L('Ratio as % (0.42 → 42%)', 'Proporción en % (0,42 → 42 %)', 'Anteil in % (0,42 → 42 %)', '比例转为 %（0.42 → 42%）', '比例轉為 %（0.42 → 42%）'),
  bytes: L('Bytes (KiB, MiB, GiB…)', 'Bytes (KiB, MiB, GiB…)', 'Bytes (KiB, MiB, GiB…)', '字节（KiB、MiB、GiB…）', '位元組（KiB、MiB、GiB…）'),
  seconds: L('Seconds (ms, s, min, h…)', 'Segundos (ms, s, min, h…)', 'Sekunden (ms, s, min, h…)', '秒（ms、s、min、h…）', '秒（ms、s、min、h…）'),
  short: L('Big numbers (k, M, G…)', 'Números grandes (k, M, G…)', 'Große Zahlen (k, M, G…)', '大数（k、M、G…）', '大數（k、M、G…）'),
};

/** How the value is written and coloured, as in Kiosko's JSON widget, with a scale for Prometheus' base units. */
export const formatOptions = (o: { thresholds?: Threshold[] } = {}) => ({
  scale: t.enum(SCALES, {
    label: L('Scale', 'Escala', 'Skala', '换算', '換算'),
    help: L(
      'Prometheus counts in base units: seconds, bytes, ratios. The unit below is written after the scale\'s (MiB + /s → MiB/s).',
      'Prometheus cuenta en unidades base: segundos, bytes, proporciones. La unidad de abajo va detrás de la de la escala (MiB + /s → MiB/s).',
      'Prometheus zählt in Basiseinheiten: Sekunden, Bytes, Anteile. Die Einheit unten folgt der der Skala (MiB + /s → MiB/s).',
      'Prometheus 使用基本单位：秒、字节、比例。下方的单位写在换算单位之后（MiB + /s → MiB/s）。',
      'Prometheus 使用基本單位：秒、位元組、比例。下方的單位寫在換算單位之後（MiB + /s → MiB/s）。',
    ),
    labels: SCALE_LABELS,
  }),
  unit: t.string({ placeholder: 'req/s', label: L('Unit', 'Unidad', 'Einheit', '单位', '單位') }),
  prefix: t.string({ placeholder: '$', advanced: true, label: L('Before the value', 'Antes del valor', 'Vor dem Wert', '数值前缀', '數值前綴') }),
  decimals: t.integer({
    default: -1,
    min: -1,
    max: 6,
    label: L('Decimals', 'Decimales', 'Nachkommastellen', '小数位数', '小數位數'),
    help: L('-1: automatic, fewer as the number grows.', '-1: automático, menos cuanto mayor es el número.', '-1: automatisch, weniger, je größer die Zahl.', '-1：自动，数值越大位数越少。', '-1：自動，數值越大位數越少。'),
  }),
  thresholds: t.list(
    t.object({
      when: t.string({ placeholder: '>= 0.9', label: L('When', 'Cuando', 'Wenn', '条件', '條件') }),
      tone: t.enum(TONES, { default: 'warn', label: L('Colour', 'Color', 'Farbe', '颜色', '顏色'), labels: TONE_LABELS }),
    }),
    {
      max: 8,
      ...(o.thresholds ? { default: o.thresholds } : {}),
      label: L('Colours by value', 'Colores según el valor', 'Farben nach Wert', '按数值变色', '依數值變色'),
      help: L(
        'The first that holds wins: >= 0.9, > 30, < 1, = 0, != 1, or a bare number (meaning >=). Compared with the value as the query returns it, before the scale (0.25 for 25%, 0.5 for 500 ms).',
        'Gana la primera que se cumple: >= 0.9, > 30, < 1, = 0, != 1, o un número solo (es >=). Se compara con el valor tal como lo devuelve la consulta, antes de la escala (0.25 para 25 %, 0.5 para 500 ms).',
        'Die erste zutreffende gilt: >= 0.9, > 30, < 1, = 0, != 1 oder eine bloße Zahl (bedeutet >=). Verglichen wird der Wert, wie die Abfrage ihn liefert, vor der Skala (0.25 für 25 %, 0.5 für 500 ms).',
        '第一个成立的条件生效：>= 0.9、> 30、< 1、= 0、!= 1，或单独一个数字（表示 >=）。比较的是查询返回的原始值，换算之前（25% 写 0.25，500 ms 写 0.5）。',
        '第一個成立的條件生效：>= 0.9、> 30、< 1、= 0、!= 1，或單獨一個數字（表示 >=）。比較的是查詢傳回的原始值，換算之前（25% 寫 0.25，500 ms 寫 0.5）。',
      ),
    },
  ),
});

export const legendField = () =>
  t.string({
    placeholder: '{{instance}}',
    label: L('Series names', 'Nombres de las series', 'Namen der Reihen', '序列名称', '序列名稱'),
    help: L(
      'Labels in double braces, as Grafana\'s legend: {{instance}}, {{job}} · {{code}}. Empty: the labels that tell the series apart.',
      'Etiquetas entre dobles llaves, como la leyenda de Grafana: {{instance}}, {{job}} · {{code}}. Vacío: las etiquetas que distinguen las series.',
      'Labels in doppelten geschweiften Klammern, wie Grafanas Legende: {{instance}}, {{job}} · {{code}}. Leer: die Labels, die die Reihen unterscheiden.',
      '用双大括号写标签，与 Grafana 的图例相同：{{instance}}、{{job}} · {{code}}。留空：区分各序列的标签。',
      '用雙大括號寫標籤，與 Grafana 的圖例相同：{{instance}}、{{job}} · {{code}}。留空：區分各序列的標籤。',
    ),
  });

export type FormatOpts = { scale: Scale; unit: string; prefix: string; decimals: number; thresholds: Threshold[] };

/* Data ------------------------------------------------------------------------------------- */

export interface QuerySeries {
  name: string;
  /** The latest value (an instant query's, or a range's last point). */
  value?: number;
  /** `[epoch ms, value]` of the range asked. */
  points?: [number, number][];
}

export type QueryState = 'ok' | 'error' | 'waiting' | 'setup' | 'noquery';

export interface QueryData {
  state: QueryState;
  at: number;
  kind?: PromResult['kind'];
  series: QuerySeries[];
  /** Series in the answer, before the widget's cap. */
  total: number;
  /** A string result's text. */
  text?: string;
  warnings?: string[];
  error?: Failure;
  /** `series` are from the last answer that came (at `at`); `error` says why there is no newer one. */
  stale?: boolean;
  /** The range the points cover: from `end - windowMs` to `end`. */
  windowMs?: number;
  end?: number;
  /** The server, for messages: `prometheus:9090`. */
  host?: string;
}

export interface Want {
  /** Ask the value now (an instant query). */
  instant: boolean;
  /** Ask the last `windowMs` too (a range query); 0: no. */
  windowMs: number;
  /** Most series kept. */
  maxSeries: number;
  legend: string;
}

const labelsKey = (l: Record<string, string>) => JSON.stringify(Object.entries(l).sort(([a], [b]) => (a < b ? -1 : 1)));
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Instant and range answers made one list of named series, in name order, capped. */
export function mergeSeries(now: PromResult | undefined, over: PromResult | undefined, want: Pick<Want, 'maxSeries' | 'legend'>): { series: QuerySeries[]; total: number } {
  const base = now ?? over;
  if (!base) return { series: [], total: 0 };
  const names = seriesNames(base.series.map((s) => s.labels), want.legend);
  const byLabels = new Map((over?.series ?? []).map((s) => [labelsKey(s.labels), s]));
  const all = base.series.map((s, i) => {
    // The range's points of the same series (one series each: the same one, whatever its labels say).
    const r = !now ? s : (byLabels.get(labelsKey(s.labels)) ?? (base.series.length === 1 && over?.series.length === 1 ? over.series[0] : undefined));
    return { name: names[i] ?? '', ...(s.value !== undefined ? { value: s.value } : {}), ...(r?.points ? { points: r.points } : {}) };
  });
  all.sort((a, b) => collator.compare(a.name, b.name));
  return { series: all.slice(0, Math.max(1, want.maxSeries)), total: all.length };
}

/** The last answer of each query, to keep painting it (dimmed) while the server can't be reached. */
const lastGood = new Map<string, QueryData>();
const MAX_KEPT = 200;

export interface QueryCtx {
  options: { query: string };
  sources: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * The fetch of a query widget: asks the query to the Prometheus of the
 * widget's profile and returns plain data, a failure included (a tile
 * must say "wrong token" or "error in the query", which Kiosko doesn't
 * paint for a fetch that throws).
 */
export async function runQuery(ctx: QueryCtx, want: Want, now = Date.now(), doFetch?: Fetch): Promise<QueryData> {
  const src = ctx.sources[PROMETHEUS] as ServerData | undefined;
  const empty = { at: now, series: [], total: 0 };
  if (!src) return { state: 'waiting', ...empty };
  if (!src.configured) return { state: 'setup', ...empty };
  const query = ctx.options.query.trim();
  if (!query) return { state: 'noquery', ...empty };
  const conn = connection(src.conn);
  if (!conn) return { state: 'waiting', ...empty };
  const key = JSON.stringify([src.conn, conn.base, query, want]);
  const common = { ...(ctx.signal ? { signal: ctx.signal } : {}), ...(ctx.timeoutMs ? { timeoutMs: ctx.timeoutMs } : {}), ...(doFetch ? { fetch: doFetch } : {}) };
  try {
    const [a, b] = await Promise.all([
      want.instant ? instant(conn, query, { ...common, time: now }) : undefined,
      want.windowMs > 0 ? range(conn, query, { ...common, end: now, windowMs: want.windowMs }) : undefined,
    ]);
    const { series, total } = mergeSeries(a, b, want);
    const warnings = [...new Set([...(a?.warnings ?? []), ...(b?.warnings ?? [])])].slice(0, 3);
    const kind = (a ?? b)?.kind;
    const out: QueryData = {
      state: 'ok',
      at: now,
      ...(kind ? { kind } : {}),
      series,
      total,
      ...((a ?? b)?.text !== undefined ? { text: (a ?? b)!.text! } : {}),
      ...(warnings.length ? { warnings } : {}),
      ...(want.windowMs > 0 ? { windowMs: want.windowMs, end: now } : {}),
      host: hostOf(conn),
    };
    lastGood.delete(key);
    lastGood.set(key, out);
    while (lastGood.size > MAX_KEPT) lastGood.delete(lastGood.keys().next().value!);
    return out;
  } catch (err) {
    const error = failureOf(err);
    const last = lastGood.get(key);
    // A wrong query or token is not shown over an old answer: it must be fixed, not waited for.
    if (last && !['query', 'auth', 'notfound', 'answer'].includes(error.problem)) return { ...last, state: 'error', error, stale: true };
    return { state: 'error', ...empty, error, host: hostOf(conn) };
  }
}

/** The fetch's interval while there is nothing to show yet: soon, so a tile doesn't wait a minute for its source. */
export function intervalWhile(data: QueryData | undefined): number | undefined {
  if (!data || data.state === 'waiting') return 5_000;
  if (data.state === 'setup') return 15_000;
  return undefined;
}

export type QueryFetch = FetchContext<{ query: string }>;

/* Messages --------------------------------------------------------------------------------- */

const PROBLEMS: Record<Problem, Localized> = {
  network: L("Can't reach the server", 'No se llega al servidor', 'Server nicht erreichbar', '无法连接服务器', '無法連線到伺服器'),
  timeout: L('The query took too long', 'La consulta ha tardado demasiado', 'Die Abfrage dauerte zu lange', '查询超时', '查詢逾時'),
  auth: L('The server refused the credentials', 'El servidor rechaza las credenciales', 'Der Server lehnt die Zugangsdaten ab', '服务器拒绝了凭据', '伺服器拒絕了憑證'),
  notfound: L('Nothing at that address', 'No hay nada en esa dirección', 'Unter dieser Adresse ist nichts', '该地址没有内容', '該位址沒有內容'),
  query: L('Error in the query', 'Error en la consulta', 'Fehler in der Abfrage', '查询有误', '查詢有誤'),
  server: L('The server failed', 'Ha fallado el servidor', 'Der Server ist gescheitert', '服务器出错', '伺服器出錯'),
  toobig: L('Too many series: aggregate the query', 'Demasiadas series: agrega la consulta', 'Zu viele Reihen: Abfrage aggregieren', '序列太多：请聚合查询', '序列太多：請彙總查詢'),
  answer: L('Not a Prometheus answer', 'No es una respuesta de Prometheus', 'Keine Prometheus-Antwort', '不是 Prometheus 的响应', '不是 Prometheus 的回應'),
};

export const problemText = (ctx: Pick<Ctx, 't'>, p: Problem) => ctx.t(PROBLEMS[p]);

export const SETUP = L(
  'Set the Prometheus address in Settings → Data sources',
  'Pon la dirección de Prometheus en Ajustes → Fuentes de datos',
  'Prometheus-Adresse unter Einstellungen → Datenquellen eintragen',
  '请在“设置 → 数据源”中填写 Prometheus 地址',
  '請在「設定 → 資料來源」中填寫 Prometheus 位址',
);
export const WAITING = L('Waiting for Prometheus…', 'Esperando a Prometheus…', 'Warte auf Prometheus…', '正在等待 Prometheus…', '正在等待 Prometheus…');
export const NO_QUERY = L('Write a PromQL query in the widget\'s options', 'Escribe una consulta PromQL en las opciones del widget', 'Schreib eine PromQL-Abfrage in die Optionen des Widgets', '请在小组件选项中填写 PromQL 查询', '請在小工具選項中填寫 PromQL 查詢');
export const NO_DATA = L('No data', 'Sin datos', 'Keine Daten', '无数据', '沒有資料');
export const NO_DATA_HINT = L('The query returns no series right now', 'La consulta no devuelve ninguna serie ahora mismo', 'Die Abfrage liefert gerade keine Reihe', '查询当前没有返回任何序列', '查詢目前沒有傳回任何序列');

/**
 * Paints what a query tile says when it has no series to show: setup,
 * waiting, no query, an error, no data. True when it painted (the widget
 * then stops), false when there are series to draw.
 */
export function drawQueryState(g: Graphics, ctx: Ctx, d: QueryData | undefined): boolean {
  const c = ctx.theme.colors;
  if (!d || d.state === 'waiting') return drawMessage(g, ctx, ctx.t(WAITING)), true;
  if (d.state === 'setup') return drawMessage(g, ctx, ctx.t(SETUP)), true;
  if (d.state === 'noquery') return drawMessage(g, ctx, ctx.t(NO_QUERY)), true;
  if (d.state === 'error' && !d.stale) return drawMessage(g, ctx, problemText(ctx, d.error?.problem ?? 'server'), { detail: d.error?.detail ?? '', color: c.warn }), true;
  if (d.kind === 'string') return drawMessage(g, ctx, d.text ?? '', { color: c.ink }), true;
  if (!d.series.length) return drawMessage(g, ctx, ctx.t(NO_DATA), { detail: ctx.t(NO_DATA_HINT) }), true;
  return false;
}

/** Nothing to show: not set up, no query, or no series (an error is shown, not passed over). */
export const queryEmpty = (d: QueryData | undefined): boolean => !!d && (d.state === 'setup' || d.state === 'noquery' || (d.state === 'ok' && !d.series.length && d.kind !== 'string'));

/**
 * While the server can't be reached, the last answer is painted with a
 * line under it saying so and how old it is: this paints the line and
 * returns the box left above it (the whole box when all is well).
 */
export function staleFooter(g: Graphics, ctx: Ctx, d: QueryData): Box {
  const { box, kit, theme } = ctx;
  if (!d.stale || !d.error) return box;
  const size = Math.max(MIN_PX, Math.min(16, Math.round(box.h / 9)));
  const lh = lineHeight(ctx, size);
  if (box.h < lh * 3) return box;
  const font = { size, family: theme.fonts.sans, color: theme.colors.warn };
  const text = `${problemText(ctx, d.error.problem)} · ${ctx.fmt.ago(d.at)}`;
  kit.drawTracked(g, kit.truncate(g, text, box.w, font), box.x, box.y + box.h - (lh - size) / 2 - size * 0.2, font);
  return { ...box, h: box.h - lh };
}
