docker run --rm -i --network $id-edge --network bridge --add-host $host:203.0.113.2 -e HOST=$host -e LOGIN=$user -e FIRST="$first" -v "$T/browser.mjs:/work/browser.mjs:ro" -w /work \
  mcr.microsoft.com/playwright:v1.56.0-noble sh -c 'cp browser.mjs /tmp/ && cd /tmp && npm init -y > /dev/null && npm i --silent playwright@1.56.0 > /dev/null 2>&1; node browser.mjs' || failed=1
