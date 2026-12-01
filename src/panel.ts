/**
 * `metrics/panel`: a Grafana panel as Grafana draws it, through its render
 * API, at the tile's own size and zoom (Kiosko tells the fetch, `fetchSize`)
 * or at a size given, and fitted into the tile whole. Grafana's renderer
 * draws nothing smaller than its minimum (1000 × 500 unless started with a
 * lower `BROWSER_MIN_WIDTH` / `BROWSER_MIN_HEIGHT`): a picture bigger than
 * asked is fitted too, and the editor's preview says how to start it.
 */
import { defineWidget, t, type FetchContext, type FetchSize, type Graphics, type Image } from '@kiosko/sdk';
import { clamp, clipped, drawMessage, lineHeight, MIN_PX, type Ctx } from './draw.ts';
import { parsePanelLink, renderPanel, type RenderOptions } from './grafana.ts';
import { connection, failureOf, type Failure, type Fetch } from './http.ts';
import { L } from './i18n.ts';
import { problemText } from './query.ts';
import { GRAFANA, type ServerData } from './sources.ts';

export const panelOptions = t.object({
  link: t.string({
    placeholder: 'https://grafana.example.com/d/abc123/api?orgId=1&viewPanel=2',
    label: L('Panel link', 'Enlace del panel', 'Link zum Panel', '面板链接', '面板連結'),
    help: L(
      'In Grafana, the panel\'s menu → Share → Link, or its address while viewing it alone. Its dashboard, panel, variables and time range are used; the picture is asked to the Grafana of the widget\'s profile, never to the host in the link.',
      'En Grafana, el menú del panel → Compartir → Enlace, o su dirección mientras lo ves solo. Se usan su dashboard, panel, variables y rango de tiempo; la imagen se pide a la Grafana del perfil del widget, nunca al host del enlace.',
      'In Grafana das Menü des Panels → Teilen → Link, oder seine Adresse, während du es allein ansiehst. Dashboard, Panel, Variablen und Zeitraum werden übernommen; das Bild wird beim Grafana des Widget-Profils angefragt, nie beim Host im Link.',
      '在 Grafana 中，面板菜单 → 分享 → 链接，或单独查看面板时的地址。使用其中的仪表板、面板、变量和时间范围；图片总是向小组件所选配置的 Grafana 请求，而不是链接中的主机。',
      '在 Grafana 中，面板選單 → 分享 → 連結，或單獨檢視面板時的位址。使用其中的儀表板、面板、變數與時間範圍；圖片一律向小工具所選設定檔的 Grafana 請求，而非連結中的主機。',
    ),
  }),
  width: t.integer({
    default: 0,
    min: 0,
    max: 3000,
    unit: 'px',
    label: L('Width', 'Ancho', 'Breite', '宽度', '寬度'),
    help: L(
      "0: the tile's own, so the panel fills it sharp (Kiosko 0.2.21 or later; before it, 480). Another value: Grafana draws the panel that wide, and the picture is fitted into the tile.",
      '0: el de la propia tesela, para que el panel la llene nítido (Kiosko 0.2.21 o posterior; antes, 480). Otro valor: Grafana dibuja el panel con ese ancho y la imagen se ajusta a la tesela.',
      '0: die der Kachel selbst, damit das Panel sie scharf füllt (ab Kiosko 0.2.21; davor 480). Ein anderer Wert: Grafana zeichnet das Panel so breit, und das Bild wird in die Kachel eingepasst.',
      '0：使用格子本身的宽度，让面板清晰地铺满（需要 Kiosko 0.2.21 或更高版本；更早版本为 480）。其他值：Grafana 按该宽度绘制面板，图片再缩放以适配格子。',
      '0：使用方格本身的寬度，讓面板清晰地填滿（需要 Kiosko 0.2.21 或更新版本；更早版本為 480）。其他值：Grafana 依該寬度繪製面板，圖片再縮放以配合方格。',
    ),
  }),
  height: t.integer({
    default: 0,
    min: 0,
    max: 3000,
    unit: 'px',
    label: L('Height', 'Alto', 'Höhe', '高度', '高度'),
    help: L("0: the tile's own (before Kiosko 0.2.21, 300).", '0: el de la propia tesela (antes de Kiosko 0.2.21, 300).', '0: die der Kachel selbst (vor Kiosko 0.2.21: 300).', '0：使用格子本身的高度（Kiosko 0.2.21 之前为 300）。', '0：使用方格本身的高度（Kiosko 0.2.21 之前為 300）。'),
  }),
  historyMs: t.duration({
    default: 0,
    min: 0,
    max: 90 * 24 * 3_600_000,
    label: L('The last', 'Las últimas', 'Die letzten', '时间范围：最近', '時間範圍：最近'),
    help: L('0: the link\'s own time range (or the dashboard\'s).', '0: el rango de tiempo del enlace (o el del dashboard).', '0: der Zeitraum des Links (oder des Dashboards).', '0：使用链接自带的时间范围（或仪表板的）。', '0：使用連結本身的時間範圍（或儀表板的）。'),
  }),
  theme: t.enum(['kiosko', 'dark', 'light'] as const, {
    label: L("Grafana's theme", 'Tema de Grafana', 'Grafana-Design', 'Grafana 主题', 'Grafana 主題'),
    labels: {
      kiosko: L("As Kiosko's", 'Como el de Kiosko', 'Wie Kiosko', '跟随 Kiosko', '跟隨 Kiosko'),
      dark: L('Dark', 'Oscuro', 'Dunkel', '深色', '深色'),
      light: L('Light', 'Claro', 'Hell', '浅色', '淺色'),
    },
    help: L(
      "As Kiosko's: Grafana's light or dark theme, as the screen's theme is now, and it follows a switch, by the time of day too (Kiosko 0.2.21 or later; before it, dark).",
      'Como el de Kiosko: el tema claro u oscuro de Grafana según sea ahora el tema de la pantalla, y lo sigue cuando cambia, también por la hora (Kiosko 0.2.21 o posterior; antes, oscuro).',
      'Wie Kiosko: Grafanas helles oder dunkles Design, je nachdem, wie das Design des Bildschirms gerade ist, und es folgt jedem Wechsel, auch nach Tageszeit (ab Kiosko 0.2.21; davor dunkel).',
      '跟随 Kiosko：按屏幕当前主题使用 Grafana 的浅色或深色主题，主题切换（包括按时间切换）时随之改变（需要 Kiosko 0.2.21 或更高版本；更早版本为深色）。',
      '跟隨 Kiosko：依螢幕目前的主題使用 Grafana 的淺色或深色主題，主題切換（包括依時間切換）時隨之改變（需要 Kiosko 0.2.21 或更新版本；更早版本為深色）。',
    ),
  }),
});

type PanelOpts = typeof panelOptions.default;

export type PanelState = 'ok' | 'error' | 'waiting' | 'setup' | 'nolink' | 'badlink' | 'demo';

export interface PanelData {
  state: PanelState;
  at: number;
  img?: Image;
  width?: number;
  height?: number;
  error?: Failure;
  stale?: boolean;
  /** What was asked of Grafana. */
  asked?: Asked;
  /** The renderer's minimum (CSS pixels), when it drew more than the tile asked: a lower BROWSER_MIN_WIDTH / BROWSER_MIN_HEIGHT gives bigger text. */
  floor?: Floor;
}

/** The smallest a Grafana's image renderer draws (CSS pixels). */
export interface Floor {
  width: number;
  height: number;
}

/** The size Grafana is asked to draw at: CSS pixels, and the device pixels per CSS pixel. */
export interface Asked {
  width: number;
  height: number;
  scale: number;
  /** Whether it is the tile's own (from Kiosko), not a size given or the fallback. */
  tile: boolean;
  /** Drawn bigger than the tile, at the renderer's minimum in the tile's shape, and shrunk here to fit it. */
  shrunk?: boolean;
}

/**
 * Grafana's theme to ask for: the one chosen, or, as Kiosko's, light when
 * the screen's theme is light (Kiosko says so with the tile's size, 0.2.21
 * and later) and dark otherwise.
 */
export const grafanaTheme = (choice: PanelOpts['theme'], size: Pick<FetchSize, 'dark'> | undefined): 'dark' | 'light' =>
  choice === 'kiosko' ? (size?.dark === false ? 'light' : 'dark') : choice;

/** Whether a colour is dark. The SDK's `isDarkTheme` says the same from Kiosko 0.2.21; this works with older ones too. */
const darkColour = (c: string): boolean => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  const n = m ? parseInt(m[1]!, 16) : 0;
  return 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255) < 128;
};

/** Without the tile's size (Kiosko before 0.2.21, or before the screen has laid it out). */
export const FALLBACK = { width: 480, height: 300 };

/**
 * The size to ask for: a width or height given in the options wins; else
 * the tile's, drawn at its zoom (so a zoomed tile gets bigger text, still
 * sharp); else the fallback. A tile smaller than the renderer's known
 * `floor` asks for the floor in the tile's shape instead (the least that
 * covers it), shrunk here: it fills the tile, sharp, though with smaller
 * text than a lower minimum would give.
 */
export function askedSize(o: Pick<PanelOpts, 'width' | 'height'>, size: FetchSize | undefined, floor?: Floor): Asked {
  const tile = !!size && (!o.width || !o.height);
  const width = o.width || size?.width || FALLBACK.width;
  const height = o.height || size?.height || FALLBACK.height;
  if (tile && floor && (width < floor.width || height < floor.height)) {
    const k = Math.max(floor.width / width, floor.height / height);
    // Up to the next pixel, but not for a float's last digit (220 × 500/220 is 500, not 501).
    const up = (v: number) => Math.ceil(v - 1e-6);
    return { width: up(width * k), height: up(height * k), scale: 1, tile, shrunk: true };
  }
  return { width, height, scale: tile ? clamp(Math.round(size!.zoom * 100) / 100, 0.25, 4) : 1, tile };
}

/** How long a renderer's minimum is trusted before the tile's own size is tried again (its minimum may have been lowered). */
export const FLOOR_TTL_MS = 60 * 60_000;

/** The minimum each Grafana's renderer answered with, learnt from a picture bigger than asked. */
const floors = new Map<string, Floor & { at: number }>();

const lastGood = new Map<string, PanelData>();

/** The machine's time zone, for the panel's time axis. */
const localZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

export async function fetchPanel(ctx: Pick<FetchContext<PanelOpts>, 'options' | 'sources' | 'canvas' | 'size'> & { signal?: AbortSignal }, now = Date.now(), doFetch?: Fetch): Promise<PanelData> {
  const o = ctx.options;
  const src = ctx.sources[GRAFANA] as ServerData | undefined;
  if (!src) return { state: 'waiting', at: now };
  if (!src.configured) return { state: 'setup', at: now };
  if (!o.link.trim()) return { state: 'nolink', at: now };
  const ref = parsePanelLink(o.link);
  if (!ref) return { state: 'badlink', at: now };
  const conn = connection(src.conn);
  if (!conn) return { state: 'waiting', at: now };
  const tz = localZone();
  // The same widget whether or not its picture is shrunk: its last good one stands in while Grafana is out of reach.
  const key = JSON.stringify([src.conn, conn.base, ref, o.width, o.height, ctx.size ?? null, o.theme, o.historyMs, tz ?? null]);
  const known = floors.get(conn.base);
  let asked = askedSize(o, ctx.size, known && now - known.at < FLOOR_TTL_MS ? known : undefined);
  const render = async (a: Asked) => {
    const ro: RenderOptions = { width: a.width, height: a.height, scale: a.scale, theme: grafanaTheme(o.theme, ctx.size), historyMs: o.historyMs, ...(tz ? { tz } : {}) };
    return ctx.canvas.loadImage(await renderPanel(conn, ref, { ...ro, ...(ctx.signal ? { signal: ctx.signal } : {}), ...(doFetch ? { fetch: doFetch } : {}) }));
  };
  try {
    let img = await render(asked);
    let floor: Floor | undefined = asked.shrunk ? { width: known!.width, height: known!.height } : undefined;
    // Bigger than asked (a pixel or two of rounding is not): the renderer's minimum.
    if (img.width > Math.round(asked.width * asked.scale) + 2 || img.height > Math.round(asked.height * asked.scale) + 2) {
      floor = { width: Math.round(img.width / asked.scale), height: Math.round(img.height / asked.scale) };
      floors.set(conn.base, { ...floor, at: now });
      // A tile's own size: asked again at once, at the minimum in the tile's shape, to fill it whole.
      const again = askedSize(o, ctx.size, floor);
      if (again.shrunk) {
        img = await render(again);
        asked = again;
      }
    }
    const out: PanelData = { state: 'ok', at: now, img, width: img.width, height: img.height, asked, ...(floor ? { floor } : {}) };
    lastGood.delete(key);
    lastGood.set(key, out);
    while (lastGood.size > 20) lastGood.delete(lastGood.keys().next().value!);
    return out;
  } catch (err) {
    const error = failureOf(err);
    const last = lastGood.get(key);
    if (last && (error.problem === 'network' || error.problem === 'timeout' || error.problem === 'server')) return { ...last, state: 'error', error, stale: true };
    return { state: 'error', at: now, error };
  }
}

const SETUP = L(
  'Set the Grafana address and token in Settings → Data sources',
  'Pon la dirección y el token de Grafana en Ajustes → Fuentes de datos',
  'Grafana-Adresse und Token unter Einstellungen → Datenquellen eintragen',
  '请在“设置 → 数据源”中填写 Grafana 地址和令牌',
  '請在「設定 → 資料來源」中填寫 Grafana 位址與權杖',
);
const WAITING = L('Waiting for Grafana…', 'Esperando a Grafana…', 'Warte auf Grafana…', '正在等待 Grafana…', '正在等待 Grafana…');
const NO_LINK = L("Paste a Grafana panel's link in the widget's options", 'Pega el enlace de un panel de Grafana en las opciones del widget', 'Füge den Link eines Grafana-Panels in die Optionen des Widgets ein', '请在小组件选项中粘贴 Grafana 面板链接', '請在小工具選項中貼上 Grafana 面板連結');
const BAD_LINK = L(
  "That link names no panel: copy it from the panel's menu → Share → Link",
  'Ese enlace no señala ningún panel: cópialo del menú del panel → Compartir → Enlace',
  'Dieser Link nennt kein Panel: kopiere ihn aus dem Menü des Panels → Teilen → Link',
  '该链接未指向任何面板：请从面板菜单 → 分享 → 链接复制',
  '該連結未指向任何面板：請從面板選單 → 分享 → 連結複製',
);
// In the editor's preview of a tile smaller than what the renderer draws: how to start it so the panel fits.
const FLOOR_HINT = L(
  "Grafana's renderer draws no smaller than {min}. Start it with:",
  'El renderizador de Grafana no baja de {min}. Arráncalo con:',
  'Grafanas Renderer zeichnet nicht kleiner als {min}. Starte ihn mit:',
  'Grafana 渲染器最小绘制 {min}。启动时设置：',
  'Grafana 算繪器最小繪製 {min}。啟動時設定：',
);
// The same, when the picture was drawn at that minimum and shrunk to fill the tile: it works, the text is just smaller.
const SHRUNK_HINT = L(
  "Shrunk from Grafana's minimum, {min}. For bigger text:",
  'Encogido desde el mínimo de Grafana, {min}. Para letra más grande:',
  'Verkleinert vom Grafana-Minimum {min}. Für größere Schrift:',
  '已从 Grafana 的最小尺寸 {min} 缩小。如需更大的字：',
  '已從 Grafana 的最小尺寸 {min} 縮小。如需更大的字：',
);
const SIZE_HINT = L('Grafana draws {a}; this tile is {b}', 'Grafana dibuja {a}; esta tesela mide {b}', 'Grafana zeichnet {a}; diese Kachel ist {b}', 'Grafana 绘制 {a}；此格子为 {b}', 'Grafana 繪製 {a}；此方格為 {b}');

/** Grafana's own looks, for the gallery's picture. */
const GRAFANA_LOOKS = {
  dark: { bg: '#181b1f', edge: '#2c3235', title: '#ccccdc', axis: '#8e8e8e', grid: '#25282c' },
  light: { bg: '#ffffff', edge: '#d8d9da', title: '#24292e', axis: '#6e6e6e', grid: '#ebebec' },
};

/** A panel in Grafana's own look, light or dark as it would be asked for, for the gallery: invented requests per second of two services. */
function paintDemo(g: Graphics, ctx: Ctx): void {
  const { box, kit, theme } = ctx;
  const look = GRAFANA_LOOKS[grafanaTheme((ctx.options as PanelOpts).theme ?? 'kiosko', { dark: darkColour(theme.colors.bg) })];
  g.fillStyle = look.bg;
  g.fillRect(box.x, box.y, box.w, box.h);
  g.strokeStyle = look.edge;
  g.lineWidth = 1;
  g.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
  const size = clamp(Math.round(box.h / 14), MIN_PX, 18);
  const pad = Math.round(size * 0.8);
  kit.drawTracked(g, kit.truncate(g, 'API requests / s', box.w - pad * 2, { size, family: theme.fonts.sansBold }), box.x + pad, box.y + pad + size * 0.8, { size, family: theme.fonts.sansBold, color: look.title });
  const legend = lineHeight(ctx, size * 0.85);
  const plot = { x: box.x + pad + size * 2.2, y: box.y + pad * 2 + size, w: box.w - pad * 2 - size * 2.2, h: box.h - pad * 3 - size - legend - size };
  if (plot.h < 20 || plot.w < 40) return;
  const af = { size: Math.max(MIN_PX, Math.round(size * 0.75)), family: theme.fonts.sans, color: look.axis };
  for (let i = 0; i <= 3; i++) {
    const y = Math.round(plot.y + (plot.h * i) / 3) + 0.5;
    g.strokeStyle = look.grid;
    g.beginPath();
    g.moveTo(plot.x, y);
    g.lineTo(plot.x + plot.w, y);
    g.stroke();
    kit.drawTracked(g, String(600 - i * 200), plot.x - size * 0.4, y + af.size * 0.35, { ...af, align: 'right' });
  }
  const lines: [string, (x: number) => number][] = [
    ['#73bf69', (x) => 0.62 + 0.12 * Math.sin(x * 9) + 0.05 * Math.sin(x * 31)],
    ['#f2cc0c', (x) => 0.28 + 0.08 * Math.sin(x * 7 + 1) + 0.04 * Math.sin(x * 23)],
  ];
  for (const [color, f] of lines) {
    g.strokeStyle = color;
    g.lineWidth = Math.max(1.5, size / 9);
    g.beginPath();
    for (let i = 0; i <= 60; i++) {
      const x = plot.x + (plot.w * i) / 60;
      const y = plot.y + plot.h * (1 - f(i / 60));
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
  }
  const ly = plot.y + plot.h + size * 0.6 + legend * 0.7;
  let x = plot.x;
  for (const [i, name] of ['checkout', 'search'].entries()) {
    g.fillStyle = lines[i]![0];
    g.fillRect(x, ly - af.size * 0.45, af.size * 1.2, Math.max(2, af.size / 5));
    x += af.size * 1.6;
    x += kit.drawTracked(g, name, x, ly, af) + af.size * 1.2;
  }
}

function paint(g: Graphics, ctx: Ctx, d: PanelData): void {
  const { box, kit, theme } = ctx;
  const c = theme.colors;
  const img = d.img!;
  const k = Math.min(box.w / img.width, box.h / img.height);
  const w = Math.round(img.width * k), h = Math.round(img.height * k);
  // In the editor, a picture drawn at the renderer's minimum says how to get bigger text:
  // over the picture when it doesn't fit the tile, under it when it was shrunk to.
  const floor = ctx.preview && !d.stale && d.floor && d.asked ? d.floor : undefined;
  const shrunk = !!floor && !!d.asked?.shrunk;
  g.save();
  if (d.stale) g.globalAlpha = 0.45;
  else if (floor && !shrunk) g.globalAlpha = 0.2;
  // Shrinking a picture drawn bigger: the best filter there is.
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, box.x + Math.round((box.w - w) / 2), box.y + Math.round((box.h - h) / 2), w, h);
  g.restore();
  const size = clamp(Math.round(box.h / 14), MIN_PX, 16);
  const line = (text: string, color: string) => {
    const lh = lineHeight(ctx, size);
    g.fillStyle = c.bg;
    g.globalAlpha = 0.8;
    g.fillRect(box.x, box.y + box.h - lh, box.w, lh);
    g.globalAlpha = 1;
    const f = { size, family: theme.fonts.sans, color };
    kit.drawTracked(g, kit.truncate(g, text, box.w - size, f), box.x + size / 2, box.y + box.h - (lh - size) / 2 - size * 0.2, f);
  };
  // The minimum to start the renderer with: this tile's own size (widget pixels are Grafana's CSS pixels).
  const env = `BROWSER_MIN_WIDTH=${Math.floor(box.w)} BROWSER_MIN_HEIGHT=${Math.floor(box.h)}`;
  if (floor && shrunk) {
    const band = { x: box.x, y: box.y + Math.round(box.h * 0.55), w: box.w, h: box.h - Math.round(box.h * 0.55) };
    g.fillStyle = c.bg;
    g.globalAlpha = 0.85;
    g.fillRect(band.x, band.y, band.w, band.h);
    g.globalAlpha = 1;
    drawMessage(g, ctx, ctx.t(SHRUNK_HINT).replace('{min}', `${floor.width} × ${floor.height}`), { detail: env, box: band });
  } else if (floor) {
    drawMessage(g, ctx, ctx.t(FLOOR_HINT).replace('{min}', `${floor.width} × ${floor.height}`), { detail: env, color: c.warn });
  } else if (d.stale && d.error) line(`${problemText(ctx, d.error.problem)} · ${ctx.fmt.ago(d.at)}`, c.warn);
  else if (ctx.preview && !d.asked?.tile && Math.abs(img.width / img.height - box.w / box.h) > 0.04 * (box.w / box.h)) {
    line(ctx.t(SIZE_HINT).replace('{a}', `${img.width} × ${img.height}`).replace('{b}', `${Math.round(box.w)} × ${Math.round(box.h)}`), c.inkDim);
  }
}

export const panel = defineWidget({
  id: 'panel',
  name: L('Grafana panel', 'Panel de Grafana', 'Grafana-Panel', 'Grafana 面板', 'Grafana 面板'),
  description: L(
    'A Grafana panel as Grafana draws it, through its render API, fitted into the tile. Needs Grafana\'s image renderer and a read-only token.',
    'Un panel de Grafana tal como lo dibuja Grafana, con su API de render, ajustado a la tesela. Necesita el renderizador de imágenes de Grafana y un token de solo lectura.',
    'Ein Grafana-Panel, wie Grafana es zeichnet, über seine Render-API, in die Kachel eingepasst. Braucht Grafanas Bild-Renderer und ein Nur-Lese-Token.',
    '通过 Grafana 的渲染 API 按原样绘制的 Grafana 面板，适配格子大小。需要 Grafana 图像渲染器和只读令牌。',
    '透過 Grafana 的算繪 API 依原樣繪製的 Grafana 面板，配合方格大小。需要 Grafana 影像算繪器與唯讀權杖。',
  ),
  icon: 'layout-dashboard',
  category: 'dev',
  tags: ['grafana', 'dashboard', 'metrics', 'monitoring'],
  size: { min: { w: 160, h: 100 }, preferred: { w: 480, h: 300 } },
  chrome: 'bare',
  sources: [GRAFANA],
  options: panelOptions,
  // Grafana draws the panel at the tile's own size and zoom.
  fetchSize: true,
  intervalMs: 5 * 60_000,
  timeoutMs: 90_000,
  fetch: (ctx) => fetchPanel(ctx),
  intervalOf: ({ data }) => (!data || data.state === 'waiting' ? 5_000 : data.state === 'setup' ? 15_000 : undefined),
  redraw: ({ data }) => (data?.stale ? 'minute' : 'never'),
  empty: ({ data }) => !!data && (data.state === 'setup' || data.state === 'nolink'),
  render(g, ctx) {
    const d = ctx.data as PanelData | undefined;
    const c = ctx.theme.colors;
    if (!d || d.state === 'waiting') return drawMessage(g, ctx, ctx.t(WAITING));
    if (d.state === 'demo') return clipped(g, ctx.box, () => paintDemo(g, ctx));
    if (d.state === 'setup') return drawMessage(g, ctx, ctx.t(SETUP));
    if (d.state === 'nolink') return drawMessage(g, ctx, ctx.t(NO_LINK));
    if (d.state === 'badlink') return drawMessage(g, ctx, ctx.t(BAD_LINK), { color: c.warn });
    if (!d.img) return drawMessage(g, ctx, problemText(ctx, d.error?.problem ?? 'server'), { detail: d.error?.detail ?? '', color: c.warn });
    clipped(g, ctx.box, () => paint(g, ctx, d));
  },
  demo: ({ now }) => ({ data: { state: 'demo', at: now } as PanelData, options: { link: 'https://grafana.example.com/d/api-overview/api?orgId=1&viewPanel=2' } }),
});
