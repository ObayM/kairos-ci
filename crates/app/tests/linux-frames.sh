# Looks at made-up frames on a virtual screen, deletes one, moves one and checks what kairosd wrote.
set -u
export DISPLAY=:9 TZ=Etc/GMT-11 KAIROS_SERVER=http://127.0.0.1:9 KAIROS_DIR="${RUNNER_TEMP:-/tmp}/demo-frames" XDG_CURRENT_DESKTOP=XFCE
unset WAYLAND_DISPLAY; mkdir -p shots; failed=0
trap 'kill $(jobs -p) 2> /dev/null' EXIT
is() { echo "$1: $2"; [ "$2" = "$3" ] || { echo "  expected $3"; failed=1; }; }
shot() { import -window $w "shots/$1.png"; }
click() { xdotool mousemove --window $w $1 $2; sleep .15; xdotool click 1; sleep "${3:-.6}"; }
kept() { python3 "$(dirname "$0")/kept.py" "$KAIROS_DIR" "$@"; }
# How far down a project is in the list of them.
row() { echo $((666 - 36 * ($(kept row "") - $(kept row "$1")))); }
both() {
    shot "$1"
    xdotool windowsize "$w" 860 440; sleep .8; shot "small-$1"
    xdotool windowsize "$w" 1120 740; sleep .8
}

rm -rf "$KAIROS_DIR"
python3 "$(dirname "$0")/demo.py" "$KAIROS_DIR" > /dev/null; python3 "$(dirname "$0")/frames.py" "$KAIROS_DIR"
echo '{"server":"http://127.0.0.1:9","token":"kd_test","username":"ada"}' > "$KAIROS_DIR/account.json"
Xvfb :9 -screen 0 1400x900x24 > /dev/null 2>&1 & sleep 1
eval "$(dbus-launch --sh-syntax)"; xfwm4 --compositor=off > /dev/null 2>&1 & sleep 1
# In a folder that is no project, or kairosd would take frames of the app itself.
bin="${RUNNER_TEMP:-/tmp}/frames-bin"; mkdir -p "$bin"; cp bin/* "$bin/"; "$bin/kairosd" 2> shots/kairosd-frames.log & d=$!; sleep 2; "$bin/kairos-app" & app=$!; sleep 3
w=$(xdotool search --onlyvisible --name "^Kairos$" | tail -1); xdotool windowsize $w 1120 740; sleep .5
first=$(kept nth 0) second=$(kept nth 1) third=$(kept nth 2) fourth=$(kept nth 3) fifth=$(kept nth 4) seventh=$(kept nth 6) all=$(kept pictures)
both today
xdotool key Tab Return Tab Return; sleep .5; both week
xdotool key Tab Return; sleep 1; shot keyboard-frames
xdotool key Tab Return; sleep 1; shot device-empty
xdotool key Tab Return; sleep 1; shot keyboard-settings
click 42 101; click 1030 44; both nine-kinds
click 1030 44; both empty-day
click 42 165
mkdir -p ~/.claude/projects/platformer ~/.codex/sessions/2026 ~/.vscode/extensions/wakatime.vscode-wakatime-25.0.0
touch ~/.claude/projects/platformer/a.jsonl; touch -d "2 days ago" ~/.codex/sessions/2026/a.jsonl; click 42 293 1.5; both device
is "tools installed with the window open show up" "$(cmp -s shots/device-empty.png shots/device.png && echo same)" ""
click 42 229 1.5; both frames
click 215 285; both frames-picked; click 341 708; both frames-sure; click 354 708; is "nothing goes before it is sure" "$(kept pictures)" $all
click 341 708; click 275 708 1.5
is "deletes the picture" "$(kept pictures)" $((all - 1)); is "tells the server" "$(kept wrote frame_deleted picture)" "$first"
click 215 285; click 826 708; shot frames-projects; click 826 "$(row ada/portfolio)"; shot frames-project; click 1020 708 1.5; shot frames-moved
is "moves the next one" "$(kept wrote frame_project pictures to)" "$second ada/portfolio"
click 215 285; click 215 655; click 826 708; click 826 "$(row "")"; xdotool type "my drawing"; sleep .4; both frames-other; click 1020 708 1.5; shot frames-other-moved
is "and into a new project" "$(kept wrote frame_project to)" "my drawing"
click 1030 44 1; shot frames-day-before; click 1030 44; click 1030 44 1; shot frames-oldest; click 1068 44; click 1068 44 1.2
xdotool mousemove --window $w 410 520; sleep .2; xdotool click --repeat 2 --delay 120 1; sleep 1; shot frames-double-click; click 1034 708; click 1061 708 1.5
is "a double click opens that one" "$(kept wrote frame_deleted picture)" "$fourth"; click 1062 28
xdotool mousemove --window $w 215 722; sleep .2; xdotool click --repeat 2 --delay 120 1; sleep 1; click 1034 708; click 1061 708 1.5
is "and one where the bar comes up" "$(kept wrote frame_deleted picture)" "$seventh"; click 1062 28
click 215 520; click 265 708 1; shot frames-view; click 170 708; click 1034 708; click 1061 708 1.5
is "View opens the picked one, and it steps to the next" "$(kept wrote frame_deleted picture)" "$fifth"; click 1062 28; shot frames-closed; click 215 520
click 928 110 1.6; shot frames-watch; xdotool key space; sleep .5; shot frames-paused; xdotool key Left Left; sleep .5; shot frames-back
click 640 708; shot frames-scrubbed
n=$(kept pictures); click 1034 708; shot frames-viewer-sure; click 1061 708 1.5; is "deletes the one it shows" "$(kept pictures)" $((n - 1)); shot frames-viewer-deleted
xdotool windowsize $w 860 440; sleep 1; shot small-viewer; xdotool key Escape; sleep .6; shot small
click 215 285; shot small-picked; xdotool mousemove --window $w 640 300 click --repeat 60 --delay 20 5; sleep .8; shot small-end
xdotool windowsize $w 1120 740; sleep .8; xdotool mousemove --window $w 640 300 click --repeat 60 --delay 20 5; sleep .8; shot frames-end
xdotool mousemove --window $w 640 300 click --repeat 60 --delay 20 4; sleep .5
xdotool key shift+Tab Return; sleep .3; xdotool key Down Down; sleep .5; shot frames-keys; xdotool key Return; sleep .5; shot frames-keys-chosen
kill $d; sleep 1; click 341 708; click 275 708 1.5; shot frames-trouble; is "says when it can't" "$(kept pictures)" $((n - 1))
kill -0 $app || failed=1; kill $app; sleep .5
"$bin/kairos-app" & app=$!; sleep 3; w=$(xdotool search --onlyvisible --name "^Kairos$" | tail -1); both stopped; kill $app; sleep .5
 "$bin/kairosd" 2>> shots/kairosd-frames.log & sleep 2; "$bin/kairos-app" & app=$!; sleep 3
w=$(xdotool search --onlyvisible --name "^Kairos$" | tail -1); shot tab-before; timeout 10 "$bin/kairos-app" frames; is "a second start asks the open window" "$?" 0; sleep 1.5; shot tab-after
kill -0 $app || failed=1
exit $failed
