/** `metrics/alerts`: the alerts firing on an Alertmanager, critical first: what, where and for how long. */
import { defineWidget, drawEmpty, drawMore, listLayout, listOptions, matchFilter, t, type Graphics } from '@kiosko/sdk';
import { titleOf, type AlertsData, type AmAlert } from './alertmanager.ts';
import { demoAlerts } from './demo.ts';
import { clipped, drawMessage, lineHeight, MIN_PX, type Box, type Ctx } from './draw.ts';
import { L } from './i18n.ts';
import { ALERTMANAGER } from './sources.ts';

/** Older than this, the list says when it was read. */
const STALE_MS = 5 * 60_000;

export const alertsOptions = t.object({
  alerts: t.filter({
    label: L('Alert names', 'Nombres de alerta', 'Alarmnamen', '警报名称', '警報名稱'),
    choices: { source: ALERTMANAGER, list: 'alertnames' },
  }),
  ...listOptions({ layouts: ['one-line', 'detailed'] }),
});

type AlertsOpts = typeof alertsOptions.default;

export const dataOf = (sources: Record<string, unknown>) => sources[ALERTMANAGER] as AlertsData | undefined;

export const shownAlerts = (d: AlertsData | undefined, o: Pick<AlertsOpts, 'alerts'>): AmAlert[] => (d?.alerts ?? []).filter((a) => matchFilter([a.name, titleOf(a)], o.alerts));

const NOT_SET = L(
  'Set the Alertmanager address in Settings → Data sources',
  'Pon la dirección de Alertmanager en Ajustes → Fuentes de datos',
  'Alertmanager-Adresse unter Einstellungen → Datenquellen eintragen',
  '请在“设置 → 数据源”中填写 Alertmanager 地址',
  '請在「設定 → 資料來源」中填寫 Alertmanager 位址',
);
const WAITING = L('Waiting for Alertmanager…', 'Esperando a Alertmanager…', 'Warte auf Alertmanager…', '正在等待 Alertmanager…', '正在等待 Alertmanager…');
const NONE = L('No alerts firing', 'Ninguna alerta activa', 'Keine Alarme aktiv', '没有正在触发的警报', '沒有正在觸發的警報');
const READ = L('Read {ago}', 'Leído {ago}', 'Gelesen {ago}', '读取于{ago}', '讀取於{ago}');
const MUTED = {
  silenced: L('silenced', 'silenciada', 'stumm', '已静默', '已靜音'),
  inhibited: L('inhibited', 'inhibida', 'unterdrückt', '已抑制', '已抑制'),
  muted: L('muted for now', 'en silencio por horario', 'zeitweise stumm', '按时段静音', '依時段靜音'),
};

/**
 * The bar of an alert's level: red, amber or blue, faint when silenced. On
 * e-ink, where they are all black, by its fill: solid, in pieces, an outline.
 */
function drawBar(g: Graphics, ctx: Ctx, a: AmAlert, b: Box): void {
  const c = ctx.theme.colors;
  if (!ctx.theme.id.startsWith('ink')) {
    g.fillStyle = a.muted ? c.inkFaint : a.level === 'critical' ? c.alert : a.level === 'warn' ? c.warn : c.info;
    g.fillRect(b.x, b.y, b.w, b.h);
    return;
  }
  g.fillStyle = g.strokeStyle = c.ink;
  if (a.level === 'critical' && !a.muted) g.fillRect(b.x, b.y, b.w, b.h);
  else if (a.level === 'warn' && !a.muted) for (let i = 0; i < 3; i++) g.fillRect(b.x, b.y + (b.h * i) / 3, b.w, b.h / 3 - Math.max(2, b.h / 12));
  else {
    g.lineWidth = 1;
    g.strokeRect(b.x + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
  }
}

function paint(g: Graphics, ctx: Ctx, d: AlertsData, list: AmAlert[]): void {
  const { kit, theme, now } = ctx;
  const o = ctx.options as AlertsOpts;
  const c = theme.colors;
  let box: Box = ctx.box;
  // A list read long ago says so under it: Alertmanager may be out of reach.
  if (now - d.at > STALE_MS) {
    const size = Math.max(MIN_PX, Math.min(16, Math.round(box.h / 9)));
    const lh = lineHeight(ctx, size);
    if (box.h >= lh * 3) {
      const font = { size, family: theme.fonts.sans, color: c.warn };
      kit.drawTracked(g, kit.truncate(g, ctx.t(READ).replace('{ago}', ctx.fmt.ago(d.at)), box.w, font), box.x, box.y + box.h - (lh - size) / 2 - size * 0.2, font);
      box = { ...box, h: box.h - lh };
    }
  }
  if (!list.length) return drawEmpty(g, { ...ctx, box }, ctx.t(NONE));
  const plan = listLayout(box, list.length, o, {
    sizes: { 'one-line': { min: 22, max: 44 }, detailed: { min: 40, max: 80 } },
    auto: (b, n) => (b.h / n >= 46 ? 'detailed' : 'one-line'),
  });
  // Rows as tall as the list allows, letters no wider than the tile does.
  const ts = Math.min(plan.textSize, Math.max(MIN_PX, Math.round(box.w / 12)));
  const ds = Math.max(MIN_PX, Math.min(plan.detailSize ?? ts, Math.round(ts * 0.8)));
  const bar = Math.max(3, Math.round(ts * 0.22));
  plan.rows.forEach((row, i) => {
    const a = list[i]!;
    const detailed = plan.layout === 'detailed';
    const pad = Math.round(plan.rowH * 0.14);
    drawBar(g, ctx, a, { x: row.x, y: row.y + pad, w: bar, h: plan.rowH - pad * 2 });
    const x = row.x + bar + Math.round(ts * 0.55);
    const w = row.x + row.w - x;
    // How long it has been firing, as short as it can be said: "18 min", "3 h".
    const age = ctx.fmt.ago(Math.min(now, a.startsAt), { suffix: false });
    const af = { size: detailed ? ds : Math.max(MIN_PX, Math.round(ts * 0.85)), family: theme.fonts.sans, color: c.inkDim };
    const aw = kit.measureTracked(g, age, af);
    const tf = { size: ts, family: theme.fonts.sansBold, color: a.muted ? c.inkDim : c.ink };
    if (!detailed) {
      const base = row.y + plan.rowH / 2 + ts * 0.36;
      // In a narrow tile the title matters more than its age.
      const withAge = w - aw - ts * 0.6 >= w * 0.55;
      if (withAge) kit.drawTracked(g, age, row.x + row.w, base, { ...af, align: 'right' });
      kit.drawTracked(g, kit.truncate(g, titleOf(a), Math.max(1, withAge ? w - aw - ts * 0.6 : w), tf), x, base, tf);
      return;
    }
    const lh1 = lineHeight(ctx, ts);
    const lh2 = lineHeight(ctx, ds);
    // A tall row in a narrow tile gives the title more lines.
    const title = kit.wrapLines(g, titleOf(a), Math.max(1, w), Math.max(1, Math.min(3, Math.floor((plan.rowH - pad * 2 - lh2) / lh1))), tf);
    const top = row.y + Math.max(0, (plan.rowH - title.length * lh1 - lh2) / 2);
    title.forEach((l, j) => kit.drawTracked(g, l, x, top + j * lh1 + ts * 0.95, tf));
    // What it is about first: rows of one alert name differ in it.
    const sub = [a.muted ? ctx.t(MUTED[a.muted]) : undefined, a.target, a.summary ? a.name : undefined].filter(Boolean).join(' · ');
    const b2 = top + title.length * lh1 + ds * 0.95;
    const sf = { size: ds, family: theme.fonts.sans, color: c.inkDim };
    const withAge = !sub || w - aw - ds * 0.8 >= w * 0.45;
    if (withAge) kit.drawTracked(g, age, row.x + row.w, b2, { ...af, align: 'right' });
    if (sub) kit.drawTracked(g, kit.truncate(g, sub, Math.max(1, withAge ? w - aw - ds * 0.8 : w), sf), x, b2, sf);
  });
  drawMore(g, ctx, plan, { indent: bar + Math.round(ts * 0.55) });
}

export const alertsList = defineWidget({
  id: 'alerts',
  name: L('Alerts', 'Alertas', 'Alarme', '警报', '警報'),
  description: L(
    'The alerts firing on Alertmanager, critical first: what, where and for how long. The critical ones also go full screen (Kiosko 0.2.7 and later), once each.',
    'Las alertas activas de Alertmanager, primero las críticas: qué, dónde y desde hace cuánto. Las críticas además salen a pantalla completa (Kiosko 0.2.7 y posteriores), una vez cada una.',
    'Die feuernden Alarme von Alertmanager, kritische zuerst: was, wo und seit wann. Die kritischen erscheinen außerdem im Vollbild (Kiosko 0.2.7 und neuer), jeder einmal.',
    'Alertmanager 上正在触发的警报，严重的排在前面：什么、在哪、持续多久。严重警报还会全屏提醒（Kiosko 0.2.7 及以上），每条一次。',
    'Alertmanager 上正在觸發的警報，嚴重的排在前面：什麼、在哪、持續多久。嚴重警報還會全螢幕提醒（Kiosko 0.2.7 以上），每則一次。',
  ),
  icon: 'siren',
  category: 'dev',
  tags: ['alertmanager', 'prometheus', 'alerts', 'monitoring', 'on-call'],
  size: { min: { w: 160, h: 60 }, preferred: { w: 480, h: 240 } },
  sources: [ALERTMANAGER],
  options: alertsOptions,
  redraw: 'minute',
  urgent: ({ sources, options }) => shownAlerts(dataOf(sources), options).some((a) => a.level === 'critical' && !a.muted),
  empty: ({ sources, options }) => {
    const d = dataOf(sources);
    return !!d && (!d.configured || !shownAlerts(d, options).length);
  },
  render(g, ctx) {
    const d = dataOf(ctx.sources);
    if (!d) return drawMessage(g, ctx, ctx.t(WAITING));
    if (!d.configured) return drawMessage(g, ctx, ctx.t(NOT_SET));
    clipped(g, ctx.box, () => paint(g, ctx, d, shownAlerts(d, ctx.options as AlertsOpts)));
  },
  demo: ({ now, locale }) => ({ sources: { [ALERTMANAGER]: demoAlerts(now, locale) } }),
});
