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
PAGE=/tmp/eqp-shots/page.log    # what the page received, written by the app (WebViewController.listen)

limit() { perl -e 'alarm shift; exec @ARGV' "$@"; }          # limit SECONDS COMMAND
boot() { limit 400 xcrun simctl bootstatus "$UDID" -b > /dev/null; }
started() { grep -qiE "test case .* started" "$1.log"; }

# tests WHICH LOG [START] : runs tests, but not longer than 20 minutes, or START minutes (6) if none has started
tests() {
  xcodebuild test-without-building -project ios/EQPlayer.xcodeproj -scheme EQPlayer -destination "id=$UDID" \
    -derivedDataPath build-sim -parallel-testing-enabled NO "-only-testing:$1" > "$2.log" 2>&1 &
  local p=$! i code stopped= start=${3:-6}
  for i in $(seq 120); do
    sleep 10; kill -0 $p 2>/dev/null || break
    if [ "$i" -ge $((start * 6)) ] && ! started "$2"; then echo "no test started in $start minutes"; break; fi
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
  if ! started "$2"; then code=1; echo "not started"; elif [ $code -eq 0 ]; then echo passed; else echo failed; fi > "$T/$2"
  grep -iE "error:|test case .*(passed|failed|skipped)|\[(note|screen|player|songs|keeper)\]|Executed|Restarting after" "$2.log" | cut -c1-300 | tail -n 200
  [ $code -eq 0 ] || grep -E "^ *t = " "$2.log" | tail -n 30 | cut -c1-200      # what the test did last
  echo "$1: $(cat "$T/$2")"
  [ $code -eq 0 ]
}

# The simulator's sound system didn't answer, so Apple's code ended the app (_ReportRPCTimeout), and no test failed.
# A slow Mac needs minutes to write that report.
soundlost() {
  grep -qiE "Restarting after|encountered an error" unit.log && ! grep -qiE "test case .* failed|\.swift:[0-9]+: error:" unit.log || return 1
  local i
  for i in $(seq 40); do
    find ~/Library/Logs/DiagnosticReports -name 'EQPlayer*.ips' -newer $T/checked -exec grep -l "_ReportRPCTimeout" {} + 2>/dev/null | grep -q . && return 0
    sleep 15
  done
  return 1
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
  rm -f $SILENT $T/unit $T/ui $T/again
  works() { tests EQPlayerTests/SoundCheck sound 10 && grep -qiE "test case .*testSoundOutput.* passed" sound.log; }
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
unit)
  rm -f $T/again
  if ! suite EQPlayerTests unit; then
    soundlost || exit 1
    echo "The simulator's sound system stopped answering and ended the app. Running all of these tests again, once."
    touch $T/again; cp unit.log unit-first.log
    xcrun simctl shutdown "$UDID"; boot; suite EQPlayerTests unit
  fi ;;
ui) rm -f $PAGE; suite EQPlayerUITests ui ;;
result)
  for l in unit ui; do
    case "$(cat $T/$l 2>/dev/null)" in
      failed) grep -E "error:" $l.log | sed -E 's/^.*\/([A-Za-z]+\.swift)/\1/' | sort -u | cut -c1-260 | head -n 6 ;;
      "not started") grep -iE "encountered an error|crash|timed out|unable to|failed to|not found|reason" $l.log | sort -u | cut -c1-260 | head -n 6 ;;
    esac
  done
  # The crashes, leaving out the ones from trying the sound. _ReportRPCTimeout: the simulator's sound system didn't answer.
  python3 - <<'END'
import glob, json, os
since = os.path.getmtime('/tmp/eqp/checked') if os.path.exists('/tmp/eqp/checked') else 0
fs = sorted((f for f in glob.glob(os.path.expanduser('~/Library/Logs/DiagnosticReports/EQPlayer*.ips')) if os.path.getmtime(f) > since), key=os.path.getmtime)
for f in fs[-3:]:
    try:
        j = json.loads(open(f).read().split('\n', 1)[1])
        print('CRASH', j.get('captureTime', '')[:19], 'app', j.get('pid'), 'started', j.get('procLaunch', '')[:19], j.get('exception', {}).get('type'), j.get('termination', {}).get('indicator'), str(j.get('asi', ''))[:300])
        fr = j.get('lastExceptionBacktrace') or j['threads'][j['faultingThread']]['frames']
        print(' < '.join(x.get('symbol', '?')[:40] for x in fr[:14]))
    except Exception as e: print('CRASH report', f, e)
END
  # If the app test failed: every report about a crash or a hang since, and what the phone wrote about the app at the end.
  if [ "$(cat $T/ui 2>/dev/null)" = failed ]; then
    find ~/Library/Logs/DiagnosticReports -type f -newer $T/checked 2>/dev/null | sed 's|^.*/|REPORT |' | sort -u | head -n 8
    limit 100 xcrun simctl spawn "$UDID" log show --last 8m --style compact --predicate \
      '(process == "EQPlayer" AND (eventMessage BEGINSWITH "[" OR eventMessage CONTAINS[c] "terminat" OR eventMessage CONTAINS[c] "unresponsive" OR eventMessage CONTAINS[c] "crash" OR eventMessage CONTAINS[c] "hang")) OR (process != "EQPlayer" AND eventMessage CONTAINS "com.eqplayer.app" AND (eventMessage CONTAINS[c] "exited" OR eventMessage CONTAINS[c] "killed" OR eventMessage CONTAINS[c] "crash" OR eventMessage CONTAINS[c] "watchdog"))' \
      2>/dev/null | cut -c12-260 | tail -n 45 | sed 's/^/LOG /'
  fi
  # When iOS had to start the page again, touches that never ended, errors in the page, what the app test measured, and if it stopped, the last things the page received.
  grep -hE " (PAGE|TOUCH) " $PAGE 2>/dev/null | cut -c1-90 | tail -n 8
  grep -h " ERROR " $PAGE 2>/dev/null | cut -c27-200 | sort -u | head -n 5
  grep -hE "^\[screen\]" ui.log 2>/dev/null | grep -v "label:" | cut -c10-170 | tail -n 6
  [ "$(cat $T/ui 2>/dev/null)" != failed ] || tail -n 8 $PAGE 2>/dev/null | cut -c12-19,26-110
  grep -hoE "\[note\] .*" unit.log | cut -c8-170 | sort -u
  grep -hE "Executed [0-9]+ tests?" unit.log | tail -n 1 | sed 's/^[[:space:]]*//'
  U=$(cat $T/unit 2>/dev/null || echo "not started"); P=$(cat $T/ui 2>/dev/null || echo "not started")
  [ -f $SILENT ] && echo "Sound: silent stand-in. Not checked: sound coming out, and music outside the app." || echo "Sound: real"
  echo "Playback, EQ and saving: $U$([ -f $T/again ] && echo " (second run; in the first, the simulator's sound system stopped answering)")"
  echo "Using the app like a person: $P"
  [ "$U" = passed ]
  ;;
*) echo "test.sh build | sound | unit | ui | result"; exit 2 ;;
esac
