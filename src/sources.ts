/**
 * The plugin's three sources, one per kind of server, each with profiles
 * (several Prometheus, Alertmanagers or Grafanas, each with its address
 * and token):
 *
 * - `metrics/prometheus` keeps the connection the query widgets use (see
 *   `keep` in http.ts) and checks now and then that the server answers;
 * - `metrics/alertmanager` reads the alerts firing, for the alerts widget
 *   and for Kiosko's full-screen alerts (with no widget too, if the user
 *   turns on its background switch);
 * - `metrics/grafana` keeps the connection the panel widget renders with.
 */
import { defineSource, t, type Infer } from '@kiosko/sdk';
import { FULL_SCREEN, fullScreenAlerts, readAlerts, remember, MAX_ALERTS, type AlertsData, type GoneAlert } from './alertmanager.ts';
import { demoAlerts } from './demo.ts';
import { callJson, connectionOptions, connOf, failureOf, keep, ApiError, type Conn, type ConnOptions, type Failure, type Fetch } from './http.ts';
import { L } from './i18n.ts';
import { instant } from './prom.ts';

export const PROMETHEUS = 'metrics/prometheus';
export const ALERTMANAGER = 'metrics/alertmanager';
export const GRAFANA = 'metrics/grafana';

/** What a connection source tells the widgets: the handle of its connection, and how the server is. */
export interface ServerData {
  /** For `connection()`: never the address or the token themselves. */
  conn: string;
  /** An address is set. */
  configured: boolean;
  /** The server's version, when it says. */
  version?: string;
  /** Why the last check failed. */
  error?: Failure;
}

/** The connections that have handed their handle to the widgets at least once, by handle, address and credentials. */
const handed = new Set<string>();

/**
 * One read of a connection source: keeps the connection, checks the
 * server. The widgets need the handle even when the server doesn't answer
 * (they ask their own queries and say what is wrong), so a first read that
 * fails still returns it, with the error; a later one throws, so Settings
 * → Data sources shows the failure while the widgets keep the handle they
 * have.
 */
export async function readServer(kind: string, ctx: { options: ConnOptions; profile?: string; signal?: AbortSignal }, check: (conn: Conn, o: { signal?: AbortSignal }) => Promise<{ version?: string }>): Promise<ServerData> {
  const conn = connOf(ctx.options);
  const handle = keep(kind, ctx.profile, conn);
  if (!conn) return { conn: handle, configured: false };
  const key = JSON.stringify([handle, conn]);
  try {
    const info = await check(conn, ctx.signal ? { signal: ctx.signal } : {});
    handed.add(key);
    return { conn: handle, configured: true, ...info };
  } catch (err) {
    if (handed.has(key)) throw err;
    handed.add(key);
    return { conn: handle, configured: true, error: failureOf(err) };
  }
}

/* Prometheus ------------------------------------------------------------------------------- */

export const prometheusOptions = t.object(
  connectionOptions({
    placeholder: 'http://prometheus:9090',
    label: L('Address', 'Dirección', 'Adresse', '地址', '位址'),
    help: L(
      'Of Prometheus, or of anything that answers its API: VictoriaMetrics (http://victoria:8428), Thanos Query, Mimir or Cortex (with their /prometheus path).',
      'De Prometheus, o de cualquier cosa que responda su API: VictoriaMetrics (http://victoria:8428), Thanos Query, Mimir o Cortex (con su ruta /prometheus).',
      'Von Prometheus oder allem, was seine API spricht: VictoriaMetrics (http://victoria:8428), Thanos Query, Mimir oder Cortex (mit ihrem Pfad /prometheus).',
      'Prometheus 的地址，或任何兼容其 API 的服务：VictoriaMetrics（http://victoria:8428）、Thanos Query、Mimir 或 Cortex（加上它们的 /prometheus 路径）。',
      'Prometheus 的位址，或任何相容其 API 的服務：VictoriaMetrics（http://victoria:8428）、Thanos Query、Mimir 或 Cortex（加上它們的 /prometheus 路徑）。',
    ),
    token: L(
      'Sent as Authorization: Bearer, for a server behind a proxy that asks for one (Grafana Cloud, vmauth, an OAuth proxy). Empty: none.',
      'Se envía como Authorization: Bearer, para un servidor tras un proxy que lo pida (Grafana Cloud, vmauth, un proxy OAuth). Vacío: ninguno.',
      'Wird als Authorization: Bearer gesendet, für einen Server hinter einem Proxy, der eines verlangt (Grafana Cloud, vmauth, ein OAuth-Proxy). Leer: keines.',
      '以 Authorization: Bearer 发送，用于需要令牌的代理后面的服务器（Grafana Cloud、vmauth、OAuth 代理）。留空：不发送。',
      '以 Authorization: Bearer 傳送，用於需要權杖的代理後面的伺服器（Grafana Cloud、vmauth、OAuth 代理）。留空：不傳送。',
    ),
    tenant: true,
  }),
);
export type PrometheusOptions = Infer<typeof prometheusOptions>;

/** One check of a Prometheus: its version, or that it answers a query (VictoriaMetrics and others may lack `buildinfo`). */
export async function checkPrometheus(conn: Conn, o: { signal?: AbortSignal; fetch?: Fetch } = {}): Promise<{ version?: string }> {
  try {
    const info = await callJson<{ data?: { version?: unknown } }>(conn, '/api/v1/status/buildinfo', { maxBytes: 64 * 1024, ...(o.signal ? { signal: o.signal } : {}) }, o.fetch);
    const version = info?.data?.version;
    return typeof version === 'string' && version ? { version } : {};
  } catch (err) {
    if (!(err instanceof ApiError) || (err.problem !== 'notfound' && err.problem !== 'answer')) throw err;
  }
  await instant(conn, 'vector(1)', o);
  return {};
}

export const prometheusSource = defineSource({
  id: 'prometheus',
  name: L('Prometheus', 'Prometheus', 'Prometheus', 'Prometheus', 'Prometheus'),
  description: L(
    'A Prometheus (or VictoriaMetrics, Thanos, Mimir, Cortex) the metric widgets ask their queries to. Add a profile for each server.',
    'Un Prometheus (o VictoriaMetrics, Thanos, Mimir, Cortex) al que los widgets de métricas hacen sus consultas. Añade un perfil por servidor.',
    'Ein Prometheus (oder VictoriaMetrics, Thanos, Mimir, Cortex), den die Metrik-Widgets abfragen. Lege für jeden Server ein Profil an.',
    '指标小组件向其发送查询的 Prometheus（或 VictoriaMetrics、Thanos、Mimir、Cortex）。每台服务器添加一个配置。',
    '指標小工具向其傳送查詢的 Prometheus（或 VictoriaMetrics、Thanos、Mimir、Cortex）。每台伺服器新增一個設定檔。',
  ),
  options: prometheusOptions,
  profiles: true,
  intervalMs: 5 * 60_000,
  minIntervalMs: 60_000,
  timeoutMs: 20_000,
  read: (ctx) => readServer('prometheus', ctx, checkPrometheus),
  demo: (): ServerData => ({ conn: 'prometheus:', configured: true, version: '3.16.0' }),
});

/* Alertmanager ----------------------------------------------------------------------------- */

export const alertmanagerOptions = t.object({
  ...connectionOptions({
    placeholder: 'http://alertmanager:9093',
    label: L('Address', 'Dirección', 'Adresse', '地址', '位址'),
    help: L(
      'Of Alertmanager (API v2), or of Mimir\'s or Cortex\'s (with their /alertmanager path).',
      'De Alertmanager (API v2), o el de Mimir o Cortex (con su ruta /alertmanager).',
      'Von Alertmanager (API v2) oder dem von Mimir oder Cortex (mit ihrem Pfad /alertmanager).',
      'Alertmanager（API v2）的地址，或 Mimir、Cortex 的 Alertmanager（加上它们的 /alertmanager 路径）。',
      'Alertmanager（API v2）的位址，或 Mimir、Cortex 的 Alertmanager（加上它們的 /alertmanager 路徑）。',
    ),
    token: L(
      'Sent as Authorization: Bearer, for an Alertmanager behind a proxy that asks for one. Empty: none.',
      'Se envía como Authorization: Bearer, para un Alertmanager tras un proxy que lo pida. Vacío: ninguno.',
      'Wird als Authorization: Bearer gesendet, für einen Alertmanager hinter einem Proxy, der eines verlangt. Leer: keines.',
      '以 Authorization: Bearer 发送，用于需要令牌的代理后面的 Alertmanager。留空：不发送。',
      '以 Authorization: Bearer 傳送，用於需要權杖的代理後面的 Alertmanager。留空：不傳送。',
    ),
    tenant: true,
  }),
  matchers: t.list(t.string({ placeholder: 'team="shop"' }), {
    default: ['alertname!~"Watchdog|InfoInhibitor"'],
    max: 20,
    label: L('Only alerts matching', 'Solo las alertas que cumplan', 'Nur Alarme, die passen auf', '只看匹配的警报', '只看符合的警報'),
    help: L(
      'Alertmanager matchers, all of them must hold: team="shop", severity=~"critical|warning", env!="dev". The default leaves out Watchdog and InfoInhibitor, which always fire. Empty: every alert.',
      'Matchers de Alertmanager, se tienen que cumplir todos: team="shop", severity=~"critical|warning", env!="dev". El de serie quita Watchdog e InfoInhibitor, que siempre están activas. Vacío: todas.',
      'Alertmanager-Matcher, alle müssen zutreffen: team="shop", severity=~"critical|warning", env!="dev". Der vorgegebene lässt Watchdog und InfoInhibitor weg, die immer feuern. Leer: alle Alarme.',
      'Alertmanager 匹配器，须全部满足：team="shop"、severity=~"critical|warning"、env!="dev"。默认排除始终触发的 Watchdog 和 InfoInhibitor。留空：所有警报。',
      'Alertmanager 比對條件，須全部符合：team="shop"、severity=~"critical|warning"、env!="dev"。預設排除一直觸發的 Watchdog 與 InfoInhibitor。留空：所有警報。',
    ),
  }),
  includeSilenced: t.boolean({
    default: false,
    label: L('Include silenced and inhibited alerts', 'Incluir las alertas silenciadas e inhibidas', 'Stummgeschaltete und unterdrückte Alarme einschließen', '包括已静默和被抑制的警报', '包含已靜音和被抑制的警報'),
    help: L('Shown dimmed in the list, never full screen.', 'Se ven atenuadas en la lista, nunca a pantalla completa.', 'Gedimmt in der Liste, nie im Vollbild.', '在列表中淡色显示，从不全屏。', '在清單中淡色顯示，從不全螢幕。'),
  }),
  fullScreen: t.enum(FULL_SCREEN, {
    default: 'critical',
    label: L('Full-screen alerts', 'Avisos a pantalla completa', 'Vollbild-Warnungen', '全屏提醒', '全螢幕提醒'),
    help: L(
      'Which alerts take the panel over (severity critical is red, warning amber, the rest blue). Once seen in Kiosko, an alert stays hidden while it keeps firing.',
      'Qué alertas ocupan el panel (severidad critical en rojo, warning en ámbar, el resto en azul). Una vez vista en Kiosko, sigue oculta mientras siga activa.',
      'Welche Alarme das Panel übernehmen (Schweregrad critical rot, warning gelb, der Rest blau). In Kiosko als gesehen markiert, bleibt ein Alarm verborgen, solange er feuert.',
      '哪些警报占满副屏（severity 为 critical 显示红色，warning 琥珀色，其余蓝色）。在 Kiosko 中标记为已读后，警报持续触发期间不再显示。',
      '哪些警報佔滿面板（severity 為 critical 顯示紅色，warning 琥珀色，其餘藍色）。在 Kiosko 中標記為已讀後，警報持續觸發期間不再顯示。',
    ),
    labels: {
      critical: L('Only critical ones', 'Solo las críticas', 'Nur kritische', '仅严重', '僅嚴重'),
      warn: L('Warnings and critical ones', 'Avisos y críticas', 'Warnungen und kritische', '警告和严重', '警告與嚴重'),
      info: L('All', 'Todas', 'Alle', '全部', '全部'),
      off: L('None', 'Ninguna', 'Keine', '无', '無'),
    },
  }),
});
export type AlertmanagerOptions = Infer<typeof alertmanagerOptions>;

/** Alerts that stopped firing, by profile. */
const memories = new Map<string, Map<string, GoneAlert>>();

export async function readAlertmanager(o: AlertmanagerOptions, ctx: { now: number; profile?: string; signal?: AbortSignal }, fetchImpl?: Fetch): Promise<AlertsData> {
  const conn = connOf(o);
  if (!conn) return { at: ctx.now, alerts: [], total: 0, gone: [], configured: false };
  const alerts = await readAlerts(conn, { matchers: o.matchers, includeSilenced: o.includeSilenced, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(fetchImpl ? { fetch: fetchImpl } : {}) }, ctx.now);
  // Kept by profile and address: another Alertmanager starts with nothing gone.
  const key = `${ctx.profile ?? ''} ${conn.base}`;
  let memory = memories.get(key);
  if (!memory) memories.set(key, (memory = new Map()));
  const gone = remember(memory, alerts, ctx.now);
  return { at: ctx.now, alerts: alerts.slice(0, MAX_ALERTS), total: alerts.length, gone, configured: true };
}

export const alertmanagerSource = defineSource({
  id: 'alertmanager',
  name: L('Alertmanager', 'Alertmanager', 'Alertmanager', 'Alertmanager', 'Alertmanager'),
  description: L(
    'The alerts firing on an Alertmanager, with full-screen alerts for the critical ones. Add a profile for each Alertmanager.',
    'Las alertas activas de un Alertmanager, con avisos a pantalla completa para las críticas. Añade un perfil por Alertmanager.',
    'Die feuernden Alarme eines Alertmanagers, mit Vollbild-Warnungen für die kritischen. Lege für jeden Alertmanager ein Profil an.',
    'Alertmanager 上正在触发的警报，严重警报全屏提醒。每个 Alertmanager 添加一个配置。',
    'Alertmanager 上正在觸發的警報，嚴重警報全螢幕提醒。每個 Alertmanager 新增一個設定檔。',
  ),
  options: alertmanagerOptions,
  profiles: true,
  background: true,
  intervalMs: 30_000,
  minIntervalMs: 10_000,
  timeoutMs: 20_000,
  read: (ctx) => readAlertmanager(ctx.options, { now: ctx.now, signal: ctx.signal, ...(ctx.profile ? { profile: ctx.profile } : {}) }),
  alerts: ({ data, options, now }) => fullScreenAlerts(data, options.fullScreen, now),
  demo: ({ now, locale }) => demoAlerts(now, locale),
  choices: {
    alertnames: (data) => [...new Set(data.alerts.map((a) => a.name))].sort().map((value) => ({ value })),
  },
});

/* Grafana ---------------------------------------------------------------------------------- */

export const grafanaOptions = t.object(
  connectionOptions({
    placeholder: 'https://grafana.example.com',
    label: L('Address', 'Dirección', 'Adresse', '地址', '位址'),
    help: L(
      'Of Grafana, as you open it in the browser. It needs its image renderer (the grafana-image-renderer plugin or service) to draw panels.',
      'De Grafana, tal como la abres en el navegador. Necesita su renderizador de imágenes (el plugin o servicio grafana-image-renderer) para dibujar paneles.',
      'Von Grafana, so wie du es im Browser öffnest. Zum Zeichnen von Panels braucht es seinen Bild-Renderer (Plugin oder Dienst grafana-image-renderer).',
      'Grafana 的地址，即你在浏览器中打开的地址。绘制面板需要它的图像渲染器（grafana-image-renderer 插件或服务）。',
      'Grafana 的位址，即你在瀏覽器中開啟的位址。繪製面板需要它的影像算繪器（grafana-image-renderer 外掛或服務）。',
    ),
    token: L(
      'A service account token with the Viewer role (Administration → Users and access → Service accounts): it can only look.',
      'Un token de cuenta de servicio con el rol Viewer (Administración → Usuarios y acceso → Cuentas de servicio): solo puede mirar.',
      'Ein Token eines Dienstkontos mit der Rolle Viewer (Verwaltung → Benutzer und Zugriff → Dienstkonten): Es kann nur ansehen.',
      '具有 Viewer 角色的服务账号令牌（管理 → 用户和访问 → 服务账号）：只能查看。',
      '具有 Viewer 角色的服務帳號權杖（管理 → 使用者與存取 → 服務帳號）：只能檢視。',
    ),
    tenant: false,
  }),
);
export type GrafanaOptions = Infer<typeof grafanaOptions>;

/** One check of a Grafana: its version (`/api/health` needs no token), then that the token opens it. */
export async function checkGrafana(conn: Conn, o: { signal?: AbortSignal; fetch?: Fetch } = {}): Promise<{ version?: string }> {
  const signal = o.signal ? { signal: o.signal } : {};
  const health = await callJson<{ version?: unknown }>(conn, '/api/health', { maxBytes: 64 * 1024, ...signal }, o.fetch);
  await callJson(conn, '/api/search', { params: { limit: '1' }, maxBytes: 256 * 1024, redirect: 'manual', ...signal }, o.fetch);
  return typeof health?.version === 'string' ? { version: health.version } : {};
}

export const grafanaSource = defineSource({
  id: 'grafana',
  name: L('Grafana', 'Grafana', 'Grafana', 'Grafana', 'Grafana'),
  description: L(
    'A Grafana whose panels the panel widget draws, with a read-only token. Add a profile for each Grafana.',
    'Una Grafana cuyos paneles dibuja el widget de panel, con un token de solo lectura. Añade un perfil por Grafana.',
    'Ein Grafana, dessen Panels das Panel-Widget zeichnet, mit einem Nur-Lese-Token. Lege für jedes Grafana ein Profil an.',
    '面板小组件从中绘制面板的 Grafana，使用只读令牌。每个 Grafana 添加一个配置。',
    '面板小工具從中繪製面板的 Grafana，使用唯讀權杖。每個 Grafana 新增一個設定檔。',
  ),
  options: grafanaOptions,
  profiles: true,
  intervalMs: 10 * 60_000,
  minIntervalMs: 60_000,
  timeoutMs: 20_000,
  read: (ctx) => readServer('grafana', ctx, checkGrafana),
  demo: (): ServerData => ({ conn: 'grafana:', configured: true, version: '13.3.2' }),
});

export const SOURCES = [prometheusSource, alertmanagerSource, grafanaSource];
