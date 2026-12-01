/** `metrics/chart`: a PromQL query over the last hour, a line per series, with their latest values. */
import { defineWidget, moreLabel, t, type Graphics } from '@kiosko/sdk';
import { demoChart } from './demo.ts';
import { clamp, clipped, drawCurve, drawLevel, lineHeight, MIN_PX, rangeOf, seriesColor, seriesDash, toneColor, type Box, type Ctx } from './draw.ts';
import { formatValue, thresholdLines, toneFor, toneRank } from './format.ts';
import { L } from './i18n.ts';
import { drawQueryState, formatOptions, intervalWhile, legendField, queryEmpty, queryField, runQuery, staleFooter, type QueryData } from './query.ts';
import { PROMETHEUS } from './sources.ts';

const HOUR = 3_600_000;

export const chartOptions = t.object({
  query: queryField('sum by (instance) (rate(node_cpu_seconds_total{mode!="idle"}[5m]))'),
  legend: legendField(),
  ...formatOptions(),
  historyMs: t.duration({
    default: HOUR,
    min: 5 * 60_000,
    max: 7 * 24 * HOUR,
    label: L('The last', 'Las últimas', 'Die letzten', '时间范围：最近', '時間範圍：最近'),
    help: L('How much the chart covers. A longer one asks more of the server.', 'Cuánto abarca la gráfica. Cuanto más larga, más le pide al servidor.', 'Wie viel das Diagramm zeigt. Je länger, desto mehr verlangt es dem Server ab.', '图表覆盖的时长。越长，服务器负担越大。', '圖表涵蓋的時長。越長，伺服器負擔越大。'),
  }),
  maxSeries: t.integer({
    default: 6,
    min: 1,
    max: 12,
    label: L('Most series', 'Máximo de series', 'Höchstens Reihen', '最多序列数', '最多序列數'),
    help: L('The first ones by name; the rest are counted. Aggregate the query (sum by…) to choose them.', 'Las primeras por nombre; el resto se cuentan. Agrega la consulta (sum by…) para elegirlas.', 'Die ersten nach Name; der Rest wird gezählt. Aggregiere die Abfrage (sum by…), um sie auszuwählen.', '按名称取前几个，其余只计数。可聚合查询（sum by…）来选择。', '依名稱取前幾個，其餘只計數。可彙總查詢（sum by…）來選擇。'),
  }),
  showLegend: t.boolean({ default: true, label: L('Show the names and values', 'Mostrar los nombres y valores', 'Namen und Werte zeigen', '显示名称和数值', '顯示名稱和數值') }),
  showZero: t.boolean({ default: false, label: L('Start the axis at zero', 'Empezar el eje en cero', 'Achse bei null beginnen', '纵轴从零开始', '縱軸從零開始') }),
});

type ChartOpts = typeof chartOptions.default;

/** The worst tone of the series' latest values. */
export function worstTone(d: QueryData | undefined, o: Pick<ChartOpts, 'thresholds'>) {
  if (d?.state !== 'ok') return undefined;
  let worst: ReturnType<typeof toneFor>;
  for (const s of d.series) {
    const tone = s.value === undefined ? undefined : toneFor(s.value, o.thresholds);
    if (toneRank(tone) > toneRank(worst)) worst = tone;
  }
  return worst;
}

function paintLegend(g: Graphics, ctx: Ctx, d: QueryData, b: Box, size: number): void {
  const { kit, theme } = ctx;
  const o = ctx.options as ChartOpts;
  const c = theme.colors;
  const lh = lineHeight(ctx, size);
  const rows = Math.max(1, Math.floor(b.h / lh));
  const more = d.total - d.series.length;
  const shown = d.series.slice(0, more > 0 || d.series.length > rows ? rows - 1 || 1 : rows);
  const sw = Math.round(size * 0.9);
  shown.forEach((s, i) => {
    const y = b.y + i * lh + (lh + size * 0.7) / 2;
    g.save();
    g.strokeStyle = seriesColor(ctx, i);
    g.lineWidth = Math.max(2, size / 6);
    g.setLineDash(seriesDash(ctx, i));
    g.beginPath();
    g.moveTo(b.x, y - size * 0.32);
    g.lineTo(b.x + sw, y - size * 0.32);
    g.stroke();
    g.restore();
    const tone = s.value === undefined ? undefined : toneFor(s.value, o.thresholds);
    const vf = { size, family: theme.fonts.monoBold, color: d.stale ? c.inkDim : toneColor(ctx, tone) };
    const value = formatValue(s.value, { decimals: o.decimals, prefix: o.prefix, unit: o.unit, scale: o.scale, locale: ctx.locale });
    const nx = b.x + sw + size * 0.4;
    // The name says which line it is: the value gives way when there is no room for both.
    const vw0 = kit.measureTracked(g, value, vf);
    const vw = b.x + b.w - vw0 - size * 0.5 - nx >= b.w * 0.35 ? vw0 : 0;
    if (vw) kit.drawTracked(g, value, b.x + b.w, y, { ...vf, align: 'right' });
    const nf = { size, family: theme.fonts.sans, color: c.inkDim };
    kit.drawTracked(g, kit.truncate(g, s.name || '—', Math.max(1, b.x + b.w - vw - size * 0.5 - nx), nf), nx, y, nf);
  });
  const hidden = d.total - shown.length;
  if (hidden > 0) {
    const mf = { size: Math.max(MIN_PX, Math.round(size * 0.85)), family: theme.fonts.sans, color: c.inkFaint };
    kit.drawTracked(g, kit.truncate(g, moreLabel(hidden, ctx.t), b.w, mf), b.x, b.y + shown.length * lh + (lh + mf.size * 0.7) / 2, mf);
  }
}

function paint(g: Graphics, ctx: Ctx, d: QueryData): void {
  const { kit, theme } = ctx;
  const o = ctx.options as ChartOpts;
  const c = theme.colors;
  const box = staleFooter(g, ctx, d);
  const size = clamp(Math.round(Math.min(box.h / 9, box.w / 22)), MIN_PX, 20);
  const lh = lineHeight(ctx, size);
  const legendRows = o.showLegend ? Math.min(d.series.length + (d.total > d.series.length ? 1 : 0), 6) : 0;
  // Wide tiles keep the names on the right; the rest, under the chart.
  const side = o.showLegend && box.w >= 300 && box.w >= box.h * 1.7;
  const legendW = side ? Math.round(clamp(box.w * 0.36, 120, 320)) : 0;
  const under = o.showLegend && !side ? Math.min(legendRows, Math.max(1, Math.floor((box.h * 0.42) / lh))) * lh : 0;
  const chart: Box = { x: box.x, y: box.y, w: box.w - (legendW ? legendW + Math.round(size * 0.8) : 0), h: box.h - (under ? under + Math.round(size * 0.4) : 0) };
  if (legendW) paintLegend(g, ctx, d, { x: box.x + box.w - legendW, y: box.y, w: legendW, h: box.h }, size);
  else if (under) paintLegend(g, ctx, d, { x: box.x, y: box.y + box.h - under, w: box.w, h: under }, size);
  if (chart.h < 24 || chart.w < 40 || d.end === undefined || !d.windowMs) return;
  const t0 = d.end - d.windowMs;
  const pts = d.series.map((s) => s.points ?? []);
  const data = rangeOf(pts, o.showZero ? [0] : []);
  // Threshold lines near the data are drawn (and widen the range a little); far ones would flatten it.
  const span = data.hi - data.lo;
  const levels = thresholdLines(o.thresholds).filter((l) => l.value >= data.lo - span * 0.25 && l.value <= data.hi + span * 0.25);
  const { lo, hi } = rangeOf(pts, [...(o.showZero ? [0] : []), ...levels.map((l) => l.value)]);
  // The range's ends, small, in the chart's corners.
  const af = { size: Math.max(MIN_PX, Math.round(size * 0.8)), family: theme.fonts.mono, color: c.inkFaint };
  const fmt = { decimals: o.decimals, prefix: o.prefix, unit: o.unit, scale: o.scale, locale: ctx.locale };
  const top = { ...chart, y: chart.y + af.size * 1.3, h: chart.h - af.size * 1.3 };
  g.save();
  g.strokeStyle = c.surfaceEdge;
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(top.x, Math.round(top.y + top.h) - 0.5);
  g.lineTo(top.x + top.w, Math.round(top.y + top.h) - 0.5);
  g.stroke();
  g.restore();
  for (const l of levels) drawLevel(g, top, lo, hi, l.value, toneColor(ctx, l.tone));
  // The first series last, on top.
  for (let i = d.series.length - 1; i >= 0; i--) {
    drawCurve(g, ctx, pts[i]!, top, t0, d.end, { color: d.stale ? c.inkFaint : seriesColor(ctx, i), lo, hi, fill: d.series.length === 1, dot: true, dash: seriesDash(ctx, i) });
  }
  kit.drawTracked(g, kit.truncate(g, formatValue(hi, fmt), chart.w, af), chart.x, chart.y + af.size * 0.95, af);
  const span1 = ctx.fmt.duration(d.windowMs, { compact: true });
  kit.drawTracked(g, span1, chart.x + chart.w, chart.y + af.size * 0.95, { ...af, align: 'right' });
}

export const chart = defineWidget({
  id: 'chart',
  name: L('Metric chart', 'Gráfica de métrica', 'Metrik-Diagramm', '指标图表', '指標圖表'),
  description: L(
    'A PromQL query over the last hour: a line per series (a node, a service, a status code), with each one\'s latest value and the thresholds drawn.',
    'Una consulta PromQL durante la última hora: una línea por serie (un nodo, un servicio, un código de estado), con el último valor de cada una y los umbrales dibujados.',
    'Eine PromQL-Abfrage über die letzte Stunde: eine Linie pro Reihe (ein Knoten, ein Dienst, ein Statuscode), mit dem letzten Wert jeder Reihe und den eingezeichneten Schwellen.',
    'PromQL 查询最近一小时的走势：每个序列一条线（一个节点、一个服务、一个状态码），附各自的最新值和阈值线。',
    'PromQL 查詢最近一小時的走勢：每個序列一條線（一個節點、一個服務、一個狀態碼），附各自的最新值與門檻線。',
  ),
  icon: 'chart-line',
  category: 'dev',
  tags: ['prometheus', 'promql', 'metrics', 'monitoring', 'chart'],
  size: { min: { w: 160, h: 100 }, preferred: { w: 480, h: 240 } },
  sources: [PROMETHEUS],
  options: chartOptions,
  intervalMs: 60_000,
  timeoutMs: 45_000,
  fetch: ({ options, sources, signal, timeoutMs }) => runQuery({ options, sources, signal, timeoutMs }, { instant: false, windowMs: options.historyMs, maxSeries: options.maxSeries, legend: options.legend }),
  intervalOf: ({ data }) => intervalWhile(data),
  redraw: ({ data }) => (data?.stale ? 'minute' : 'never'),
  urgent: ({ data, options }) => worstTone(data, options) === 'alert',
  empty: ({ data }) => queryEmpty(data),
  render(g, ctx) {
    const d = ctx.data as QueryData | undefined;
    if (drawQueryState(g, ctx, d)) return;
    clipped(g, ctx.box, () => paint(g, ctx, d!));
  },
  demo: ({ now, locale }) => demoChart(now, locale),
});
