#!/bin/bash
# The engine of "Voice only" in Safari on this Mac (the simulated iPhone has no graphics chip for pages).
cd "$(dirname "$0")/.." || exit 1
mkdir -p /tmp/webt; : > /tmp/webt/log.txt; node web-test/serve.js 8099 > /tmp/webt-server.log 2>&1 & S=$!
sw_vers; system_profiler SPDisplaysDataType 2>/dev/null | grep -iE "chipset|metal|vendor"; defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString
sudo safaridriver --enable; safaridriver -p 4444 > /tmp/driver.log 2>&1 & D=$!
sleep 3
ID=$(curl -s -m 60 -H 'content-type: application/json' -d '{"capabilities":{"alwaysMatch":{"browserName":"safari"}}}' http://localhost:4444/session | tee /tmp/session.json | python3 -c "import json,sys; print(json.load(sys.stdin)['value'].get('sessionId',''))")
[ -n "$ID" ] || { cat /tmp/session.json /tmp/driver.log; kill $S $D; exit 1; }
curl -s -m 60 -H 'content-type: application/json' -d '{"url":"http://localhost:8099/gpu-test.html"}' "http://localhost:4444/session/$ID/url" > /dev/null
for i in $(seq 120); do grep -q "STEP DONE" /tmp/webt/log.txt && break; sleep 2; done
cat /tmp/webt/log.txt | tee /tmp/webt/report.txt; curl -s -m 20 -X DELETE "http://localhost:4444/session/$ID" > /dev/null; kill $S $D
grep -q "STEP DONE" /tmp/webt/log.txt && ! grep -q FAIL /tmp/webt/log.txt
