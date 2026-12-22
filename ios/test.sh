#!/bin/bash
# Tests the app on an iPhone simulator. Both build services use this (.github/workflows/ios.yml, codemagic.yaml).
#   ios/test.sh build    builds the app and its tests for the simulator
#   ios/test.sh sound    starts the simulator and finds out whether it can play sound on this Mac
#   ios/test.sh unit     playback, the EQ and saving
#   ios/test.sh ui       uses the app like a person
#   ios/test.sh result   a short summary; fails unless "unit" passed
cd "$(dirname "$0")/.." || exit 1
T=/tmp/eqp; mkdir -p $T /tmp/eqp-shots
UDID=$(cat $T/udid 2>/dev/null)
[ -d "${TMPDIR:-/tmp}" ] || mkdir -p "$TMPDIR"          # xcodebuild can't save its results without it
SILENT=/tmp/eqp-silent          # the app and its tests look for this file (Player.silent)

limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }          # limit SECONDS COMMAND
boot() { limit 400 xcrun simctl bootstatus "$UDID" -b > /dev/null; }
started() { grep -qiE "test case .* started" "$1.log"; }

# tests WHICH LOG : runs tests, but not longer than 20 minutes, or 6 if none has started
tests() {
  xcodebuild test-without-building -project ios/EQPlayer.xcodeproj -scheme EQPlayer -destination "id=$UDID" \
    -derivedDataPath build-sim -parallel-testing-enabled NO "-only-testing:$1" > "$2.log" 2>&1 &
  local p=$! i code stopped=
  for i in $(seq 120); do
    sleep 10; kill -0 $p 2>/dev/null || break
    if [ "$i" -ge 36 ] && ! started "$2"; then echo "no test started in 6 minutes"; break; fi
  done
  kill $p 2>/dev/null && stopped=1; wait $p 2>/dev/null; code=$?
  [ -z "$stopped" ] || return 1
  # xcodebuild also fails when it can't save its own report, so the tests' own count decides.
  [ $code -eq 0 ] || { grep -E "Executed [0-9]+ tests?, with" "$2.log" | tail -n 1 | grep -qE "[ ]0 failures" \
    && ! grep -qiE "test case .* failed|encountered an error|Restarting after" "$2.log"; }
}

# suite WHICH LOG : the same, with a second try if the tests never started, and a list of what happened
suite() {
  local try code
  for try in 1 2; do
    tests "$1" "$2"; code=$?
    started "$2" && break
    echo "try $try: the tests did not start"; xcrun simctl shutdown "$UDID"; boot
  done
  if [ $code -eq 0 ]; then echo passed; elif started "$2"; then echo failed; else echo "not started"; fi > "$T/$2"
  grep -iE "error:|test case .*(passed|failed|skipped)|\[(note|screen|player|songs|keeper)\]|Executed" "$2.log" | cut -c1-300 | tail -n 100
  echo "$1: $(cat "$T/$2")"
  [ $code -eq 0 ]
}

case "$1" in
build)
  UDID=$(xcrun simctl list devices available -j | python3 -c "import json,sys; d=json.load(sys.stdin)['devices']; l=[x for r in sorted(d) if 'iOS' in r for x in d[r] if x['name'].startswith('iPhone') and 'Pro' in x['name'] and 'Max' not in x['name']]; print(l[-1]['udid']); print(l[-1]['name'], file=sys.stderr)")
  echo "$UDID" > $T/udid
  compile() {
    xcodebuild build-for-testing -project ios/EQPlayer.xcodeproj -scheme EQPlayer -destination "id=$UDID" \
      -derivedDataPath build-sim COMPILER_INDEX_STORE_ENABLE=NO "$@" > sim.log 2>&1
  }
  # Macs with Apple chips only run signed code; "-" signs it for this Mac, without an account.
  compile CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO || compile CODE_SIGNING_ALLOWED=NO \
    || { grep -E "error:" sim.log | sort -u | head -30; tail -n 20 sim.log; echo "RESULT: the tests did not build"; exit 1; }
  ;;
sound)
  rm -f $SILENT $T/unit $T/ui
  works() { tests EQPlayerTests/SoundCheck sound && grep -qiE "test case .*testSoundOutput.* passed" sound.log; }
  system_profiler SPAudioDataType | grep -E "^ {8}[^ ]|Output Channels|Default Output"
  boot
  if works; then echo "Sound: works"
  else
    echo "Sound: no answer. Restarting the sound system and the simulator."
    xcrun simctl shutdown "$UDID"; sudo -n killall coreaudiod; sleep 10; boot; sleep 20
    if works; then echo "Sound: works after a restart"
    else touch $SILENT; echo "Sound: doesn't work on this Mac. The app will play into a silent stand-in."; fi
  fi
  touch $T/checked
  ;;
unit) suite EQPlayerTests unit ;;
ui) suite EQPlayerUITests ui ;;
result)
  for l in unit ui; do
    case "$(cat $T/$l 2>/dev/null)" in
      failed) grep -E "error:" $l.log | sed -E 's/^.*\/([A-Za-z]+\.swift)/\1/' | sort -u | cut -c1-260 | head -n 6 ;;
      "not started") grep -iE "encountered an error|crash|timed out|unable to|failed to|not found|reason" $l.log | sort -u | cut -c1-260 | head -n 6 ;;
    esac
  done
  # The last crash, leaving out the ones from trying the sound.
  python3 - <<'END'
import glob, json, os
since = os.path.getmtime('/tmp/eqp/checked') if os.path.exists('/tmp/eqp/checked') else 0
fs = sorted((f for f in glob.glob(os.path.expanduser('~/Library/Logs/DiagnosticReports/EQPlayer*.ips')) if os.path.getmtime(f) > since), key=os.path.getmtime)
for f in fs[-1:]:
    try:
        j = json.loads(open(f).read().split('\n', 1)[1])
        print('CRASH', j.get('exception', {}).get('type'), j.get('termination', {}).get('indicator'), str(j.get('asi', ''))[:300])
        fr = j.get('lastExceptionBacktrace') or j['threads'][j['faultingThread']]['frames']
        print(' < '.join(x.get('symbol', '?')[:40] for x in fr[:14]))
    except Exception as e: print('CRASH report', f, e)
END
  grep -hoE "\[note\] .*" unit.log | cut -c8-170 | sort -u
  grep -hE "Executed [0-9]+ tests?" unit.log | tail -n 1 | sed 's/^[[:space:]]*//'
  U=$(cat $T/unit 2>/dev/null || echo "not started"); P=$(cat $T/ui 2>/dev/null || echo "not started")
  [ -f $SILENT ] && echo "Sound: silent stand-in. Not checked: sound coming out, and music outside the app." || echo "Sound: real"
  echo "Playback, EQ and saving: $U"
  echo "Using the app like a person: $P"
  [ "$U" = passed ]
  ;;
*) echo "test.sh build | sound | unit | ui | result"; exit 2 ;;
esac
