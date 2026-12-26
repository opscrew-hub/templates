#!/bin/bash
# Runs Ollama on the loopback address and HAProxy, which asks for the API key, in front of it. When
# either one ends, the container ends too, and Docker starts it again.
set -eu

key="${OLLAMA_PROXY_KEY:-}"
if [ "${#key}" -lt 16 ]; then
  echo "error: OLLAMA_PROXY_KEY must be set, with at least 16 characters" >&2
  exit 1
fi

# Ollama doesn't need the key, so it doesn't get it.
env -u OLLAMA_PROXY_KEY /bin/ollama serve &
ollama=$!
# HAProxy with the libraries it came with, by their own loader (Dockerfile).
/opt/haproxy/ld.so --library-path /opt/haproxy /opt/haproxy/haproxy -db -f /etc/haproxy.cfg &
proxy=$!

trap 'kill "$ollama" "$proxy" 2>/dev/null || true; wait; exit 0' TERM INT
wait -n || true
echo "error: Ollama or HAProxy ended" >&2
kill "$ollama" "$proxy" 2>/dev/null || true
wait || true
exit 1
