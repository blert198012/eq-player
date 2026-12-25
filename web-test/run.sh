#!/bin/bash
# Runs web-test on an iPhone simulator of this Mac.
cd "$(dirname "$0")/.." || exit 1
UDID=$(xcrun simctl list devices available -j | python3 -c "import json,sys; d=json.load(sys.stdin)['devices']; l=[(r,x) for r in sorted(d) if 'iOS' in r for x in d[r] if x['name'].startswith('iPhone') and 'Pro' in x['name'] and 'Max' not in x['name']]; print(l[-1][1]['udid']); print(l[-1][1]['name'], l[-1][0], file=sys.stderr)")
rm -rf /tmp/webt; mkdir -p /tmp/webt
AUTO= node web-test/serve.js 8099 > /tmp/webt-server.log 2>&1 & S=$!
xcrun simctl bootstatus "$UDID" -b > /dev/null
crashes() {      # what crashed since the last time, and where
  python3 - <<'END'
import glob, json, os
seen = '/tmp/webt/crashes'; old = open(seen).read().split('\n') if os.path.exists(seen) else []
fs = [f for f in sorted(glob.glob(os.path.expanduser('~/Library/Logs/DiagnosticReports/*.ips')), key=os.path.getmtime) if f not in old]
open(seen, 'w').write('\n'.join(old + fs)); other = {}
for f in fs:
    try:
        j = json.loads(open(f).read().split('\n', 1)[1]); name = j.get('procName', '?')
        if not any(x in name for x in ('WebKit', 'Safari', 'Web', 'mediaserver', 'audio')): other[name] = other.get(name, 0) + 1; continue
        fr = j.get('lastExceptionBacktrace') or j['threads'][j['faultingThread']]['frames']
        print('[crash]', name, j.get('captureTime', '')[11:19], 'started', j.get('procLaunch', '')[11:19], j.get('exception', {}).get('type'), j.get('termination', {}).get('indicator'), str(j.get('asi', ''))[:300])
        print('        ' + ' < '.join(x.get('symbol', '?')[:60] for x in fr[:18]))
    except Exception as e: print('[crash]', os.path.basename(f), e)
if other: print('[crash] of the Mac itself:', ', '.join(f'{k} {v}x' for k, v in other.items()))
END
}
part() {      # part NAME [AUTO]: one test, with the page's own report
  echo "=== $1"; : > /tmp/webt/log.txt
  perl -e 'alarm shift; exec @ARGV' "$2" xcodebuild test-without-building -project web-test/WebTest.xcodeproj -scheme WebTest -destination "id=$UDID" -derivedDataPath build-web -parallel-testing-enabled NO "-only-testing:WebTests/WebTests/$1" > "$1.log" 2>&1
  grep -qE "Test Case .* passed" "$1.log" || bad="$bad $1"; grep -q "FAIL" /tmp/webt/log.txt && bad="$bad $1(page)"
  crashes
  grep -E "error:|\[look\]|Test Case .*(passed|failed)" "$1.log" | cut -c1-900; echo "--- the page says:"; cut -c1-300 /tmp/webt/log.txt
  { echo "=== $1"; grep -E "ok  |FAIL|STEP|took|answered|no sound|the page is" /tmp/webt/log.txt | cut -c1-200; } >> /tmp/webt/report.txt     # said again by the next step: GitHub drops the end of a failed one's log
}
xcodebuild build-for-testing -project web-test/WebTest.xcodeproj -scheme WebTest -destination "id=$UDID" -derivedDataPath build-web CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO > build.log 2>&1 \
  || { grep -E "error:" build.log | sort -u | head -20; tail -n 20 build.log; exit 1; }
yt() { kill $S 2>/dev/null; AUTO=yt node web-test/serve.js 8099 > /tmp/webt-server.log 2>&1 & S=$!; sleep 2; }
taps() { kill $S 2>/dev/null; AUTO=taps node web-test/serve.js 8099 > /tmp/webt-server.log 2>&1 & S=$!; sleep 2; }
if [ -n "$ONLY" ]; then [ "$ONLY" = test5YouTube ] && yt; [ "$ONLY" = test9Taps ] && taps; for t in $ONLY; do part "$t" 1500; done; [ -z "$bad" ] && echo "RESULT: $ONLY passed" || echo "RESULT: failed:$bad"; kill $S; [ -z "$bad" ]; exit; fi
part test1Look 700          # the first test also waits for the simulator to wake up
part test2Safari 900
part test4Bar 900
kill $S; AUTO=1 node web-test/serve.js 8099 > /tmp/webt-server.log 2>&1 & S=$!      # a Home Screen app always opens the plain address
sleep 2; part test3HomeScreen 800
yt; part test5YouTube 800
taps; part test9Taps 1500
part test6SoundCloud 600
part test7SoundCloudApp 600
kill $S 2>/dev/null
sleep 2; [ -z "$bad" ] && echo "RESULT: everything passed" | tee -a /tmp/webt/report.txt || { echo "RESULT: failed:$bad" | tee -a /tmp/webt/report.txt; sleep 2; exit 1; }
