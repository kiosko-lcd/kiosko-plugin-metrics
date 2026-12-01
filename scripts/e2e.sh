#!/usr/bin/env bash
# Real servers in Docker for the end-to-end tests and the fixtures: Prometheus
# with rules that fire (two targets down: critical; slow scrapes: warning;
# Watchdog; one alert to silence), Alertmanager behind basic auth, Grafana
# with a provisioned dashboard and its image renderer, and VictoriaMetrics
# scraping Prometheus. Everything listens on 127.0.0.1 only.
#
#   scripts/e2e.sh up      start them (and silence SilencedNoise, make a Grafana token)
#   scripts/e2e.sh env     the variables src/e2e.test.ts and scripts/capture-fixtures.ts read
#   scripts/e2e.sh down    stop and remove them
#
# Image tags: PROMETHEUS_IMAGE, ALERTMANAGER_IMAGE, GRAFANA_IMAGE,
# RENDERER_IMAGE, VM_IMAGE. Works with rootless Docker.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
conf="$here/e2e"
state="$here/../tmp/e2e"
net=metrics-e2e
PROMETHEUS_IMAGE=${PROMETHEUS_IMAGE:-prom/prometheus:v3.16.0}
ALERTMANAGER_IMAGE=${ALERTMANAGER_IMAGE:-prom/alertmanager:v0.35.1}
GRAFANA_IMAGE=${GRAFANA_IMAGE:-grafana/grafana:13.3.2}
RENDERER_IMAGE=${RENDERER_IMAGE:-grafana/grafana-image-renderer:latest}
VM_IMAGE=${VM_IMAGE:-victoriametrics/victoria-metrics:v1.157.0}
# Throwaway credentials, for these containers only.
AM_USER=kiosko
AM_PASSWORD=e2e-secret
GRAFANA_ADMIN=e2e-admin
RENDER_TOKEN=e2e-render-token

up() {
  mkdir -p "$state"
  docker network inspect "$net" >/dev/null 2>&1 || docker network create "$net" >/dev/null
  docker run --rm -d --name metrics-e2e-am --network "$net" -p 127.0.0.1:39093:9093 -v "$conf/alertmanager:/etc/am:ro" \
    "$ALERTMANAGER_IMAGE" --config.file=/etc/am/alertmanager.yml --web.config.file=/etc/am/web.yml --storage.path=/tmp/am >/dev/null
  docker run --rm -d --name metrics-e2e-prom --network "$net" -p 127.0.0.1:39090:9090 -v "$conf/prometheus:/etc/prometheus:ro" \
    "$PROMETHEUS_IMAGE" --config.file=/etc/prometheus/prometheus.yml --storage.tsdb.path=/prometheus >/dev/null
  docker run --rm -d --name metrics-e2e-vm --network "$net" -p 127.0.0.1:38428:8428 -v "$conf/victoriametrics:/etc/vm:ro" \
    "$VM_IMAGE" -promscrape.config=/etc/vm/scrape.yml -retentionPeriod=1d >/dev/null
  # The renderer draws at least 1000×500 by default; panels for small tiles need less.
  docker run --rm -d --name metrics-e2e-renderer --network "$net" -e AUTH_TOKEN="$RENDER_TOKEN" -e BROWSER_MIN_WIDTH=160 -e BROWSER_MIN_HEIGHT=100 \
    "$RENDERER_IMAGE" >/dev/null
  docker run --rm -d --name metrics-e2e-grafana --network "$net" -p 127.0.0.1:33000:3000 \
    -e GF_SECURITY_ADMIN_PASSWORD="$GRAFANA_ADMIN" -e GF_RENDERING_SERVER_URL=http://metrics-e2e-renderer:8081/render \
    -e GF_RENDERING_CALLBACK_URL=http://metrics-e2e-grafana:3000/ -e GF_RENDERING_RENDERER_TOKEN="$RENDER_TOKEN" -e GF_LOG_LEVEL=warn \
    -e GF_ANALYTICS_REPORTING_ENABLED=false -e GF_ANALYTICS_CHECK_FOR_UPDATES=false -e GF_NEWS_NEWS_FEED_ENABLED=false \
    -v "$conf/grafana/provisioning:/etc/grafana/provisioning:ro" -v "$conf/grafana/dashboards:/var/lib/grafana/dashboards:ro" "$GRAFANA_IMAGE" >/dev/null
  echo -n 'waiting for Grafana'
  until curl -sf http://127.0.0.1:33000/api/health >/dev/null; do echo -n .; sleep 2; done
  echo
  # A Viewer service account and its token: what the plugin's Grafana source asks for.
  sa=$(curl -sf -u "admin:$GRAFANA_ADMIN" -H 'Content-Type: application/json' -d '{"name":"kiosko","role":"Viewer"}' http://127.0.0.1:33000/api/serviceaccounts)
  id=$(printf '%s' "$sa" | sed -E 's/.*"id":([0-9]+).*/\1/')
  curl -sf -u "admin:$GRAFANA_ADMIN" -H 'Content-Type: application/json' -d '{"name":"kiosko-e2e"}' "http://127.0.0.1:33000/api/serviceaccounts/$id/tokens" \
    | sed -E 's/.*"key":"([^"]+)".*/\1/' >"$state/grafana-token"
  echo -n 'waiting for the alerts to fire'
  until curl -sf -u "$AM_USER:$AM_PASSWORD" http://127.0.0.1:39093/api/v2/alerts | grep -q SilencedNoise; do echo -n .; sleep 2; done
  echo
  now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  ends=$(date -u -d '+1 day' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v+1d +%Y-%m-%dT%H:%M:%SZ)
  curl -sf -u "$AM_USER:$AM_PASSWORD" -H 'Content-Type: application/json' \
    -d "{\"matchers\":[{\"name\":\"alertname\",\"value\":\"SilencedNoise\",\"isRegex\":false,\"isEqual\":true}],\"startsAt\":\"$now\",\"endsAt\":\"$ends\",\"createdBy\":\"kiosko-e2e\",\"comment\":\"a silenced alert\"}" \
    http://127.0.0.1:39093/api/v2/silences >/dev/null
  print_env
}

print_env() {
  cat <<EOF
export METRICS_E2E=1
export E2E_PROMETHEUS=http://127.0.0.1:39090
export E2E_VICTORIAMETRICS=http://127.0.0.1:38428
export E2E_ALERTMANAGER=http://127.0.0.1:39093
export E2E_ALERTMANAGER_USER=$AM_USER
export E2E_ALERTMANAGER_PASSWORD=$AM_PASSWORD
export E2E_GRAFANA=http://127.0.0.1:33000
export E2E_GRAFANA_TOKEN_FILE=$(cd "$state" 2>/dev/null && pwd)/grafana-token
EOF
}

down() {
  docker rm -f metrics-e2e-grafana metrics-e2e-renderer metrics-e2e-vm metrics-e2e-prom metrics-e2e-am >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
  rm -f "$state/grafana-token"
}

case "${1:-}" in
  up) up ;;
  env) print_env ;;
  down) down ;;
  *) echo "usage: $0 up|env|down" >&2; exit 2 ;;
esac
