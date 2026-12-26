# Shared steps, in the order of the core's own start script (switchCommands).
: "${T:?}"
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' OPSCREW_APPS_DIR=$T/run/apps OPSCREW_EDGE_DIR=$T/run/no-edge
say() { printf '\n### %s %s\n' "$(date +%T)" "$*"; }
render() { # app template port webport
  APP=$1; export COMPOSE_PROJECT_NAME=$1; DIR=$OPSCREW_APPS_DIR/$1
  node $T/render.mjs $T/run/$1 $T/run/$2.vars.json $1:test "$DIR"
  cat > "$DIR/compose.override.yaml" <<O
services:
  app:
    ports: !override ["127.0.0.1:$3:$4"]
networks:
  opscrew-edge: !override
    external: false
O
  cd "$DIR"
  python3 -I -c 'import json, sys
for v in json.load(open(sys.argv[1])).values(): print("::add-mask::" + v)' "../$1.values.json"
}
build() { # the image as the server gets it: the project's Dockerfile, then the core's seal
  docker build -q -t $APP:base $T/run/$APP
  { echo "FROM $APP:base"; for d in $1; do echo "WORKDIR $d"; done; echo "WORKDIR $2"; } > $T/run/$APP.seal
  docker build -q -t $APP:test - < $T/run/$APP.seal
}
init() {
  python3 -I - <<'P'
import json, subprocess
for s in json.load(open("init.json")):
    base = ["docker", "compose", "exec", "-T", s["service"]]
    if subprocess.run(base + s["check"], capture_output=True).returncode == 0: print("init: nothing to do"); continue
    r = subprocess.run(base + s["run"], capture_output=True, text=True); print("init", s["service"], "exit", r.returncode, r.stderr[-300:])
    print("check after:", subprocess.run(base + s["check"], capture_output=True).returncode)
P
}
healthy() { # url host seconds
  for i in $(seq 1 $(($3/3))); do
    code=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: $2" -H 'X-Forwarded-Proto: https' "$1" || true)
    if [ "$code" = 200 ]; then echo "healthy after about $((i*3)) s"; return 0; fi; sleep 3
  done; echo "NOT healthy, last $code"; docker compose ps -a; docker compose logs --tail 60 app; return 1
}
stats() { docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' $(docker compose ps -q); }
