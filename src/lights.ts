/**
 * `metrics/lights`: a traffic light per series of a PromQL query, green
 * unless a threshold says amber or red: targets up or down, error ratios
 * per service, queues per consumer. One series is one big light.
 */
import { defineWidget, drawMore, listLayout, listOptions, t, type Graphics } from '@kiosko/sdk';
import { demoLights } from './demo.ts';
import { clamp, clipped, drawLight, drawMessage, fitText, lineHeight, MIN_PX, toneColor, type Box, type Ctx } from './draw.ts';
import { formatParts, formatValue, toneFor, toneRank, type Threshold, type Tone } from './format.ts';
import { L } from './i18n.ts';
import { drawQueryState, formatOptions, intervalWhile, legendField, queryEmpty, queryField, runQuery, staleFooter, type QueryData, type QuerySeries } from './query.ts';
import { PROMETHEUS } from './sources.ts';

/** Series a lights tile keeps: more than any panel shows, counted in "+N more". */
const MAX_LIGHTS = 60;

export const lightsOptions = t.object({
  query: queryField('up{job="api"}'),
  legend: legendField(),
  label: t.string({
    placeholder: 'Checkout',
    label: L('Label', 'Etiqueta', 'Beschriftung', '标签', '標籤'),
    help: L('The name of a single light, when the query returns one series.', 'El nombre de una luz sola, cuando la consulta devuelve una serie.', 'Der Name eines einzelnen Lichts, wenn die Abfrage eine Reihe liefert.', '查询只返回一个序列时，这盏灯的名称。', '查詢只傳回一個序列時，這盞燈的名稱。'),
  }),
  ...formatOptions({ thresholds: [{ when: '= 0', tone: 'alert' }] }),
  showValues: t.boolean({ default: true, label: L('Show the values', 'Mostrar los valores', 'Werte zeigen', '显示数值', '顯示數值') }),
  hideOk: t.boolean({
    default: false,
    label: L('Hide the green ones', 'Ocultar las verdes', 'Grüne ausblenden', '隐藏绿灯', '隱藏綠燈'),
    help: L('For many series: only what needs a look.', 'Para muchas series: solo lo que hay que mirar.', 'Für viele Reihen: nur, was Aufmerksamkeit braucht.', '序列很多时：只显示需要关注的。', '序列很多時：只顯示需要關注的。'),
  }),
  ...listOptions(),
});

type LightsOpts = typeof lightsOptions.default;

/** A light's tone: the first threshold that holds, else green. */
export const lightTone = (s: Pick<QuerySeries, 'value'>, rules: readonly Threshold[]): Tone => (s.value === undefined ? 'dim' : (toneFor(s.value, rules) ?? 'ok'));

const visibleOf = (d: QueryData, o: Pick<LightsOpts, 'thresholds' | 'hideOk'>) => (o.hideOk ? d.series.filter((s) => lightTone(s, o.thresholds) !== 'ok') : d.series);

const ALL_GREEN = L('All green', 'Todo en verde', 'Alles grün', '全部正常', '全部正常');

function paintOne(g: Graphics, ctx: Ctx, d: QueryData, s: QuerySeries, box: Box): void {
  const { kit, theme } = ctx;
  const o = ctx.options as LightsOpts;
  const c = theme.colors;
  const tone = lightTone(s, o.thresholds);
  const color = d.stale ? c.inkFaint : toneColor(ctx, tone);
  const r = Math.max(6, Math.round(Math.min(box.h * 0.36, box.w * 0.18)));
  drawLight(g, ctx, box.x + r * 1.2, box.y + box.h / 2, r, color, !d.stale && tone !== 'ok' && tone !== 'dim', tone);
  const x = box.x + r * 2.4 + Math.round(r * 0.5);
  const w = box.x + box.w - x;
  if (w < 30) return;
  const name = o.label.trim() || s.name;
  const value = o.showValues ? formatParts(s.value, { decimals: o.decimals, prefix: o.prefix, unit: o.unit, scale: o.scale, locale: ctx.locale }) : undefined;
  const valueText = value ? (value.unit ? `${value.number}${value.tight ? '' : ' '}${value.unit}` : value.number) : '';
  const nameSize = clamp(Math.round(box.h * 0.16), MIN_PX, 30);
  const vf = { size: 100, family: theme.fonts.monoBold };
  const vsize = valueText ? fitText(ctx, g, valueText, w, { size: clamp(Math.round(box.h * (name ? 0.38 : 0.5)), MIN_PX, 120), family: vf.family }) : 0;
  const lines = [name ? lineHeight(ctx, nameSize) : 0, vsize ? vsize * 1.15 : 0];
  const blockH = lines[0]! + lines[1]!;
  let y = box.y + Math.max(0, (box.h - blockH) / 2);
  if (name) {
    const nf = { size: nameSize, family: theme.fonts.sans, color: c.inkDim };
    kit.drawTracked(g, kit.truncate(g, name, w, nf), x, y + nameSize * 0.95, nf);
    y += lines[0]!;
  }
  if (vsize) kit.drawTracked(g, valueText, x, y + vsize * 0.9, { size: vsize, family: vf.family, color: d.stale ? c.inkDim : tone === 'ok' ? c.ink : color });
}

function paintMany(g: Graphics, ctx: Ctx, d: QueryData, list: QuerySeries[], box: Box): void {
  const { kit, theme } = ctx;
  const o = ctx.options as LightsOpts;
  const c = theme.colors;
  const spec = { sizes: { 'one-line': { min: 22, max: 46 } }, minRows: 2 } as const;
  let plan = listLayout(box, list.length, o, spec);
  // When not all fit, the ones that need a look go first, so none of them is left out.
  const items = plan.hidden > 0 ? [...list].sort((a, b) => toneRank(lightTone(b, o.thresholds)) - toneRank(lightTone(a, o.thresholds))) : list;
  plan = listLayout(box, items.length, o, spec);
  // Rows as tall as the list allows, letters no wider than the tile does.
  const ts = Math.min(plan.textSize, Math.max(MIN_PX, Math.round(box.w / 11)));
  plan.rows.forEach((row, i) => {
    const s = items[i]!;
    const tone = lightTone(s, o.thresholds);
    const color = d.stale ? c.inkFaint : toneColor(ctx, tone);
    const r = Math.max(4, Math.round(Math.min(plan.rowH * 0.3, ts * 0.55)));
    const cy = row.y + plan.rowH / 2;
    drawLight(g, ctx, row.x + r, cy, r, color, false, tone);
    const base = cy + ts * 0.36;
    const x = row.x + r * 2 + Math.round(ts * 0.5);
    const value = o.showValues ? formatValue(s.value, { decimals: o.decimals, prefix: o.prefix, unit: o.unit, scale: o.scale, locale: ctx.locale }) : '';
    const vf = { size: ts, family: theme.fonts.monoBold, color: d.stale ? c.inkDim : tone === 'ok' ? c.ink : color };
    // The name says which light it is: the value gives way when there is no room for both.
    const vw0 = value ? kit.measureTracked(g, value, vf) : 0;
    const vw = value && row.x + row.w - vw0 - ts * 0.6 - x >= row.w * 0.4 ? vw0 : 0;
    if (vw) kit.drawTracked(g, value, row.x + row.w, base, { ...vf, align: 'right' });
    const nf = { size: ts, family: theme.fonts.sans, color: c.ink };
    kit.drawTracked(g, kit.truncate(g, s.name || '—', Math.max(1, row.x + row.w - vw - ts * 0.6 - x), nf), x, base, nf);
  });
  drawMore(g, ctx, plan, { indent: Math.round(ts * 1.6) });
}

function paint(g: Graphics, ctx: Ctx, d: QueryData): void {
  const o = ctx.options as LightsOpts;
  const box = staleFooter(g, ctx, d);
  const list = visibleOf(d, o);
  if (!list.length) return drawMessage(g, ctx, ctx.t(ALL_GREEN), { box, color: ctx.theme.colors.ok });
  if (list.length === 1 && d.total === 1) return paintOne(g, ctx, d, list[0]!, box);
  paintMany(g, ctx, d, list, box);
}

export const lights = defineWidget({
  id: 'lights',
  name: L('Traffic lights', 'Semáforo', 'Ampel', '红绿灯', '紅綠燈'),
  description: L(
    'A light per series of a PromQL query, green unless your thresholds say amber or red: targets up or down, error ratio per service, a queue per consumer. With many, the ones that need a look go first.',
    'Una luz por serie de una consulta PromQL, verde salvo que tus umbrales digan ámbar o rojo: destinos arriba o caídos, ratio de errores por servicio, una cola por consumidor. Si hay muchas, primero las que hay que mirar.',
    'Ein Licht pro Reihe einer PromQL-Abfrage, grün, außer deine Schwellen sagen gelb oder rot: Ziele erreichbar oder nicht, Fehlerquote pro Dienst, eine Warteschlange pro Consumer. Bei vielen zuerst die, die Aufmerksamkeit brauchen.',
    'PromQL 查询的每个序列一盏灯，除非阈值判定为琥珀色或红色，否则为绿色：目标在线与否、各服务错误率、各消费者的队列。数量多时，需要关注的排在前面。',
    'PromQL 查詢的每個序列一盞燈，除非門檻判定為琥珀色或紅色，否則為綠色：目標是否在線、各服務錯誤率、各消費者的佇列。數量多時，需要關注的排在前面。',
  ),
  icon: 'traffic-cone',
  category: 'dev',
  tags: ['prometheus', 'promql', 'metrics', 'monitoring', 'status'],
  size: { min: { w: 120, h: 60 }, preferred: { w: 320, h: 220 } },
  sources: [PROMETHEUS],
  options: lightsOptions,
  intervalMs: 30_000,
  timeoutMs: 30_000,
  fetch: ({ options, sources, signal, timeoutMs }) => runQuery({ options, sources, signal, timeoutMs }, { instant: true, windowMs: 0, maxSeries: MAX_LIGHTS, legend: options.legend }),
  intervalOf: ({ data }) => intervalWhile(data),
  redraw: ({ data }) => (data?.stale ? 'minute' : 'never'),
  urgent: ({ data, options }) => data?.state === 'ok' && data.series.some((s) => lightTone(s, options.thresholds) === 'alert'),
  empty: ({ data, options }) => queryEmpty(data) || (data?.state === 'ok' && options.hideOk && !visibleOf(data, options).length),
  render(g, ctx) {
    const d = ctx.data as QueryData | undefined;
    if (drawQueryState(g, ctx, d)) return;
    clipped(g, ctx.box, () => paint(g, ctx, d!));
  },
  demo: ({ now, locale }) => demoLights(now, locale),
});
