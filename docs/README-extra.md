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
- Grafana draws at the **width and height** given: your tile's, and the
  picture fills it (the editor's preview says when they differ). The
  renderer service draws at least **1000 × 500** unless it is started with
  `BROWSER_MIN_WIDTH` and `BROWSER_MIN_HEIGHT` lower (`scripts/e2e.sh`
  uses 160 and 100); otherwise a smaller tile gets a larger picture,
  shrunk.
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
