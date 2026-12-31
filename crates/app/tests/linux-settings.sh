# Clicks through the Settings tab on a virtual screen.
set -u
export DISPLAY=:9 TZ=Etc/GMT-11 HOME="${RUNNER_TEMP:-/tmp}/home" KAIROS_SERVER=http://127.0.0.1:8999 KAIROS_DIR="${RUNNER_TEMP:-/tmp}/demo-settings" XDG_CURRENT_DESKTOP=XFCE BROWSER="${RUNNER_TEMP:-/tmp}/browser"
unset WAYLAND_DISPLAY XDG_CONFIG_HOME; mkdir -p shots "$HOME/school" "$HOME/.local/bin"; failed=0
trap 'kill $(jobs -p) 2> /dev/null' EXIT
is() { echo "$1: $2"; [ "$2" = "$3" ] || { echo "  expected $3"; failed=1; }; }
shot() { import -window "$w" "shots/$1.png"; }
both() {
    shot "$1"
    xdotool windowsize "$w" 860 440; sleep .6; shot "small-$1"
    xdotool windowsize "$w" 1120 740; sleep .6
}
click() { xdotool mousemove --window $w $1 $2; sleep .15; xdotool click 1; sleep "${3:-.8}"; }
folders() { python3 -c "import json; print(*json.load(open('$KAIROS_DIR/exclusions.json'))['roots'])"; }

printf '#!/bin/sh\necho "$1" > "%s.url"; exec curl -sL -o /dev/null "$1"\n' "$BROWSER" > "$BROWSER"; chmod +x "$BROWSER"; ln -sf "$BROWSER" "$HOME/.local/bin/xdg-open"; export PATH="$HOME/.local/bin:$PATH"; rm -f "$BROWSER.url"
python3 "$(dirname "$0")/demo.py" "$KAIROS_DIR" > /dev/null
echo '{"server":"http://127.0.0.1:8999","token":"kd_test","username":"ada"}' > "$KAIROS_DIR/account.json"
cp bin/kairos bin/kairosd "$HOME/.local/bin/"
python3 "$(dirname "$0")/signin.py" 2> /dev/null &
Xvfb :9 -screen 0 1400x900x24 > /dev/null 2>&1 & sleep 1
eval "$(dbus-launch --sh-syntax)"; xfwm4 --compositor=off > /dev/null 2>&1 & sleep 1
bin/kairosd 2> shots/kairosd-settings.log & bin/kairos-app & app=$!; sleep 4
w=$(xdotool search --onlyvisible --name "^Kairos$" | tail -1); xdotool windowsize $w 1120 740; sleep .5
click 42 293 1.5; both settings
click 1016 227; for i in $(seq 40); do xdotool search --onlyvisible --class zenity > /dev/null && break; sleep .5; done; sleep 2; import -window root shots/folder-window.png
printf %s "$HOME/school" | xclip -selection clipboard > /dev/null; xdotool key slash; sleep .5; xdotool key ctrl+a ctrl+v; sleep .5; xdotool key Return; sleep 1.5; shot folder
is "skips the folder" "$(folders)" "$HOME/school"
click 1028 227; is "takes it back" "$(folders)" ""
is "starts at login" "$(bin/kairos autostart)" off
click 1043 344 1; shot switched; is "turns it on" "$(bin/kairos autostart)" on
click 1043 344 1; is "and off" "$(bin/kairos autostart)" off
click 991 110; is "opens the site" "$(cat "$BROWSER.url")" http://127.0.0.1:8999/settings
click 1030 479 2
click 246 390; xdotool type "Two hours in OpenCode after lunch"; sleep .4; both missing-form
click 231 495; is "copies the report" "$(timeout 3 xclip -o -selection clipboard | head -1)" "kind: missing"
click 151 495 2; both missing-failed
click 151 495 2; both missing-sent
click 151 222
click 1025 547 1.5; both signed-out; is "signs out" "$(ls "$KAIROS_DIR/account.json" 2> /dev/null)" ""
click 1028 110 2.5; shot signed-in; is "signs in" "$(grep -o grace "$KAIROS_DIR/account.json")" grace
kill -0 $app || failed=1
kill $app; sleep 1
echo '{"server":"http://127.0.0.1:8999","token":"kd_test","username":"ada-with-an-extra-long-username-that-could-never-fit-into-the-space-left-for-it-even-in-a-wide-window"}' > "$KAIROS_DIR/account.json"
bin/kairos-app & app=$!; sleep 3
w=$(xdotool search --onlyvisible --name "^Kairos$" | tail -1)
xdotool key Tab Return Tab Return Tab Return Tab Return; sleep 2; both long-user
echo '{"server":"http://127.0.0.1:8999","token":"kd_test","username":"ada"}' > "$KAIROS_DIR/account.json"
xdotool key Tab Tab Tab Tab Return; sleep 1; shot keyboard-form
xdotool key --repeat 6 Tab; xdotool key Return; xdotool key --repeat 5 Tab
xdotool type "Two hours in OpenCode"; xdotool key Return; xdotool type "after lunch"; xdotool key Tab; sleep .4; shot keyboard-note
xdotool key Return; sleep 1; shot keyboard-sent
is "sends a multiline note for yesterday with the keyboard" "$(cat "$KAIROS_DIR/keyboard" 2>/dev/null)" yes
kill -0 $app || failed=1
exit $failed
