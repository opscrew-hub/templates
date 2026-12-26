#!/bin/bash
# project.sh <worktree> <template id> <app name>: generated files, then the released core's own planning.
set -e
P=$T/run/$3
mkdir -p "$P"
"$CATALOG/node_modules/.bin/tsx" $T/gen.mts "$1" "$2" "$P"
cd "$P"
# This computer as the target takes no public ports; the test asks them inside the container.
[ $2 != stalwart ] || python3 -I - <<'Y'
import re
p = "opscrew/declared.yaml"; s = open(p, encoding="utf8").read(); n = re.sub(r"(?m)^( *)publicPorts:\n(?:\1(?: +|- ).*\n)+", "", s); print("ports removed", s != n); open(p, "w", encoding="utf8", newline="").write(n)
Y
[ -d .git ] || { git init -q -b main; git remote add origin https://github.com/example/$3.git; git config user.name test; git config user.email test@example.com; git config core.autocrlf false; }
git add -A; git commit -qm files || true
export OPSCREW_HOME=$T/home
cat > $T/run/$3.answers.yaml <<A
provider: localhost
expectedMonthlyUsers: <1k
budgetMonthly: 10 EUR
uptime: standard
dataCriticality: important
A
npx -y opscrew@0.2.17 --version
npx -y opscrew@0.2.17 analyze --no-ai
npx -y opscrew@0.2.17 interview --answers $T/run/$3.answers.yaml
npx -y opscrew@0.2.17 design --option localhost
cat opscrew/plan.yaml
