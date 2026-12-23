/**
 * Your metrics on the panel, for whoever already measures their
 * infrastructure: any PromQL query as a big number, a chart of the last
 * hour or traffic lights with thresholds; the alerts firing on
 * Alertmanager, the critical ones full screen; and a Grafana panel drawn
 * as Grafana draws it. From Prometheus' HTTP API (and VictoriaMetrics,
 * Thanos, Mimir, Cortex), Alertmanager's and Grafana's, with source
 * profiles for several of each.
 */
import { definePlugin } from '@kiosko/sdk';
import { alertsList } from './alerts-list.ts';
import { chart } from './chart.ts';
import { L, LANGUAGES } from './i18n.ts';
import { lights } from './lights.ts';
import { panel } from './panel.ts';
import { SOURCES } from './sources.ts';
import { stat } from './stat.ts';

export { alertmanagerSource, grafanaSource, prometheusSource } from './sources.ts';
import { VERSION } from './http.ts';
export { alertsList, chart, lights, panel, stat };

export default definePlugin({
  id: 'metrics',
  name: L('Your metrics', 'Tus métricas', 'Deine Metriken', '你的指标', '你的指標'),
  version: VERSION,
  description: L(
    'Prometheus, Alertmanager and Grafana on your panel: any PromQL query as a big number, a chart of the last hour or traffic lights with thresholds; the alerts firing, the critical ones full screen; and Grafana panels as Grafana draws them. Also VictoriaMetrics, Thanos and Mimir, several servers at once.',
    'Prometheus, Alertmanager y Grafana en tu panel: cualquier consulta PromQL como número grande, gráfica de la última hora o semáforo con umbrales; las alertas activas, las críticas a pantalla completa; y paneles de Grafana tal como los dibuja Grafana. También VictoriaMetrics, Thanos y Mimir, varios servidores a la vez.',
    'Prometheus, Alertmanager und Grafana auf deinem Panel: jede PromQL-Abfrage als große Zahl, Diagramm der letzten Stunde oder Ampel mit Schwellen; die feuernden Alarme, kritische im Vollbild; und Grafana-Panels, wie Grafana sie zeichnet. Auch VictoriaMetrics, Thanos und Mimir, mehrere Server zugleich.',
    'Prometheus、Alertmanager 和 Grafana 上副屏：任意 PromQL 查询显示为大数字、最近一小时的图表或带阈值的红绿灯；正在触发的警报，严重的全屏提醒；以及按 Grafana 原样绘制的面板。也支持 VictoriaMetrics、Thanos 和 Mimir，可同时连接多台服务器。',
    'Prometheus、Alertmanager 與 Grafana 上面板：任意 PromQL 查詢顯示為大數字、最近一小時的圖表或帶門檻的紅綠燈；正在觸發的警報，嚴重的全螢幕提醒；以及依 Grafana 原樣繪製的面板。也支援 VictoriaMetrics、Thanos 與 Mimir，可同時連接多台伺服器。',
  ),
  author: 'Loksly',
  license: 'MIT',
  homepage: 'https://github.com/kiosko-lcd/kiosko-plugin-metrics#readme',
  repository: 'https://github.com/kiosko-lcd/kiosko-plugin-metrics',
  icon: 'chart-line',
  sdk: '^0.2.0',
  languages: LANGUAGES,
  permissions: { network: ['user'] },
  resources: { memoryMb: 30, cpu: 'low' },
  widgets: [stat, chart, lights, alertsList, panel],
  sources: SOURCES,
  templates: [
    {
      id: 'metrics',
      name: L('Metrics', 'Métricas', 'Metriken', '指标', '指標'),
      icon: 'chart-line',
      wide: [
        { x: 0, y: 0, w: 0.3, h: 0.5, widgets: ['stat'] },
        { x: 0, y: 0.5, w: 0.3, h: 0.5, widgets: ['lights'] },
        { x: 0.3, y: 0, w: 0.4, h: 1, widgets: ['chart'] },
        { x: 0.7, y: 0, w: 0.3, h: 1, widgets: ['alerts'] },
      ],
      tall: [
        { x: 0, y: 0, w: 1, h: 0.2, widgets: ['stat'] },
        { x: 0, y: 0.2, w: 1, h: 0.3, widgets: ['chart'] },
        { x: 0, y: 0.5, w: 1, h: 0.2, widgets: ['lights'] },
        { x: 0, y: 0.7, w: 1, h: 0.3, widgets: ['alerts'] },
      ],
    },
  ],
});
