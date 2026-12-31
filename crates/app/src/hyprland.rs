//! Where the panel goes on Hyprland. An X11 window there can't say so itself: the screens it sees can be in another order.

use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use serde::Deserialize;
use x11rb::connection::Connection;
use x11rb::protocol::{randr, xproto};

use crate::panel::{place, Anchor, Rect, MARGIN};

/// The panel's window class, for the rule below.
pub const CLASS: &str = "kairos-panel";

/// By itself Hyprland grows a new window from its middle. A panel under an icon looks better fading in where it is.
const FADE: &str = r#"if not kairos_panel then kairos_panel = hl.window_rule({name="kairos-panel",match={class="^kairos-panel$"},animation="popin 97%"}) or true end"#;

/// Where the pointer was when the panel was asked for, in the layout's coordinates.
#[derive(Clone)]
pub struct Pointer {
    socket: PathBuf,
    at: Anchor,
}

#[derive(Deserialize)]
struct Client {
    pid: i64,
    at: (i32, i32),
    size: (i32, i32),
}

#[derive(Deserialize)]
struct Monitor {
    name: String,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    scale: f64,
    #[serde(default)]
    transform: i32,
    /// What bars keep for themselves: left, top, right, bottom.
    #[serde(default)]
    reserved: [i32; 4],
}

impl Monitor {
    fn whole(&self) -> Rect {
        let (w, h) = if self.transform % 2 == 1 { (self.height, self.width) } else { (self.width, self.height) };
        let units = |n: i32| (f64::from(n) / self.scale.max(0.1)).round() as i32;
        Rect { x: self.x, y: self.y, w: units(w), h: units(h) }
    }

    fn free(&self) -> Rect {
        let (all, [left, top, right, bottom]) = (self.whole(), self.reserved);
        Rect { x: all.x + left, y: all.y + top, w: all.w - left - right, h: all.h - top - bottom }
    }
}

impl Pointer {
    pub fn now() -> Option<Pointer> {
        #[derive(Deserialize)]
        struct At {
            x: i32,
            y: i32,
        }
        let dir = PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR")?).join("hypr").join(std::env::var_os("HYPRLAND_INSTANCE_SIGNATURE")?);
        let mut p = Pointer { socket: dir.join(".socket.sock"), at: Anchor::around(0, 0) };
        let at: At = p.read("j/cursorpos")?;
        p.at = Anchor::around(at.x, at.y);
        Some(p)
    }

    /// Where a panel this big should open, as X11 counts. Hyprland leaves a window that knows this where it is.
    pub fn spot(&self, (w, h): (f32, f32)) -> Option<(i32, i32)> {
        let _ = self.ask(&format!("eval {FADE}"));
        let monitors: Vec<Monitor> = self.read("j/monitors")?;
        let at = beside(self.at, &monitors, (w.round() as i32, h.round() as i32))?;
        in_x11(at, &monitors, &x11_screens()?, self.grows_itself()?)
    }

    fn grows_itself(&self) -> Option<bool> {
        self.read("j/getoption xwayland:force_zero_scaling").map(|o| is_on(&o))
    }

    /// Puts this program's window next to the pointer once Hyprland has it, if it isn't there yet.
    pub fn bring_panel(self) {
        thread::spawn(move || {
            for _ in 0..40 {
                if self.try_bring().is_some() {
                    return;
                }
                thread::sleep(Duration::from_millis(25));
            }
        });
    }

    fn try_bring(&self) -> Option<()> {
        let me = std::process::id();
        let panel = self.read::<Vec<Client>>("j/clients")?.into_iter().find(|c| c.pid == i64::from(me))?;
        let (x, y) = beside(self.at, &self.read::<Vec<Monitor>>("j/monitors")?, panel.size)?;
        if (panel.at.0 - x).abs() <= 1 && (panel.at.1 - y).abs() <= 1 {
            return Some(());
        }
        // Since its config is Lua, commands are too. Before that they were words.
        let lua = format!("dispatch hl.dsp.window.move({{x={x},y={y},window=\"pid:{me}\"}})");
        if self.ask(&lua)?.trim() != "ok" {
            self.ask(&format!("dispatch movewindowpixel exact {x} {y},pid:{me}"))?;
        }
        Some(())
    }

    fn read<T: serde::de::DeserializeOwned>(&self, what: &str) -> Option<T> {
        serde_json::from_str(&self.ask(what)?).ok()
    }

    fn ask(&self, what: &str) -> Option<String> {
        let mut s = UnixStream::connect(&self.socket).ok()?;
        s.set_read_timeout(Some(Duration::from_secs(1))).ok()?;
        s.write_all(what.as_bytes()).ok()?;
        let mut reply = String::new();
        s.read_to_string(&mut reply).ok()?;
        Some(reply)
    }
}

/// How much an X11 window has to grow by itself: nothing, unless someone told Hyprland not to grow it for them.
pub fn x11_scale() -> Option<f64> {
    let p = Pointer::now()?;
    if !p.grows_itself()? {
        return None;
    }
    let monitors: Vec<Monitor> = p.read("j/monitors")?;
    monitors.iter().find(|m| p.at.on(&m.whole())).map(|m| m.scale).filter(|s| (0.5..=8.0).contains(s))
}

/// Before its config was Lua, Hyprland answered with a number.
fn is_on(option: &serde_json::Value) -> bool {
    option["bool"] == true || option["int"] == 1
}

fn beside(at: Anchor, monitors: &[Monitor], (w, h): (i32, i32)) -> Option<(i32, i32)> {
    let screen = monitors.iter().find(|m| at.on(&m.whole())).or(monitors.first())?;
    Some(place(at, screen.free(), w, h, MARGIN))
}

/// X11 has the same screens under the same names, but it can have them in another order.
fn in_x11((x, y): (i32, i32), monitors: &[Monitor], screens: &[(String, i32, i32)], grows_itself: bool) -> Option<(i32, i32)> {
    let m = monitors.iter().find(|m| Anchor::around(x, y).on(&m.whole()))?;
    let (_, left, top) = screens.iter().find(|s| s.0 == m.name)?;
    let pixels = |n: i32| if grows_itself { (f64::from(n) * m.scale).round() as i32 } else { n };
    Some((left + pixels(x - m.x), top + pixels(y - m.y)))
}

fn x11_screens() -> Option<Vec<(String, i32, i32)>> {
    let (x, screen) = x11rb::connect(None).ok()?;
    let root = x.setup().roots[screen].root;
    let all = randr::get_monitors(&x, root, true).ok()?.reply().ok()?.monitors;
    let name = |atom| Some(String::from_utf8_lossy(&xproto::get_atom_name(&x, atom).ok()?.reply().ok()?.name).into_owned());
    all.iter().map(|m| Some((name(m.name)?, m.x.into(), m.y.into()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_opens_under_the_pointer_and_clear_of_the_bar() {
        let monitors: Vec<Monitor> = serde_json::from_str(
            r#"[{"name":"eDP-1","x":1920,"y":0,"width":1920,"height":1080,"scale":1.0,"transform":0,"reserved":[0,48,0,0]},
                {"name":"DP-2","x":0,"y":0,"width":2560,"height":1440,"scale":1.3333333,"transform":0,"reserved":[0,0,0,40]}]"#,
        )
        .unwrap();
        assert_eq!(beside(Anchor::around(3700, 20), &monitors, (352, 400)), Some((3480, 56)));
        assert_eq!(beside(Anchor::around(1000, 1060), &monitors, (352, 400)), Some((824, 632)));
        assert_eq!(beside(Anchor::around(9999, 0), &monitors, (352, 400)), Some((3480, 56)));
        assert_eq!(beside(Anchor::around(0, 0), &[], (352, 400)), None);

        let screens = [("eDP-1".to_string(), 0, 0), ("DP-2".to_string(), 1920, 0)];
        assert_eq!(in_x11((3480, 56), &monitors, &screens, false), Some((1560, 56)));
        assert_eq!(in_x11((824, 632), &monitors, &screens, false), Some((2744, 632)));
        assert_eq!(in_x11((824, 632), &monitors, &screens, true), Some((3019, 843)));
        assert_eq!(in_x11((824, 632), &monitors, &screens[..1], false), None);
    }

    #[test]
    fn an_option_is_read_from_old_and_new_answers() {
        let on = |s: &str| is_on(&serde_json::from_str(s).unwrap());
        assert!(on(r#"{"option":"xwayland:force_zero_scaling","bool":true,"set":true}"#));
        assert!(on(r#"{"option":"xwayland:force_zero_scaling","int":1,"set":true}"#));
        assert!(!on(r#"{"option":"xwayland:force_zero_scaling","bool":false,"set":false}"#));
        assert!(!on(r#"{"option":"xwayland:force_zero_scaling","int":0,"set":false}"#));
    }
}
