#!/bin/bash
# run.sh <template> [further command]: plans the template with the released core, deploys it to this
# runner, uses it, restarts it, releases again and restores a dump. Any failed check fails the job.
# T is this folder, CATALOG the catalog under test.
export TREE=$CATALOG; t=$1; more=$2; cd "$T"; log=$T/$t.log
bash project.sh "$CATALOG" $t tfd-$t > project.log 2>&1 || { tail -30 project.log; exit 1; }
bash full3.sh $t 2>&1 | tee $log
[ -z "$more" ] || eval "$more" 2>&1 | tee -a $log
echo; bad=$(grep -E '^FAIL|^NOT healthy|^health [^2]|^second copy: health [^2]|^(release|restore) exit [^0]|^Traceback|Error response from daemon' $log)
[ "$(grep -c '^health 200' $log)" -ge 3 ] || bad="$bad
fewer than three healthy starts"
grep -q "$t end$" $log || bad="$bad
the run didn't reach its end"
echo "$(grep -c '^ok' $log) checks passed"; [ -z "$bad" ] || { echo "Failed:"; echo "$bad" | cut -c1-300; exit 1; }
