use std::path::Path;

use objc2_core_foundation::{CFBundle, CFDictionary, CFNumber, CFRetained, CFString, CFType, CFURL};
use objc2_core_graphics::{
    kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, kCGWindowNumber, kCGWindowOwnerPID, CGWindowListCopyWindowInfo,
    CGWindowListOption,
};

/// The owner pid and number of the window in front. Neither needs Screen Recording permission (only window names do,
/// and they are never asked for).
///
/// Also the big panels floating above the normal windows, topmost first: a drop-down or notch terminal takes the keyboard
/// without becoming the active app (see `classify::panel_in_front`).
pub fn front_windows() -> (Option<(u32, u64)>, Vec<(u32, u64)>) {
    let options = CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
    let Some(list) = CGWindowListCopyWindowInfo(options, kCGNullWindowID) else { return (None, Vec::new()) };
    // SAFETY: CGWindowListCopyWindowInfo returns an array of window dictionaries keyed by CFString.
    let windows = unsafe { list.cast_unchecked::<CFDictionary<CFString, CFType>>() };
    // SAFETY: immutable CFString constants exported by CoreGraphics.
    let (layer, alpha, owner, id, bounds) = unsafe { (kCGWindowLayer, kCGWindowAlpha, kCGWindowOwnerPID, kCGWindowNumber, kCGWindowBounds) };
    let mut panels = Vec::new();
    let front = windows.iter().find_map(|w| {
        let number = |key: &CFString| w.get(key).and_then(|v| v.downcast::<CFNumber>().ok());
        let visible = number(alpha).and_then(|a| a.as_f64()).is_none_or(|a| a > 0.0);
        let level = number(layer)?.as_i64()?;
        let pid = number(owner)?.as_i64().and_then(|pid| u32::try_from(pid).ok())?;
        let window = number(id).and_then(|n| n.as_i64()).and_then(|n| u64::try_from(n).ok()).unwrap_or(0);
        if !visible {
            return None;
        }
        if level != 0 {
            // Floating and status levels, under the Dock (20) and menu bar (24, 25) and a little above: where apps put panels.
            if (1..=30).contains(&level) && big(w.get(&bounds)) {
                panels.push((pid, window));
            }
            return None;
        }
        Some((pid, window))
    });
    (front, panels)
}

/// The bounds `(x, y, width, height)` in global Quartz display points of `window` of `pid` when it is still the
/// frontmost normal window, None otherwise. Needs no Screen Recording permission.
pub fn front_window_bounds(window: u64, pid: u32) -> Option<(f64, f64, f64, f64)> {
    if window == 0 {
        return None;
    }
    let options = CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
    let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID)?;
    // SAFETY: CGWindowListCopyWindowInfo returns an array of window dictionaries keyed by CFString.
    let windows = unsafe { list.cast_unchecked::<CFDictionary<CFString, CFType>>() };
    // SAFETY: immutable CFString constants exported by CoreGraphics.
    let (layer, alpha, owner, id, bounds) = unsafe { (kCGWindowLayer, kCGWindowAlpha, kCGWindowOwnerPID, kCGWindowNumber, kCGWindowBounds) };
    let front = windows.iter().find_map(|w| {
        let number = |key: &CFString| w.get(key).and_then(|v| v.downcast::<CFNumber>().ok());
        let visible = number(alpha).and_then(|a| a.as_f64()).is_none_or(|a| a > 0.0);
        let level = number(layer)?.as_i64()?;
        if !visible || level != 0 {
            return None;
        }
        let owner_pid = number(owner)?.as_i64().and_then(|p| u32::try_from(p).ok())?;
        let win_id = number(id).and_then(|n| n.as_i64()).and_then(|n| u64::try_from(n).ok()).unwrap_or(0);
        Some((owner_pid, win_id, w.get(bounds)))
    })?;
    if front.0 != pid || front.1 != window {
        return None;
    }
    let rect = bounds_rect(front.2)?;
    (rect.2 >= 1.0 && rect.3 >= 1.0).then_some(rect)
}

fn bounds_rect(bounds: Option<CFRetained<CFType>>) -> Option<(f64, f64, f64, f64)> {
    let b = bounds.and_then(|b| b.downcast::<CFDictionary>().ok())?;
    // SAFETY: a window's bounds are a dictionary of CFNumbers keyed by CFString (CGRectMakeWithDictionaryRepresentation).
    let b = unsafe { b.cast_unchecked::<CFString, CFNumber>() };
    let get = |k: &str| b.get(&CFString::from_str(k)).and_then(|n| n.as_f64());
    Some((get("X")?, get("Y")?, get("Width")?, get("Height")?))
}

/// Whether a window's bounds are a terminal's size rather than a strip, a badge or a collapsed island.
fn big(bounds: Option<CFRetained<CFType>>) -> bool {
    bounds_rect(bounds).is_some_and(|(_, _, w, h)| w >= 300.0 && h >= 150.0)
}

pub fn bundle_id(exe: &Path) -> Option<String> {
    let app = exe.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"))?;
    let url = CFURL::from_directory_path(app)?;
    let bundle: CFRetained<CFBundle> = CFBundle::new(None, Some(&url))?;
    bundle.identifier().map(|id| id.to_string())
}
