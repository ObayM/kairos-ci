# Opens the window and the panel, then clicks the real menu bar icon, taking a picture after each.
set -u
export KAIROS_DIR="$RUNNER_TEMP/demo"
shot() { screencapture -x "shots/$1.png"; }
bin/kairos-app & app=$!
sleep 5; shot window; echo "window: $(($(ps -o rss= -p $app) / 1024)) MB"; kill $app
bin/kairosd 2> shots/kairosd.log & d=$!
sleep 8; shot menubar
where=$(osascript -e 'tell application "System Events" to tell process "kairosd" to get {position, size} of menu bar item 1 of menu bar 1' 2>&1)
echo "icon: $where"
cat > "$RUNNER_TEMP/click.swift" <<'S'
import CoreGraphics
import Foundation
let p = CGPoint(x: Double(CommandLine.arguments[1])!, y: Double(CommandLine.arguments[2])!)
let times = CommandLine.arguments.count > 3 ? Int(CommandLine.arguments[3])! : 1
for t in [CGEventType.mouseMoved] + Array(repeating: [.leftMouseDown, .leftMouseUp], count: times).joined() {
    CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)!.post(tap: .cghidEventTap)
    usleep(60_000)
}
S
IFS=', ' read -r x y w h <<< "$where"
swift "$RUNNER_TEMP/click.swift" $((x + w / 2)) $((y + h / 2)); sleep 4; shot panel
open=$(pgrep -x kairos-app | wc -l)
swift "$RUNNER_TEMP/click.swift" 300 500; sleep 2; shot closed
left=$(pgrep -x kairos-app | wc -l)
click() { swift "$RUNNER_TEMP/click.swift" $((x + w / 2)) $((y + h / 2)) "$1"; sleep 2; pgrep -x kairos-app | wc -l; }
twice=$(click 2); shot double; again=$(click 1)
kill $d
echo "open after the click: $open, after clicking elsewhere: $left, after a double click: $twice, after the icon again: $again"
failed=0
[ "$open" -eq 1 ] && [ "$left" -eq 0 ] && [ "$twice" -eq 1 ] && [ "$again" -eq 0 ] || failed=1

# Settings
export KAIROS_SERVER=http://127.0.0.1:8999
is() { echo "$1: $2"; [ "$2" = "$3" ] || { echo "  expected $3"; failed=1; }; }
folders() { python3 -c "import json; print(*json.load(open('$KAIROS_DIR/exclusions.json'))['roots'])"; }
says() { osascript -e "tell application \"System Events\" to $1" 2>&1; }
echo '{"server":"http://127.0.0.1:8999","token":"kd_test","username":"ada"}' > "$KAIROS_DIR/account.json"
home="$HOME/Library/Application Support/Kairos/bin"; mkdir -p "$home" "$HOME/school"; cp bin/kairos bin/kairosd "$home/"
python3 crates/app/tests/signin.py 2> /dev/null & site=$!
bin/kairos-app & app=$!; sleep 5
IFS=', ' read -r wx wy ww wh <<< "$(says 'tell process "kairos-app" to get {position, size} of window 1')"; echo "window: $wx $wy $ww $wh"
top=$((wy + 28))
# From the left edge, or from the right one for the buttons there, in the 1024 by 674 window the runner has room for.
press() { local x=$1; [ "$x" -lt 0 ] && x=$((ww + x)); swift "$RUNNER_TEMP/click.swift" $((wx + x)) $((top + $2)); sleep "${3:-1.5}"; }
press 42 293 2; shot settings
press -105 227 3; shot folder-window
says 'keystroke "/"'; sleep 1; says "keystroke \"$HOME/school\""; sleep 1; says 'key code 36'; sleep 1.5; shot folder-typed; says 'key code 36'; sleep 2; shot folder
is "skips the folder" "$(folders)" "$HOME/school"
press -101 227; is "takes it back" "$(folders)" ""
is "starts at login" "$(bin/kairos autostart)" off
press -78 344 2; shot switched; is "turns it on" "$(bin/kairos autostart)" on
press -78 344 2; is "and off" "$(bin/kairos autostart)" off
plist=~/Library/LaunchAgents/dev.obayy.kairos.plist
is "nothing left for the next login" "$(ls "$plist" 2> /dev/null)" ""
bin/kairos autostart on; launchctl bootstrap "gui/$(id -u)" "$plist"
for i in $(seq 20); do pgrep -x kairosd > /dev/null && break; sleep .5; done; sleep 1; bin/kairos autostart off
is "off leaves a running one alone" "$(launchctl print "gui/$(id -u)/dev.obayy.kairos" | grep -q 'state = running' && echo yes)" yes
# The window has to have seen it first, and looks every 5 seconds.
sleep 6; shot running; pid=$(pgrep -x kairosd); kill -9 "$pid"; sleep 7; shot starting-again; sleep 7; now=$(pgrep -x kairosd); is "and launchd still starts it again" "$([ -n "$now" ] && [ "$now" != "$pid" ] && echo yes)" yes
press -92 479 2
press 246 390; says 'keystroke "Two hours in OpenCode after lunch"'; sleep 1; shot missing-form
press 231 495; is "copies the report" "$(pbpaste | head -1)" "kind: missing"
press 151 495 2; shot missing-failed
press 151 495 2; shot missing-sent
press 151 222
press -96 547 2; shot signed-out; is "signs out" "$(ls "$KAIROS_DIR/account.json" 2> /dev/null)" ""
press -92 110 4; for i in $(seq 60); do grep -qs grace "$KAIROS_DIR/account.json" && break; sleep 1; done; shot signed-in; is "signs in" "$(grep -o grace "$KAIROS_DIR/account.json")" grace
launchctl bootout "gui/$(id -u)/dev.obayy.kairos"; bin/kairos-app; press 42 293 12; shot stopped-14; sleep 14; shot stopped-28; kill $app $site; sleep 1

# Frames
export KAIROS_SERVER=http://127.0.0.1:9 KAIROS_DIR="$RUNNER_TEMP/demo-frames"
kept() { python3 crates/app/tests/kept.py "$KAIROS_DIR" "$@"; }
python3 crates/app/tests/demo.py "$KAIROS_DIR" > /dev/null; python3 crates/app/tests/frames.py "$KAIROS_DIR"
echo '{"server":"http://127.0.0.1:9","token":"kd_test","username":"ada"}' > "$KAIROS_DIR/account.json"
# In a folder that is no project, so kairosd takes no frames of the app itself.
bin="$RUNNER_TEMP/frames-bin"; mkdir -p "$bin"; cp bin/* "$bin/"
"$bin/kairosd" 2> shots/kairosd-frames.log & d=$!; sleep 3; "$bin/kairos-app" & app=$!; sleep 5
IFS=', ' read -r wx wy ww wh <<< "$(says 'tell process "kairos-app" to get {position, size} of window 1')"; echo "window: $wx $wy $ww $wh"
top=$((wy + 28)); bar=$((wh - 28 - 32))
first=$(kept nth 0) second=$(kept nth 1) third=$(kept nth 2) fourth=$(kept nth 3) fifth=$(kept nth 4) all=$(kept pictures)
press 42 229 2; shot frames
press 215 285; press 345 $bar; shot frames-sure; press 282 $bar 2
is "deletes the picture" "$(kept pictures)" $((all - 1)); is "tells the server" "$(kept wrote frame_deleted picture)" "$first"
press 215 285; press -290 $bar; shot frames-projects; press -290 $((bar - 24 - 36 * ($(kept row "") - $(kept row ada/portfolio)) - 18)); press -95 $bar 2; shot frames-moved
is "moves the next one" "$(kept wrote frame_project pictures to)" "$second ada/portfolio"; is "kairosd has it there" "$(kept project "$second")" ada/portfolio
# The moved one has a card of its own now, and the others start under it.
swift "$RUNNER_TEMP/click.swift" $((wx + 409)) $((top + 520)) 2; sleep 2; shot frames-double-click; press -86 $bar; shot frames-viewer-sure; press -59 $bar 2
is "a double click opens that one" "$(kept wrote frame_deleted picture)" "$fourth"; press -58 28
press 215 520; press 266 $bar 2; shot frames-view; press 170 $bar; press -86 $bar; press -59 $bar 2
is "View opens the picked one, and it steps to the next" "$(kept wrote frame_deleted picture)" "$fifth"; is "it is gone" "$(kept project "$fifth")" gone
press -58 28; shot frames-closed; is "the picked one is still there" "$(kept project "$third")" none
press 42 101; shot tab-before; "$bin/kairos-app" frames; is "a second start asks the open window" $? 0; sleep 2; shot tab-after; kill $app; sleep 2
"$bin/kairos-app" frames & app=$!; sleep 5; shot tab-new; is "one window" "$(pgrep -x kairos-app)" "$app"; kill $app; sleep 2

# While kairosd starts again
"$bin/kairos-app" & app=$!; sleep 7; kill $d; sleep 1; press 42 229 4; shot again-frames
"$bin/kairosd" 2>> shots/kairosd-frames.log & d=$!; sleep 9; shot again-frames-back; kill $app; sleep 2
"$bin/kairos-app" & app=$!; sleep 7; kill $d; sleep 1; press 42 229 27; shot gone-frames; kill $app; sleep 2
"$bin/kairosd" 2>> shots/kairosd-frames.log & d=$!; sleep 3
"$bin/kairos-app" panel 500 0 40 24 & app=$!; sleep 4; swift "$RUNNER_TEMP/click.swift" 440 60; sleep 3; shot panel-before
kill $d; sleep 9; shot panel-again; sleep 18; shot panel-gone; is "the panel stays" "$(pgrep -x kairos-app)" "$app"
kill $app; sleep 1

# launchd's kairosd has no permission of its own, unlike one started from here
launchctl setenv KAIROS_DIR "$KAIROS_DIR"; launchctl submit -l kairos-frames-denied -o /dev/null -e "$PWD/shots/kairosd-denied.log" -- "$bin/kairosd"; sleep 5
"$bin/kairos-app" frames & app=$!; sleep 6; shot frames-denied
IFS=', ' read -r wx wy ww wh <<< "$(says 'tell process "kairos-app" to get {position, size} of window 1')"; top=$((wy + 28))
press -89 198 6; shot frames-allow; press -89 198 6; shot frames-allow-again
launchctl remove kairos-frames-denied; launchctl unsetenv KAIROS_DIR
kill $app; exit $failed
