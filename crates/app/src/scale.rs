//! How big things are in an X11 window. Without a setting for it the window toolkit guesses from the screen's inches, which
//! makes the panel far bigger than everything around it on a small laptop screen. Other apps take 1 then, so this does too.

use anyhow::Result;
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{AtomEnum, ConnectionExt};

const SCALE: &str = "WINIT_X11_SCALE_FACTOR";

/// Only while nothing else runs in this program: it sets an environment variable.
pub fn settle(what: Option<&str>) {
    let set = |name| std::env::var_os(name).is_some_and(|v| !v.is_empty());
    let on_x11 = match what {
        Some("panel") => true,
        None | Some("frames") => !set("WAYLAND_DISPLAY") && !set("WAYLAND_SOCKET"),
        _ => false,
    };
    if !on_x11 || !set("DISPLAY") || set(SCALE) {
        return;
    }
    if let Ok(false) = is_set() {
        std::env::set_var(SCALE, crate::hyprland::x11_scale().unwrap_or(1.0).to_string());
    }
}

/// Whether the desktop says how big things are, in either of the two places the toolkit looks.
fn is_set() -> Result<bool> {
    let (x, screen) = x11rb::connect(None)?;
    if x11rb::resource_manager::new_from_default(&x)?.get_string("Xft.dpi", "").is_some() {
        return Ok(true);
    }
    let atom = |name: String| Ok::<_, anyhow::Error>(x.intern_atom(false, name.as_bytes())?.reply()?.atom);
    let owner = x.get_selection_owner(atom(format!("_XSETTINGS_S{screen}"))?)?.reply()?.owner;
    if owner == x11rb::NONE {
        return Ok(false);
    }
    x.flush()?;
    let settings = x.get_property(false, owner, atom("_XSETTINGS_SETTINGS".into())?, AtomEnum::ANY, 0, 1 << 16)?.reply()?.value;
    Ok(settings.windows(7).any(|w| w == b"Xft/DPI"))
}
