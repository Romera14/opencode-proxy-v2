#!/usr/bin/env bash
# End-to-end harness for opencode-proxy-v2.
# Spins up local mock LLM servers (HTTPS), an HTTP CONNECT proxy and a SOCKS5 proxy,
# then runs `opencode run --standalone` against the plugin and checks where traffic went.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
H="$ROOT/test/harness"
T="$ROOT/test/.tmp"
LLM1_PORT=19814
LLM2_PORT=19816
HTTP_PROXY_PORT=19812
SOCKS_PORT=19815
SOCKS4_PORT=19817

PIDS=()
stop_servers() {
  if [ "${#PIDS[@]}" -gt 0 ]; then
    for pid in "${PIDS[@]}"; do kill "$pid" 2>/dev/null || true; done
    wait 2>/dev/null || true
  fi
  PIDS=()
}
cleanup() {
  stop_servers
}
trap cleanup EXIT

reset_servers() {
  stop_servers
  sleep 0.3
  rm -rf "$T/data" "$T/cache" "$T/state" "$T/work"
  mkdir -p "$T/cfg/opencode" "$T/work"
  rm -f "$T"/*.log
}

start_servers() {
  local http_auth="${1:-}" socks_auth="${2:-}" http_tls="${3:-0}"
  python3 "$H/mock_llm.py" "$LLM1_PORT" "$T/cert.pem" "$T/key.pem" LLM1 >"$T/llm1.log" 2>&1 & PIDS+=("$!")
  python3 "$H/mock_llm.py" "$LLM2_PORT" "$T/cert.pem" "$T/key.pem" LLM2 >"$T/llm2.log" 2>&1 & PIDS+=("$!")
  local http_args=("$HTTP_PROXY_PORT")
  if [ -n "$http_auth" ]; then http_args+=("$http_auth"); else http_args+=("-"); fi
  if [ "$http_tls" = "1" ]; then http_args+=("$T/cert.pem" "$T/key.pem"); fi
  python3 "$H/mock_http_proxy.py" "${http_args[@]}" >"$T/httpproxy.log" 2>&1 & PIDS+=("$!")
  if [ -n "$socks_auth" ]; then
    python3 "$H/mock_socks5.py" "$SOCKS_PORT" "$socks_auth" >"$T/socks.log" 2>&1 & PIDS+=("$!")
  else
    python3 "$H/mock_socks5.py" "$SOCKS_PORT" >"$T/socks.log" 2>&1 & PIDS+=("$!")
  fi
  sleep 0.8
}

start_socks4() {
  python3 "$H/mock_socks4.py" "$SOCKS4_PORT" >"$T/socks4.log" 2>&1 & PIDS+=("$!")
  sleep 0.3
}

write_config() {
  cat >"$T/cfg/opencode/opencode.jsonc" <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "plugins": ["$ROOT"],
  "providers": {
    "mockA": {
      "package": "@opencode/ai/providers/openai-compatible",
      "name": "MockA",
      "settings": { "baseURL": "https://127.0.0.1:$LLM1_PORT/v1", "apiKey": "x" },
      "models": { "m": { "name": "Mock M" } }
    },
    "mockB": {
      "package": "@opencode/ai/providers/openai-compatible",
      "name": "MockB",
      "settings": { "baseURL": "https://127.0.0.1:$LLM2_PORT/v1", "apiKey": "x" },
      "models": { "m": { "name": "Mock M" } }
    }
  }
}
EOF
}

write_proxy_config() {
  printf '%s\n' "$1" >"$T/cfg/opencode/proxy.json"
}

wait_for() {
  local file="$1" pattern="$2" timeout="${3:-15}"
  for _ in $(seq 1 $((timeout * 10))); do
    if grep -aq "$pattern" "$file" 2>/dev/null; then return 0; fi
    sleep 0.1
  done
  return 1
}

run_case() {
  local model="$1" msg="$2" logfile="$3"
  (
    cd "$T/work"
    NODE_EXTRA_CA_CERTS="$T/cert.pem" \
    XDG_CONFIG_HOME="$T/cfg" XDG_DATA_HOME="$T/data" XDG_CACHE_HOME="$T/cache" XDG_STATE_HOME="$T/state" \
    opencode run --standalone --print-logs --model "$model" "$msg" >"$logfile" 2>&1
  ) &
  local pid=$!
  if ! wait_for "$logfile" "pong from" 15; then
    echo "  ! no model reply within 15s; log tail:"
    tail -20 "$logfile" | sed 's/^/    /'
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    return 1
  fi
  sleep 0.5
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
}

PASS=0
FAIL=0
check() {
  local desc="$1"; shift
  if "$@"; then echo "  ok: $desc"; PASS=$((PASS + 1)); else echo "  FAIL: $desc"; FAIL=$((FAIL + 1)); fi
}
has() { grep -aq "$2" "$1"; }
has_fixed() { grep -aFq "$2" "$1"; }
lacks() { ! grep -aq "$2" "$1"; }

# Prepare TLS cert once.
mkdir -p "$T"
if [ ! -f "$T/cert.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/key.pem" -out "$T/cert.pem" -days 30 \
    -subj "/CN=Mock LLM" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1
fi

echo "Scenario 1: HTTP proxy"
reset_servers; write_config; write_proxy_config '{"debug": true, "mockA": "http://127.0.0.1:'$HTTP_PROXY_PORT'"}'
start_servers
run_case mockA/m "hello" "$T/run1.log"
check "model replied through proxy" has_fixed "$T/run1.log" "pong from LLM1"
check "HTTP proxy received CONNECT" has "$T/httpproxy.log" "HTTPPROXY CONNECT 127.0.0.1:$LLM1_PORT"
check "SOCKS proxy not used" lacks "$T/socks.log" "SOCKS5 CONNECT"
check "plugin debug route logged" has_fixed "$T/run1.log" "[opencode-proxy] mockA:"

echo "Scenario 2: per-provider HTTP (auth) + SOCKS5 (auth)"
reset_servers; write_config
write_proxy_config '{"debug": true, "mockA": "http://user:pass@127.0.0.1:'$HTTP_PROXY_PORT'", "mockB": "socks5://user:pass@127.0.0.1:'$SOCKS_PORT'"}'
start_servers "user:pass" "user:pass"
run_case mockA/m "hello A" "$T/run2a.log"
check "mockA replied via HTTP proxy" has_fixed "$T/run2a.log" "pong from LLM1"
run_case mockB/m "hello B" "$T/run2b.log"
check "mockB replied via SOCKS5 proxy" has_fixed "$T/run2b.log" "pong from LLM2"
check "HTTP proxy tunneled only LLM1" bash -c "grep -aq 'HTTPPROXY CONNECT 127.0.0.1:$LLM1_PORT' '$T/httpproxy.log' && ! grep -aq 'HTTPPROXY CONNECT 127.0.0.1:$LLM2_PORT' '$T/httpproxy.log'"
check "SOCKS5 tunneled only LLM2" bash -c "grep -aq 'SOCKS5 CONNECT 127.0.0.1:$LLM2_PORT' '$T/socks.log' && ! grep -aq 'SOCKS5 CONNECT 127.0.0.1:$LLM1_PORT' '$T/socks.log'"

echo "Scenario 3: unconfigured provider connects directly"
reset_servers; write_config; write_proxy_config '{"debug": true, "mockA": "http://127.0.0.1:'$HTTP_PROXY_PORT'"}'
start_servers
run_case mockB/m "hello direct" "$T/run3.log"
check "mockB replied directly" has_fixed "$T/run3.log" "pong from LLM2"
check "no CONNECT for direct provider" lacks "$T/httpproxy.log" "HTTPPROXY CONNECT"
check "no SOCKS for direct provider" lacks "$T/socks.log" "SOCKS5 CONNECT"

echo "Scenario 4: default fallback proxy"
reset_servers; write_config; write_proxy_config '{"debug": true, "default": "socks5://127.0.0.1:'$SOCKS_PORT'"}'
start_servers
run_case mockB/m "hello default" "$T/run4.log"
check "mockB replied via default SOCKS5" has_fixed "$T/run4.log" "pong from LLM2"
check "SOCKS5 used for default" has "$T/socks.log" "SOCKS5 CONNECT 127.0.0.1:$LLM2_PORT"

echo "Scenario 5: HTTPS proxy (TLS to the proxy itself)"
reset_servers; write_config; write_proxy_config '{"debug": true, "mockA": "https://127.0.0.1:'$HTTP_PROXY_PORT'"}'
start_servers "" "" 1
run_case mockA/m "hello tls proxy" "$T/run5.log"
check "mockA replied via HTTPS proxy" has_fixed "$T/run5.log" "pong from LLM1"
check "HTTPS proxy received CONNECT" has "$T/httpproxy.log" "HTTPPROXY CONNECT 127.0.0.1:$LLM1_PORT"
check "plugin debug route logged" has_fixed "$T/run5.log" "[opencode-proxy] mockA:"

echo "Scenario 6: SOCKS4 proxy"
reset_servers; write_config; write_proxy_config '{"debug": true, "mockA": "socks4://127.0.0.1:'$SOCKS4_PORT'"}'
start_servers; start_socks4
run_case mockA/m "hello socks4" "$T/run6.log"
check "mockA replied via SOCKS4" has_fixed "$T/run6.log" "pong from LLM1"
check "SOCKS4 proxy tunneled to LLM1" has "$T/socks4.log" "SOCKS4 CONNECT 127.0.0.1:$LLM1_PORT"
check "HTTP proxy not used for SOCKS4" lacks "$T/httpproxy.log" "HTTPPROXY CONNECT"

echo
echo "Passed: $PASS, Failed: $FAIL"
[ "$FAIL" -eq 0 ]
