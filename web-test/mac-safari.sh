#!/bin/bash
# The engine of "Voice only" in Safari on this Mac (the simulated iPhone has no graphics chip for pages).
cd "$(dirname "$0")/.." || exit 1
mkdir -p /tmp/webt; : > /tmp/webt/log.txt; node web-test/serve.js 8099 > /tmp/webt-server.log 2>&1 & S=$!
sw_vers; system_profiler SPDisplaysDataType 2>/dev/null | grep -iE "chipset|metal|vendor"; defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString
for i in $(seq 240); do      # its first start here can take minutes
  [ $((i % 60)) = 1 ] && ! grep -q "STEP RUN" /tmp/webt/log.txt && open -a Safari "http://localhost:8099/gpu-test.html"
  grep -q "STEP DONE" /tmp/webt/log.txt && break; sleep 2
done
tee /tmp/webt/report.txt < /tmp/webt/log.txt; tail -n 5 /tmp/webt-server.log; screencapture -x /tmp/webt/mac.png; kill $S; pkill -x Safari
grep -q "STEP DONE" /tmp/webt/log.txt && ! grep -q FAIL /tmp/webt/log.txt
