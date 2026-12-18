#!/usr/bin/env bash
# Checks how fast a running RDE server is and how much memory its container uses, for example on a
# Raspberry Pi 5 with the small profile (docs/measurements.md, "Raspberry Pi 5, small profile").
# Usage: docker/measure/server_check.sh <base_url> <session_name> [container]
#   base_url      address of the server, for example http://localhost:8080
#   session_name  name of a session of its data folder, as the session list shows it
#   container     container name for docker stats. Default rde (the name ./run.sh gives it)
#
# It ingests the session (again when it is ingested already: saved workspaces are kept), then
# sends every query RUNS times, one after the other, and prints the median and the maximum time.
# One request of each kind is sent before and not counted. Memory is read with docker stats about
# every second into a CSV file whose path is printed; a peak between two samples is missed.
#
# For a container on another machine set DOCKER_HOST, for example DOCKER_HOST=ssh://pi@raspberrypi.
# Needs bash, curl, docker and GNU awk, grep, sed, sort, date and mktemp (Linux; macOS tools differ). Exit codes: 0 ok, 1 a request or
# the ingest failed, 2 wrong arguments.
set -euo pipefail
export LC_ALL=C                  # times with a decimal point, whatever the locale of the caller

RUNS=10                          # timed requests per query
PIXEL_WIDTH=1200                 # width of the plot the queries ask for, in pixels (drives downsampling)
INGEST_TIMEOUT_S=3600            # give up when the ingest takes longer than this
POLL_S=0.2                       # pause between two looks at the ingest state, so the precision of its time
STATS_S=1                        # pause between two memory samples
SLACK_NS=512                     # the window is this much longer than the session, as in the web UI

if [ $# -lt 2 ] || [ $# -gt 3 ]; then
  echo "usage: docker/measure/server_check.sh <base_url> <session_name> [container]" >&2
  exit 2
fi
BASE="${1%/}/api/v1"
NAME="$2"
CONTAINER="${3:-rde}"

die() {
  echo "server_check: $*" >&2
  exit 1
}

TMP="$(mktemp -d)"
CSV="$(mktemp "${TMPDIR:-/tmp}/server_check.XXXXXX.csv")"
STATS_PID=""
DONE=""
cleanup() {
  if [ -n "$STATS_PID" ]; then kill "$STATS_PID" 2>/dev/null || true; fi
  # On a failure the samples are kept when there are any: a container killed for lack of memory
  # fails a query, and the climb before it is what the check is for.
  if [ -z "$DONE" ]; then
    if [ "$(wc -l <"$CSV" 2>/dev/null || echo 0)" -gt 1 ]; then
      echo "server_check: memory samples so far: $CSV" >&2
    else
      rm -f "$CSV"
    fi
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT

# request <method> <path> [body file]: the answer goes to $TMP/answer, the seconds to stdout.
request() {
  local method="$1" path="$2" out status
  local args=(-sS -o "$TMP/answer" -w '%{http_code} %{time_total}' -X "$method")
  if [ -n "${3:-}" ]; then args+=(-H 'Content-Type: application/json' --data-binary "@$3"); fi
  out="$(curl "${args[@]}" "$BASE$path")" || die "$method $path: no answer from $BASE"
  status="${out%% *}"
  case "$status" in
    2??) echo "${out#* }" ;;
    *) die "$method $path: status $status: $(head -c 500 "$TMP/answer")" ;;
  esac
}

# session_row: the entry of the session in the list, one line of JSON. Entries start with "key".
session_row() {
  request GET /sessions >/dev/null
  sed 's/{"key":/\n&/g' "$TMP/answer" | grep -F "\"name\":\"$NAME\"" | head -n 1 || true
}

# first_number <field> <file>: the first value of a numeric field.
first_number() {
  { grep -oE "\"$1\":-?[0-9]+" "$2" || true; } | head -n 1 | cut -d: -f2
}

# view_of <id> <file>: the JSON object of the view with this id, or of the first of its copies when
# the template repeats it per topic (<id>__<topic>). Found by counting braces outside of strings.
# Empty when there is none.
view_of() {
  awk -v id="$1" '
    { text = text $0 }
    END {
      at = match(text, "[{]\"spec_version\":1,\"id\":\"" id "(\"|__)")
      if (at == 0) exit
      for (i = at; i <= length(text); i++) {
        c = substr(text, i, 1)
        if (escaped) { escaped = 0; continue }
        if (in_string) { if (c == "\\") escaped = 1; else if (c == "\"") in_string = 0; continue }
        if (c == "\"") in_string = 1
        else if (c == "{") depth++
        else if (c == "}" && --depth == 0) { print substr(text, at, i - at + 1); exit }
      }
    }' "$2"
}

# bound_view <template> <view id>: the view as the template binds it to this session.
bound_view() {
  local view
  request POST "/sessions/$KEY/templates/$1/bind" >/dev/null
  view="$(view_of "$2" "$TMP/answer")"
  if [ -z "$view" ]; then die "template $1 has no view $2 for this session (topics missing?)"; fi
  echo "$view"
}

# query_body <file> <view>: writes a QueryRequest over the whole session.
query_body() {
  printf '{"view":%s,"window":{"t0_ns":%s,"t1_ns":%s},"pixel_width":%s,"conditions":[]}' \
    "$2" "$T0" "$T1" "$PIXEL_WIDTH" >"$1"
}

# measure <label> <method> <path> [body file]: one warm up, then RUNS timed requests.
measure() {
  local label="$1" i
  shift
  request "$@" >/dev/null
  for ((i = 0; i < RUNS; i++)); do request "$@"; done | sort -n >"$TMP/times"
  awk -v label="$label" '
    { t[NR] = $1 }
    END {
      median = NR % 2 ? t[(NR + 1) / 2] : (t[NR / 2] + t[NR / 2 + 1]) / 2
      printf "%-34s %10.3f %10.3f\n", label, median, t[NR]
    }' "$TMP/times"
}

# memory_mib: what docker stats says the container uses now, in MiB.
memory_mib() {
  docker stats --no-stream --format '{{.MemUsage}}' "$CONTAINER" | awk '
    {
      value = $1 + 0; unit = $1; sub(/^[0-9.]+/, "", unit)
      scale["B"] = 1 / 1048576; scale["KiB"] = 1 / 1024; scale["MiB"] = 1; scale["GiB"] = 1024
      if (!(unit in scale)) exit 1
      printf "%.1f\n", value * scale[unit]
    }'
}

sample_memory() {
  local mib
  while true; do
    if mib="$(memory_mib 2>/dev/null)"; then echo "$(date +%s),$mib" >>"$CSV"; fi
    sleep "$STATS_S"
  done
}

ROW="$(session_row)"
if [ -z "$ROW" ]; then die "the server lists no session $NAME"; fi
KEY="$(sed -E 's/^\{"key":"([^"]*)".*/\1/' <<<"$ROW")"
memory_mib >/dev/null || die "docker stats cannot read the container $CONTAINER (see DOCKER_HOST above)"

echo "time_s,memory_mib" >"$CSV"
sample_memory &
STATS_PID=$!

# When another client queued an ingest of this session already, the POST changes nothing and the
# time below is that of the other ingest, from this point on.
started="$(date +%s.%N)"
request POST "/sessions/$KEY/ingest" >/dev/null
while true; do
  ROW="$(session_row)"
  now="$(date +%s.%N)"
  seconds="$(awk -v a="$started" -v b="$now" 'BEGIN { printf "%.1f", b - a }')"
  case "$ROW" in
    *'"status":{"type":"ingested"'*) break ;;
    *'"status":{"type":"ingesting"'*) ;;
    *) die "the ingest did not finish: $(grep -oE '"status":\{[^}]*\}' <<<"$ROW" || echo "session gone")" ;;
  esac
  if [ "${seconds%.*}" -ge "$INGEST_TIMEOUT_S" ]; then die "the ingest runs for more than $INGEST_TIMEOUT_S s"; fi
  sleep "$POLL_S"
done
size="$(first_number size_bytes <(echo "$ROW"))"

request GET "/sessions/$KEY/schema" >/dev/null
T0="$(first_number start_ns "$TMP/answer")"
T1="$(first_number end_ns "$TMP/answer")"
if [ -z "$T0" ] || [ -z "$T1" ]; then die "the schema has no start_ns and end_ns"; fi
T1=$((T1 + SLACK_NS))

query_body "$TMP/series.json" '{"spec_version":1,"id":"v_series","kind":"timeseries","title":"","encodings":{"y":[{"field":"vesc1_current.data"}]},"align":null,"filters":[],"ignore_workspace_conditions":false,"time":{"scope":"global"},"style":{}}'
heat="$(bound_view radio_coverage v_heat)"
kpis="$(bound_view health_check v_kpis)"
query_body "$TMP/heat.json" "$heat"
query_body "$TMP/kpis.json" "$kpis"

echo "session $NAME, $size bytes"
echo "ingest $seconds s"
printf '%-34s %10s %10s\n' "$RUNS runs each, seconds" median max
measure "time series, vesc1_current.data" POST "/sessions/$KEY/query" "$TMP/series.json"
measure "map 2D, heatmap of radio signal" POST "/sessions/$KEY/query" "$TMP/heat.json"
measure "summary, key figures" POST "/sessions/$KEY/query" "$TMP/kpis.json"
measure "bind template health_check" POST "/sessions/$KEY/templates/health_check/bind"
measure "GET schema" GET "/sessions/$KEY/schema"

kill "$STATS_PID" 2>/dev/null || true
wait "$STATS_PID" 2>/dev/null || true
STATS_PID=""
# one more sample, so a short check has one after its queries
mib="$(memory_mib)"
echo "$(date +%s),$mib" >>"$CSV"
awk -F, 'NR > 1 && $2 > peak { peak = $2 } END { printf "peak memory %.0f MiB (%d samples)\n", peak, NR - 1 }' "$CSV"
echo "memory samples: $CSV"
DONE=1
