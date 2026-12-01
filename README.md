# kiosko-plugin-metrics

Prometheus, Alertmanager and Grafana on your panel: any PromQL query as a big number, a chart of the last hour or traffic lights with thresholds; the alerts firing, the critical ones full screen; and Grafana panels as Grafana draws them. Also VictoriaMetrics, Thanos and Mimir, several servers at once.

A plugin for [Kiosko](https://github.com/kiosko-lcd/kiosko), the widget mosaic for small USB LCD panels.

![Metric](docs/stat.png)

## Install

In Kiosko, **Plugins → Install from npm** → `kiosko-plugin-metrics`, then restart Kiosko. Or from a terminal:

```sh
npm install --prefix ~/.config/kiosko/plugins kiosko-plugin-metrics
```

(macOS: `~/Library/Application Support/Kiosko/plugins`, Windows: `%APPDATA%\Kiosko\plugins`.)

## Requirements

- A Prometheus reachable from this machine, or anything that answers its HTTP API: VictoriaMetrics, Thanos Query, Mimir, Cortex. A token, or a user and password, when it sits behind a proxy that asks for one.
- For the alerts: Alertmanager (API v2), Mimir's or Cortex's too.
- For Grafana panels: Grafana with its image renderer (the `grafana-image-renderer` plugin or service) and a service account token with the Viewer role. The other widgets don't need Grafana.

## What it does on your machine

- **Internet**: contacts the ones you set in its options.

## Widgets

### Metric — `metrics/stat`

Any PromQL query as a big number with its unit, coloured by thresholds, with a curve of the last hour under it: a cluster's CPU, p99 latency, errors per minute, a queue's depth.

![Metric](docs/stat.png)

Uses: `metrics/prometheus`.

| Option | Type | Default | |
|---|---|---|---|
| `query` | string | `""` | PromQL query. Asked to the Prometheus of the widget's profile at every refresh. An expensive one: give the tile a longer refresh interval. |
| `label` | string | `""` | Label. A few words above the value. The tile's title works too. |
| `scale` | `none` \| `ratio` \| `bytes` \| `seconds` \| `short` | `"none"` | Scale. Prometheus counts in base units: seconds, bytes, ratios. The unit below is written after the scale's (MiB + /s → MiB/s). |
| `unit` | string | `""` | Unit |
| `prefix` | string | `""` | Before the value |
| `decimals` | number | `-1` | Decimals. -1: automatic, fewer as the number grows. |
| `thresholds` | list | `[]` | Colours by value. The first that holds wins: >= 0.9, > 30, < 1, = 0, != 1, or a bare number (meaning >=). Compared with the value as the query returns it, before the scale (0.25 for 25%, 0.5 for 500 ms). |
| `historyMs` | duration (ms) | `3600000` | Curve of the last. 0: no curve, only the value. A longer curve asks more of the server. |

### Metric chart — `metrics/chart`

A PromQL query over the last hour: a line per series (a node, a service, a status code), with each one's latest value and the thresholds drawn.

![Metric chart](docs/chart.png)

Uses: `metrics/prometheus`.

| Option | Type | Default | |
|---|---|---|---|
| `query` | string | `""` | PromQL query. Asked to the Prometheus of the widget's profile at every refresh. An expensive one: give the tile a longer refresh interval. |
| `legend` | string | `""` | Series names. Labels in double braces, as Grafana's legend: {{instance}}, {{job}} · {{code}}. Empty: the labels that tell the series apart. |
| `scale` | `none` \| `ratio` \| `bytes` \| `seconds` \| `short` | `"none"` | Scale. Prometheus counts in base units: seconds, bytes, ratios. The unit below is written after the scale's (MiB + /s → MiB/s). |
| `unit` | string | `""` | Unit |
| `prefix` | string | `""` | Before the value |
| `decimals` | number | `-1` | Decimals. -1: automatic, fewer as the number grows. |
| `thresholds` | list | `[]` | Colours by value. The first that holds wins: >= 0.9, > 30, < 1, = 0, != 1, or a bare number (meaning >=). Compared with the value as the query returns it, before the scale (0.25 for 25%, 0.5 for 500 ms). |
| `historyMs` | duration (ms) | `3600000` | The last. How much the chart covers. A longer one asks more of the server. |
| `maxSeries` | number | `6` | Most series. The first ones by name; the rest are counted. Aggregate the query (sum by…) to choose them. |
| `showLegend` | boolean | `true` | Show the names and values |
| `showZero` | boolean | `false` | Start the axis at zero |

### Traffic lights — `metrics/lights`

A light per series of a PromQL query, green unless your thresholds say amber or red: targets up or down, error ratio per service, a queue per consumer. With many, the ones that need a look go first.

![Traffic lights](docs/lights.png)

Uses: `metrics/prometheus`.

| Option | Type | Default | |
|---|---|---|---|
| `query` | string | `""` | PromQL query. Asked to the Prometheus of the widget's profile at every refresh. An expensive one: give the tile a longer refresh interval. |
| `legend` | string | `""` | Series names. Labels in double braces, as Grafana's legend: {{instance}}, {{job}} · {{code}}. Empty: the labels that tell the series apart. |
| `label` | string | `""` | Label. The name of a single light, when the query returns one series. |
| `scale` | `none` \| `ratio` \| `bytes` \| `seconds` \| `short` | `"none"` | Scale. Prometheus counts in base units: seconds, bytes, ratios. The unit below is written after the scale's (MiB + /s → MiB/s). |
| `unit` | string | `""` | Unit |
| `prefix` | string | `""` | Before the value |
| `decimals` | number | `-1` | Decimals. -1: automatic, fewer as the number grows. |
| `thresholds` | list | `[{"when":"= 0","tone":"alert"}]` | Colours by value. The first that holds wins: >= 0.9, > 30, < 1, = 0, != 1, or a bare number (meaning >=). Compared with the value as the query returns it, before the scale (0.25 for 25%, 0.5 for 500 ms). |
| `showValues` | boolean | `true` | Show the values |
| `hideOk` | boolean | `false` | Hide the green ones. For many series: only what needs a look. |
| `rows` | number | `0` | Rows. 0 = as many as fit. A number shows that many, in rows of a readable size (fewer when the tile is too small for them); the rest are counted in "+N more". |

### Alerts — `metrics/alerts`

The alerts firing on Alertmanager, critical first: what, where and for how long. The critical ones also go full screen (Kiosko 0.2.7 and later), once each.

![Alerts](docs/alerts.png)

Uses: `metrics/alertmanager`.

| Option | Type | Default | |
|---|---|---|---|
| `alerts` | list | `[]` | Alert names. Empty: all. Names or patterns, comma-separated: * matches anything, a leading ! leaves out (web, acme/*, !*-old). |
| `rows` | number | `0` | Rows. 0 = as many as fit. A number shows that many, in rows of a readable size (fewer when the tile is too small for them); the rest are counted in "+N more". |
| `layout` | `auto` \| `one-line` \| `detailed` | `"auto"` | Row layout. Automatic: the widget picks by the tile's shape. |

### Grafana panel — `metrics/panel`

A Grafana panel as Grafana draws it, through its render API, fitted into the tile. Needs Grafana's image renderer and a read-only token.

![Grafana panel](docs/panel.png)

Uses: `metrics/grafana`.

| Option | Type | Default | |
|---|---|---|---|
| `link` | string | `""` | Panel link. In Grafana, the panel's menu → Share → Link, or its address while viewing it alone. Its dashboard, panel, variables and time range are used; the picture is asked to the Grafana of the widget's profile, never to the host in the link. |
| `width` | number | `0` | Width. 0: the tile's own, so the panel fills it sharp (Kiosko 0.2.21 or later; before it, 480). Another value: Grafana draws the panel that wide, and the picture is fitted into the tile. |
| `height` | number | `0` | Height. 0: the tile's own (before Kiosko 0.2.21, 300). |
| `historyMs` | duration (ms) | `0` | The last. 0: the link's own time range (or the dashboard's). |
| `theme` | `kiosko` \| `dark` \| `light` | `"kiosko"` | Grafana's theme. As Kiosko's: Grafana's light or dark theme, as the screen's theme is now, and it follows a switch, by the time of day too (Kiosko 0.2.21 or later; before it, dark). |

## Data sources

### Prometheus — `metrics/prometheus`

A Prometheus (or VictoriaMetrics, Thanos, Mimir, Cortex) the metric widgets ask their queries to. Add a profile for each server. Read every 5 min while a widget uses it. Options are set once in Kiosko → Settings → Data sources.

| Option | Type | Default | |
|---|---|---|---|
| `url` | string | `""` | Address. Of Prometheus, or of anything that answers its API: VictoriaMetrics (http://victoria:8428), Thanos Query, Mimir or Cortex (with their /prometheus path). |
| `token` | string | *(secret)* | Token. Sent as Authorization: Bearer, for a server behind a proxy that asks for one (Grafana Cloud, vmauth, an OAuth proxy). Empty: none. |
| `user` | string | `""` | User (basic auth). For a server behind a password (a reverse proxy, the server's own web config). With a token, the token is used. |
| `password` | string | *(secret)* | Password (basic auth) |
| `tenant` | string | `""` | Tenant (X-Scope-OrgID). Mimir, Cortex and Thanos with several tenants: sent as the X-Scope-OrgID header. Empty: none. |

### Alertmanager — `metrics/alertmanager`

The alerts firing on an Alertmanager, with full-screen alerts for the critical ones. Add a profile for each Alertmanager. Read every 30 s while a widget uses it. Options are set once in Kiosko → Settings → Data sources.

| Option | Type | Default | |
|---|---|---|---|
| `url` | string | `""` | Address. Of Alertmanager (API v2), or of Mimir's or Cortex's (with their /alertmanager path). |
| `token` | string | *(secret)* | Token. Sent as Authorization: Bearer, for an Alertmanager behind a proxy that asks for one. Empty: none. |
| `user` | string | `""` | User (basic auth). For a server behind a password (a reverse proxy, the server's own web config). With a token, the token is used. |
| `password` | string | *(secret)* | Password (basic auth) |
| `tenant` | string | `""` | Tenant (X-Scope-OrgID). Mimir, Cortex and Thanos with several tenants: sent as the X-Scope-OrgID header. Empty: none. |
| `matchers` | list | `["alertname!~\"Watchdog|InfoInhibitor\""]` | Only alerts matching. Alertmanager matchers, all of them must hold: team="shop", severity=~"critical\|warning", env!="dev". The default leaves out Watchdog and InfoInhibitor, which always fire. Empty: every alert. |
| `includeSilenced` | boolean | `false` | Include silenced and inhibited alerts. Shown dimmed in the list, never full screen. |
| `fullScreen` | `critical` \| `warn` \| `info` \| `off` | `"critical"` | Full-screen alerts. Which alerts take the panel over (severity critical is red, warning amber, the rest blue). Once seen in Kiosko, an alert stays hidden while it keeps firing. |

### Grafana — `metrics/grafana`

A Grafana whose panels the panel widget draws, with a read-only token. Add a profile for each Grafana. Read every 10 min while a widget uses it. Options are set once in Kiosko → Settings → Data sources.

| Option | Type | Default | |
|---|---|---|---|
| `url` | string | `""` | Address. Of Grafana, as you open it in the browser. It needs its image renderer (the grafana-image-renderer plugin or service) to draw panels. |
| `token` | string | *(secret)* | Token. A service account token with the Viewer role (Administration → Users and access → Service accounts): it can only look. |
| `user` | string | `""` | User (basic auth). For a server behind a password (a reverse proxy, the server's own web config). With a token, the token is used. |
| `password` | string | *(secret)* | Password (basic auth) |

## Setting it up

1. In Kiosko, **Settings → Data sources**: give **Prometheus** its address
   (and **Alertmanager** and **Grafana** theirs, if you want their widgets).
   A token, or a user and password, only if the server sits behind a proxy
   that asks for one.
2. Add a widget and write its PromQL query in the inspector.

Several servers (production and staging, a Prometheus and a
VictoriaMetrics): add a **profile** to the source for each, and pick it in
the tile's inspector (**Source profile**). Each profile has its own
address, credentials and status.

## Queries

| On the panel | Query | Scale | Colours by value |
|---|---|---|---|
| A cluster's CPU | `1 - avg(rate(node_cpu_seconds_total{mode="idle"}[5m]))` | Ratio as % | `>= 0.9` red, `>= 0.75` amber |
| p99 latency | `histogram_quantile(0.99, sum by (le) (rate(http_request_duration_seconds_bucket[5m])))` | Seconds | `>= 0.5` red, `>= 0.3` amber |
| Errors per minute | `sum(rate(http_requests_total{code=~"5.."}[5m])) * 60` | As it comes, unit `errors/min` | `>= 10` red |
| A queue's depth | `sum(rabbitmq_queue_messages_ready{queue="orders"})` | Big numbers | `>= 10000` amber |
| Targets up or down (traffic lights) | `up{job="api"}` | As it comes | `= 0` red (the default) |

- **Thresholds** are compared with the value as the query returns it,
  before the scale: `0.25` for 25 % with *Ratio as %*, `0.5` for 500 ms with
  *Seconds*. The first rule that holds wins, as in Kiosko's JSON widget.
- **Several series**: *Metric* shows the first by name (and says *1/4*);
  *Metric chart* draws up to *Most series*, *Traffic lights* a light per
  series. Name them with a legend template, as in Grafana: `{{instance}}`,
  `{{job}} · {{code}}`; empty, the labels that tell them apart.
- **Expensive queries**: give the tile a longer refresh interval
  (inspector → *Refresh every*); the defaults are 30 s (*Metric*, *Traffic
  lights*) and 1 min (*Metric chart*). Each query carries a server timeout a
  second under the widget's, so Prometheus stops working on one Kiosko gave
  up on. A curve is about 240 points on round steps (15 s for an hour),
  which query front-ends (Thanos, Mimir) cache.
- **When the server can't be reached**, a tile keeps its last answer,
  dimmed, with a line saying why and since when. A wrong query, address or
  token is said instead, in the server's own words.

## Alerts

*Alerts* lists what is firing on Alertmanager, critical first, with what it
is about and for how long. **Full-screen alerts** (Kiosko 0.2.7 and
later) come from the Alertmanager source itself, so they work without the
widget too if you turn on its **Watch for alerts without a widget** switch:

| Severity label | Kiosko level | Full screen by default |
|---|---|---|
| `critical` | critical (red; through the screens' quiet hours) | yes |
| `warning` | warn (amber) | no |
| anything else, or none | info (blue) | no |

Choose which go full screen with the source's *Full-screen alerts*
option. Silenced and inhibited alerts never do (and only appear in the list
with *Include silenced and inhibited alerts*). Each alert's id is its
Alertmanager fingerprint, so once marked **Seen** in Kiosko it stays hidden
while it keeps firing. An alert that stops being returned for a moment (a
rule that flaps, an Alertmanager restarting until Prometheus sends its
alerts again, one of a pair that hasn't heard of it yet) is remembered for 5
minutes, hidden, so it doesn't light the panel up again when it comes back.
*Only alerts matching* takes Alertmanager matchers (`team="shop"`,
`severity=~"critical|warning"`); by default it leaves out `Watchdog` and
`InfoInhibitor`, which always fire.

## Grafana panels

*Grafana panel* draws a panel as Grafana does, through its render API:

- Grafana needs its **image renderer**, the `grafana-image-renderer` plugin
  or service (with Grafana's `[rendering]` settings pointing at it).
- A **service account token** with the **Viewer** role (*Administration →
  Users and access → Service accounts*): it can only look.
- The panel is named by its **link** (the panel's menu → *Share* → *Link*):
  its dashboard, variables and time range are used. The request always
  goes to the Grafana of the source's profile, never to the host in the
  link, so the token stays there.
- Grafana draws the panel at **the tile's own size**, which Kiosko 0.2.21
  and later tell the widget: the picture fills the tile pixel for pixel.
  A zoomed tile gets Grafana's `scale`, so its text is bigger and still
  sharp. Width and height in the options, when set, win (the picture is
  then fitted into the tile); before Kiosko 0.2.21 the widget asks for
  480 × 300. Grafana's *Powered by* badge is left out (`hideLogo`), since
  it covers the title of a small panel.
- Grafana draws it in its **light or dark theme as the screen's theme is**
  (Kiosko 0.2.21 tells the widget, from the theme's background): a light
  Kiosko theme such as *paper*, or a light one by the time of day, gets a
  light panel, asked again when the theme switches. *Grafana's theme* can
  force one.
- The renderer service draws **nothing smaller than 1000 × 500** unless it
  is started with lower `BROWSER_MIN_WIDTH` and `BROWSER_MIN_HEIGHT`. A
  smaller tile still gets the whole panel, filling it: the widget learns
  the renderer's minimum from its first answer, asks for the least that
  covers it in the tile's shape (1069 × 500 for a 470 × 220 tile) and
  shrinks it here with the best filter there is (the minimum is tried
  again every hour, in case it was lowered). But Grafana lays the panel
  out at that bigger size, so its text comes out smaller in proportion:
  for text as big as Grafana means it, start the renderer with a minimum
  at most the size of your smallest panel tile, for example:

  ```sh
  docker run -d --name renderer -p 8081:8081 \
    -e AUTH_TOKEN=<a shared secret> \
    -e BROWSER_MIN_WIDTH=160 -e BROWSER_MIN_HEIGHT=100 \
    grafana/grafana-image-renderer
  ```

  with Grafana's `GF_RENDERING_SERVER_URL=http://<renderer>:8081/render`,
  `GF_RENDERING_CALLBACK_URL=http://<grafana>:3000/` and
  `GF_RENDERING_RENDERER_TOKEN` set to the same secret. When a tile is
  smaller than what the renderer draws, the editor's preview of the tile
  says so, with the two variables to set (`scripts/e2e.sh` uses 160 and
  100).
- A render takes seconds and a browser's worth of CPU on the Grafana side:
  the widget asks every 5 minutes by default.

## Compatibility

Tried against real servers in Docker (`scripts/e2e.sh`): Prometheus
3.16.0, Alertmanager 0.35.1 (behind basic auth), Grafana 13.3.2 with
`grafana-image-renderer`, and VictoriaMetrics 1.157.0. Thanos Query, Mimir
and Cortex answer the same Prometheus and Alertmanager APIs (Mimir and
Cortex under `/prometheus` and `/alertmanager`; *Tenant* sets
`X-Scope-OrgID`).

## Tokens and passwords

They are kept in the sources' options (secret fields) and sent only to
the address beside them: never in the widgets' data, the logs or the
messages on the panel. The plugin talks only to the addresses you type
(`network: user`); it runs no programs and reads no files.

## Trying it end to end

```sh
scripts/e2e.sh up                 # Prometheus, Alertmanager, Grafana and its renderer, VictoriaMetrics; 127.0.0.1 only
eval "$(scripts/e2e.sh env)"
npm test                          # the end-to-end tests run too
node --conditions=source scripts/capture-fixtures.ts   # records the answers the unit tests replay
scripts/e2e.sh down
```

## Development

```sh
npm install
npm test          # node:test
npm run check     # TypeScript
npm run build     # dist/index.js, what Kiosko loads
```

To try it in a running Kiosko without publishing: `kiosko plugins link .` and restart Kiosko.

Working on Kiosko and its plugins together: clone them side by side
(`kiosko/` and `kiosko-plugins/kiosko-plugin-metrics/`) and run `npm install` in
`kiosko/`; its workspaces link every plugin found in `../kiosko-plugins`.

## License

MIT
