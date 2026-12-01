/** `metrics/stat`: one PromQL value, big, coloured by thresholds, with a curve of the last hour under it. */
import { defineWidget, t, type Graphics } from '@kiosko/sdk';
import { demoStat } from './demo.ts';
import { clamp, clipped, drawCurve, fitText, lineHeight, MIN_PX, toneColor, type Ctx } from './draw.ts';
import { formatParts, toNumber, toneFor, type Tone } from './format.ts';
import { L } from './i18n.ts';
import { drawQueryState, formatOptions, intervalWhile, queryEmpty, queryField, runQuery, staleFooter, type FormatOpts, type QueryData } from './query.ts';
import { PROMETHEUS } from './sources.ts';

const HOUR = 3_600_000;

export const statOptions = t.object({
  query: queryField('histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))'),
  label: t.string({
    placeholder: 'p99 latency',
    label: L('Label', 'Etiqueta', 'Beschriftung', '标签', '標籤'),
    help: L('A few words above the value. The tile\'s title works too.', 'Unas palabras encima del valor. También vale el título de la tesela.', 'Ein paar Worte über dem Wert. Der Titel der Kachel geht auch.', '数值上方的几个字。也可以用格子的标题。', '數值上方的幾個字。也可以用方格的標題。'),
  }),
  ...formatOptions(),
  historyMs: t.duration({
    default: HOUR,
    min: 0,
    max: 7 * 24 * HOUR,
    label: L('Curve of the last', 'Curva de las últimas', 'Kurve der letzten', '曲线时长', '曲線時長'),
    help: L('0: no curve, only the value. A longer curve asks more of the server.', '0: sin curva, solo el valor. Una curva más larga le pide más al servidor.', '0: keine Kurve, nur der Wert. Eine längere Kurve verlangt dem Server mehr ab.', '0：不显示曲线，只显示数值。曲线越长，服务器负担越大。', '0：不顯示曲線，只顯示數值。曲線越長，伺服器負擔越大。'),
  }),
});

type StatOpts = typeof statOptions.default;

export const toneOfStat = (d: QueryData | undefined, o: Pick<FormatOpts, 'thresholds'>): Tone | undefined => {
  const v = d?.state === 'ok' ? d.series[0]?.value : undefined;
  return v === undefined ? undefined : toneFor(v, o.thresholds);
};

function paint(g: Graphics, ctx: Ctx, d: QueryData): void {
  const { kit, theme } = ctx;
  const o = ctx.options as StatOpts;
  const c = theme.colors;
  const box = staleFooter(g, ctx, d);
  const s = d.series[0]!;
  const tone = s.value === undefined ? undefined : toneFor(s.value, o.thresholds);
  const color = d.stale ? c.inkDim : toneColor(ctx, tone);
  const label = [o.label.trim() || (d.total > 1 ? s.name : ''), d.total > 1 ? `1/${d.total}` : ''].filter(Boolean).join(' · ');
  const labelSize = label ? fitText(ctx, g, label, box.w, { size: clamp(Math.round(box.h * 0.13), MIN_PX, 26), family: theme.fonts.sansBold }) : 0;
  const top = box.y + (labelSize ? lineHeight(ctx, labelSize) : 0);
  if (labelSize) {
    const lf = { size: labelSize, family: theme.fonts.sansBold, color: c.inkDim };
    kit.drawTracked(g, kit.truncate(g, label, box.w, lf), box.x, box.y + labelSize * 0.95, lf);
  }
  const pts = s.points ?? [];
  const curveH = pts.length >= 2 && box.h >= 80 ? Math.round(box.h * 0.3) : 0;
  const room = box.y + box.h - top - (curveH ? curveH + Math.max(4, Math.round(box.h * 0.04)) : 0);
  const parts = formatParts(s.value, { decimals: o.decimals, prefix: o.prefix, unit: o.unit, scale: o.scale, locale: ctx.locale });
  const numeric = toNumber(s.value) !== undefined;
  const nf = { size: 100, family: numeric ? theme.fonts.monoBold : theme.fonts.sansBold };
  const uf = { size: 42, family: theme.fonts.sans };
  // Number and unit fitted together: the unit is 0.42 of the number.
  const gap = parts.unit && !parts.tight ? 12 : parts.unit ? 3 : 0;
  const w100 = kit.measureTracked(g, parts.number, nf) + (parts.unit ? gap + kit.measureTracked(g, parts.unit, uf) : 0);
  let size = Math.floor(Math.min(room * 0.92, 260, w100 > 0 ? (100 * box.w) / w100 : 260));
  size = Math.max(MIN_PX, size);
  const usize = Math.max(MIN_PX, Math.round(size * 0.42));
  const base = top + (room + size * 0.72) / 2;
  const numW = kit.drawTracked(g, parts.number, box.x, base, { ...nf, size, color });
  if (parts.unit) {
    const uw = Math.max(1, box.w - numW - (gap * size) / 100);
    kit.drawTracked(g, kit.truncate(g, parts.unit, uw, { ...uf, size: usize }), box.x + numW + (gap * size) / 100, base, { ...uf, size: usize, color: c.inkDim });
  }
  if (curveH && d.end !== undefined && d.windowMs) {
    drawCurve(g, ctx, pts, { x: box.x, y: box.y + box.h - curveH, w: box.w, h: curveH }, d.end - d.windowMs, d.end, { color: d.stale ? c.inkFaint : tone && tone !== 'ok' ? color : c.accent, fill: true, dot: true });
  }
}

export const stat = defineWidget({
  id: 'stat',
  name: L('Metric', 'Métrica', 'Metrik', '指标', '指標'),
  description: L(
    'Any PromQL query as a big number with its unit, coloured by thresholds, with a curve of the last hour under it: a cluster\'s CPU, p99 latency, errors per minute, a queue\'s depth.',
    'Cualquier consulta PromQL como un número grande con su unidad, con colores según umbrales y una curva de la última hora debajo: la CPU de un clúster, la latencia p99, errores por minuto, la cola de mensajes.',
    'Jede PromQL-Abfrage als große Zahl mit Einheit, gefärbt nach Schwellen, mit einer Kurve der letzten Stunde darunter: CPU eines Clusters, p99-Latenz, Fehler pro Minute, Länge einer Warteschlange.',
    '把任意 PromQL 查询显示为带单位的大数字，按阈值变色，下方附最近一小时的曲线：集群 CPU、p99 延迟、每分钟错误数、消息队列长度。',
    '將任意 PromQL 查詢顯示為帶單位的大數字，依門檻變色，下方附最近一小時的曲線：叢集 CPU、p99 延遲、每分鐘錯誤數、訊息佇列長度。',
  ),
  icon: 'gauge',
  category: 'dev',
  tags: ['prometheus', 'promql', 'metrics', 'monitoring', 'victoriametrics', 'thanos', 'mimir'],
  size: { min: { w: 120, h: 80 }, preferred: { w: 320, h: 200 } },
  sources: [PROMETHEUS],
  options: statOptions,
  intervalMs: 30_000,
  timeoutMs: 30_000,
  fetch: ({ options, sources, signal, timeoutMs }) => runQuery({ options, sources, signal, timeoutMs }, { instant: true, windowMs: options.historyMs, maxSeries: 1, legend: '' }),
  intervalOf: ({ data }) => intervalWhile(data),
  redraw: ({ data }) => (data?.stale ? 'minute' : 'never'),
  urgent: ({ data, options }) => toneOfStat(data, options) === 'alert',
  empty: ({ data }) => queryEmpty(data),
  render(g, ctx) {
    const d = ctx.data as QueryData | undefined;
    if (drawQueryState(g, ctx, d)) return;
    clipped(g, ctx.box, () => paint(g, ctx, d!));
  },
  demo: ({ now, locale }) => demoStat(now, locale),
});

