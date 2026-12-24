#!/bin/bash
# Runs web-test on an iPhone simulator of this Mac.
cd "$(dirname "$0")/.." || exit 1
UDID=$(xcrun simctl list devices available -j | python3 -c "import json,sys; d=json.load(sys.stdin)['devices']; l=[(r,x) for r in sorted(d) if 'iOS' in r for x in d[r] if x['name'].startswith('iPhone') and 'Pro' in x['name'] and 'Max' not in x['name']]; print(l[-1][1]['udid']); print(l[-1][1]['name'], l[-1][0], file=sys.stderr)")
rm -rf /tmp/webt; mkdir -p /tmp/webt
AUTO= node web-test/serve.js 8099 > /tmp/webt-server.log 2>&1 & S=$!
xcrun simctl bootstatus "$UDID" -b > /dev/null
part() {      # part NAME [AUTO]: one test, with the page's own report
  echo "=== $1"; : > /tmp/webt/log.txt
  perl -e 'alarm shift; exec @ARGV' "$2" xcodebuild test-without-building -project web-test/WebTest.xcodeproj -scheme WebTest -destination "id=$UDID" -derivedDataPath build-web -parallel-testing-enabled NO "-only-testing:WebTests/WebTests/$1" > "$1.log" 2>&1
  grep -qE "Test Case .* passed" "$1.log" || bad="$bad $1"; grep -q "FAIL" /tmp/webt/log.txt && bad="$bad $1(page)"
  grep -E "error:|\[look\]|Test Case .*(passed|failed)" "$1.log" | cut -c1-900; echo "--- the page says:"; cut -c1-300 /tmp/webt/log.txt
}
xcodebuild build-for-testing -project web-test/WebTest.xcodeproj -scheme WebTest -destination "id=$UDID" -derivedDataPath build-web CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO > build.log 2>&1 \
  || { grep -E "error:" build.log | sort -u | head -20; tail -n 20 build.log; exit 1; }
part test1Look 700          # the first test also waits for the simulator to wake up
part test2Safari 700
kill $S; AUTO=1 node web-test/serve.js 8099 > /tmp/webt-server.log 2>&1 & S=$!      # a Home Screen app always opens the plain address
sleep 2; part test3HomeScreen 800
kill $S 2>/dev/null
sleep 2; [ -z "$bad" ] && echo "RESULT: everything passed" || { echo "RESULT: failed:$bad"; sleep 2; exit 1; }
