use std::fs::{self, File, OpenOptions};
use std::io::{Cursor, Read, Seek, SeekFrom, Write};
use std::os::fd::FromRawFd;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::Fd;

use super::backend::{running, Lifeline, Reporter, Running};
use super::dbus::{self, Notice, SignalSpec, Watch};
use super::session::SessionEnv;
use crate::frames::{shrink, Image, Spot};
use crate::platform::{CaptureAccess, CaptureBlocked, Foreground};

pub const NAME: &str = "gnome-shell";

const SHELL: &str = "org.gnome.Shell";
const PATH: &str = "/dev/obayy/Kairos";
const INTERFACE: &str = "dev.obayy.Kairos.Focus1";
const UNSUPPORTED_ERR: &str = "dev.obayy.Kairos.Error.Unsupported";
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(3);
const POINTER_TIMEOUT: Duration = Duration::from_millis(500);
const MAX_SIDE: u32 = 16384;
const MAX_PNG: u64 = 32 * 1024 * 1024;
const GATE_DIR: &str = "kairos";
const GATE_FILE: &str = "frames-capture";

static ACTIVE: AtomicBool = AtomicBool::new(false);
static NEEDS_RELOGIN: AtomicBool = AtomicBool::new(false);
static TOO_OLD: AtomicBool = AtomicBool::new(false);
static FRAMES_ON: AtomicBool = AtomicBool::new(false);
static GATE_TOKEN: OnceLock<String> = OnceLock::new();
static RUNTIME_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
static GATE_WRITTEN: Mutex<Option<PathBuf>> = Mutex::new(None);

fn gate_token() -> &'static str {
    GATE_TOKEN.get_or_init(|| {
        let mut raw = [0u8; 32];
        getrandom::fill(&mut raw).expect("random bytes for frames gate");
        raw.iter().map(|b| format!("{b:02x}")).collect()
    })
}

fn gate_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(GATE_DIR).join(GATE_FILE)
}

fn write_gate(runtime_dir: &Path, pid: u32, token: &str) -> std::io::Result<PathBuf> {
    let dir = runtime_dir.join(GATE_DIR);
    fs::create_dir_all(&dir)?;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
    let path = dir.join(GATE_FILE);
    let tmp = dir.join(format!("{GATE_FILE}.{pid}.tmp"));
    let mut f = OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
    writeln!(f, "{pid}")?;
    writeln!(f, "{token}")?;
    drop(f);
    fs::rename(&tmp, &path)?;
    Ok(path)
}

fn remove_gate(path: &Path) {
    let _ = fs::remove_file(path);
}

fn sync_gate(runtime_dir: Option<&Path>) {
    let mut written = GATE_WRITTEN.lock().unwrap_or_else(|e| e.into_inner());
    let enabled = FRAMES_ON.load(Ordering::SeqCst) && ACTIVE.load(Ordering::SeqCst);
    if enabled {
        let dir = runtime_dir
            .map(Path::to_path_buf)
            .or_else(|| RUNTIME_DIR.lock().unwrap_or_else(|e| e.into_inner()).clone())
            .or_else(dirs::runtime_dir);
        if let Some(dir) = dir {
            let path = gate_path(&dir);
            if written.as_ref() != Some(&path) || !path.is_file() {
                if let Ok(p) = write_gate(&dir, std::process::id(), gate_token()) {
                    *written = Some(p);
                }
            }
        }
    } else {
        if let Some(path) = written.take() {
            remove_gate(&path);
        }
        if let Some(dir) = runtime_dir
            .map(Path::to_path_buf)
            .or_else(|| RUNTIME_DIR.lock().unwrap_or_else(|e| e.into_inner()).clone())
        {
            remove_gate(&gate_path(&dir));
        }
    }
}

// Holds the lifeline so the supervisor can't start the next backend until this one has cleaned up.
struct ActiveGuard {
    _life: Lifeline,
}

impl ActiveGuard {
    fn activate(env: &SessionEnv, life: Lifeline) -> ActiveGuard {
        *RUNTIME_DIR.lock().unwrap_or_else(|e| e.into_inner()) = env.runtime_dir();
        ACTIVE.store(true, Ordering::SeqCst);
        sync_gate(env.runtime_dir().as_deref());
        ActiveGuard { _life: life }
    }
}

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        ACTIVE.store(false, Ordering::SeqCst);
        NEEDS_RELOGIN.store(false, Ordering::Relaxed);
        TOO_OLD.store(false, Ordering::Relaxed);
        sync_gate(None);
        *RUNTIME_DIR.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// Whether the GNOME extension loaded in the current session predates frames capture, so logging out and back in once
/// will load the refreshed files on disk.
pub fn needs_relogin() -> bool {
    NEEDS_RELOGIN.load(Ordering::Relaxed)
}

/// Whether GNOME can hand over pictures. That its version is too old shows at the first try. Allowed on other desktops.
pub fn capture_access() -> CaptureAccess {
    match (needs_relogin(), TOO_OLD.load(Ordering::Relaxed)) {
        (true, _) => CaptureAccess::Relogin,
        (_, true) => CaptureAccess::Unsupported,
        _ => CaptureAccess::Allowed,
    }
}

/// Writes the private runtime gate file only while the GNOME backend is active and Frames is on, and removes it when
/// Frames turns off.
pub fn set_frames_enabled(on: bool) {
    FRAMES_ON.store(on, Ordering::SeqCst);
    sync_gate(None);
}

fn ensure_gate(env: &SessionEnv) -> Option<&'static str> {
    if !FRAMES_ON.load(Ordering::SeqCst) || !ACTIVE.load(Ordering::SeqCst) {
        return None;
    }
    sync_gate(env.runtime_dir().as_deref());
    Some(gate_token())
}

fn xml_has_capture(xml: &str) -> bool {
    xml.contains("name=\"CaptureWindow\"")
}

fn is_unknown_method(err: &zbus::Error) -> bool {
    match err {
        zbus::Error::FDO(e) => matches!(**e, zbus::fdo::Error::UnknownMethod(_)),
        zbus::Error::MethodError(name, _, _) => name.as_str() == "org.freedesktop.DBus.Error.UnknownMethod",
        _ => false,
    }
}

fn is_unsupported(err: &zbus::Error) -> bool {
    matches!(err, zbus::Error::MethodError(name, _, _) if name.as_str() == UNSUPPORTED_ERR)
}

fn probe_capture(conn: &Connection) {
    let Ok(proxy) = Proxy::new(conn, SHELL, PATH, "org.freedesktop.DBus.Introspectable") else { return };
    if let Ok(xml) = proxy.call::<_, _, String>("Introspect", &()) {
        NEEDS_RELOGIN.store(!xml_has_capture(&xml), Ordering::Relaxed);
    }
}

// An extension loaded before 0.1.22 only has `Get`, and GNOME loads the new one at the next login.
fn focused(conn: &Connection) -> Result<Option<Foreground>> {
    let proxy = Proxy::new(conn, SHELL, PATH, INTERFACE)?;
    let (pid, wclass, title, window) = match proxy.call::<_, _, (u32, String, String, u64)>("GetWindow", &()) {
        Ok(got) => got,
        Err(_) => {
            let (pid, wclass, title): (u32, String, String) = proxy.call("Get", &())?;
            (pid, wclass, title, 0)
        }
    };
    Ok((pid > 0).then_some(Foreground { pid, wclass, title, sessions: Vec::new(), window }))
}

pub fn start(env: &SessionEnv, fg: Sender<Option<Foreground>>) -> Result<Running> {
    let conn = dbus::connect(env)?;
    let mut watch = Watch::new(&conn, SHELL, Some(SignalSpec { path: PATH, interface: INTERFACE, member: "Changed" }))?;
    let first = focused(&conn).context("the Kairos GNOME Shell extension is not running")?;
    probe_capture(&conn);
    let (handle, life) = running(NAME);
    let active = ActiveGuard::activate(env, life);
    thread::spawn(move || {
        let _active = active;
        let mut reporter = Reporter::new(fg);
        if !reporter.report(first) {
            return;
        }
        while watch.next() == Notice::Signal {
            let Ok(now) = focused(&conn) else { return };
            if !reporter.report(now) {
                return;
            }
        }
    });
    Ok(handle)
}

pub fn capture(env: &SessionEnv, window: u64, pid: u32) -> Result<Option<Image>> {
    let Some(token) = ensure_gate(env) else {
        return Ok(None);
    };
    let conn = dbus::builder(env)?.method_timeout(CAPTURE_TIMEOUT).build().context("cannot connect to the session bus")?;
    let proxy = Proxy::new(&conn, SHELL, PATH, INTERFACE)?;
    // SAFETY: memfd_create with a static name; ownership moves into File right below.
    let fd = unsafe { libc::memfd_create(c"kairos-frame".as_ptr(), libc::MFD_CLOEXEC) };
    if fd < 0 {
        bail!("memfd_create failed: {}", std::io::Error::last_os_error());
    }
    // SAFETY: fd is a fresh descriptor nothing else owns.
    let mut file = unsafe { File::from_raw_fd(fd) };
    let ok = match proxy.call::<_, _, bool>("CaptureWindow", &(window, pid, token, Fd::from(&file))) {
        Ok(ok) => {
            NEEDS_RELOGIN.store(false, Ordering::Relaxed);
            ok
        }
        Err(e) if is_unknown_method(&e) => {
            NEEDS_RELOGIN.store(true, Ordering::Relaxed);
            return Err(CaptureBlocked(CaptureAccess::Relogin).into());
        }
        Err(e) if is_unsupported(&e) => {
            NEEDS_RELOGIN.store(false, Ordering::Relaxed);
            TOO_OLD.store(true, Ordering::Relaxed);
            return Err(CaptureBlocked(CaptureAccess::Unsupported).into());
        }
        Err(e) => return Err(anyhow!(e)).context("GNOME extension capture failed"),
    };
    if !ok {
        return Ok(None);
    }
    file.seek(SeekFrom::Start(0))?;
    let mut raw = Vec::new();
    file.take(MAX_PNG + 1).read_to_end(&mut raw)?;
    if raw.is_empty() {
        return Ok(None);
    }
    if raw.len() as u64 > MAX_PNG {
        bail!("GNOME extension returned an oversized picture");
    }
    decode_png(&raw)
}

pub fn pointer(env: &SessionEnv, window: u64, pid: u32) -> Option<Spot> {
    let token = ensure_gate(env)?;
    static CONN: Mutex<Option<(SessionEnv, Connection)>> = Mutex::new(None);
    let mut held = CONN.lock().unwrap_or_else(|e| e.into_inner());
    if held.as_ref().is_none_or(|(e, _)| e != env) {
        let conn = dbus::builder(env).ok()?.method_timeout(POINTER_TIMEOUT).build().ok()?;
        *held = Some((env.clone(), conn));
    }
    let conn = &held.as_ref()?.1;
    let proxy = Proxy::new(conn, SHELL, PATH, INTERFACE).ok()?;
    match proxy.call::<_, _, (bool, f64, f64, f64, f64, bool)>("GetPointer", &(window, pid, token)) {
        Ok((true, x, y, w, h, down)) => Some(Spot { x, y, w, h, down: Some(down) }),
        Ok((false, ..)) => None,
        Err(e) if is_unknown_method(&e) => {
            NEEDS_RELOGIN.store(true, Ordering::Relaxed);
            None
        }
        Err(e) if is_unsupported(&e) => {
            NEEDS_RELOGIN.store(false, Ordering::Relaxed);
            TOO_OLD.store(true, Ordering::Relaxed);
            None
        }
        Err(_) => {
            *held = None;
            None
        }
    }
}

fn decode_png(data: &[u8]) -> Result<Option<Image>> {
    let mut decoder = png::Decoder::new(Cursor::new(data));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().context("unreadable PNG from GNOME extension")?;
    let (w, h) = {
        let info = reader.info();
        (info.width, info.height)
    };
    if !(1..=MAX_SIDE).contains(&w) || !(1..=MAX_SIDE).contains(&h) {
        return Ok(None);
    }
    let size = reader.output_buffer_size().ok_or_else(|| anyhow!("PNG buffer size overflow"))?;
    let mut buf = vec![0u8; size];
    let frame = reader.next_frame(&mut buf).context("incomplete PNG from GNOME extension")?;
    let pixels = &buf[..frame.buffer_size()];
    let rgba = match frame.color_type {
        png::ColorType::Rgba => pixels.to_vec(),
        png::ColorType::Rgb => {
            let mut out = Vec::with_capacity((w * h * 4) as usize);
            for p in pixels.chunks_exact(3) {
                out.extend_from_slice(&[p[0], p[1], p[2], 255]);
            }
            out
        }
        png::ColorType::Grayscale => {
            let mut out = Vec::with_capacity((w * h * 4) as usize);
            for &g in pixels {
                out.extend_from_slice(&[g, g, g, 255]);
            }
            out
        }
        png::ColorType::GrayscaleAlpha => {
            let mut out = Vec::with_capacity((w * h * 4) as usize);
            for p in pixels.chunks_exact(2) {
                out.extend_from_slice(&[p[0], p[0], p[0], p[1]]);
            }
            out
        }
        other => bail!("unsupported PNG color type {other:?}"),
    };
    if rgba.chunks_exact(4).all(|p| p[3] == 0) {
        return Ok(None);
    }
    Ok(Some(shrink(&rgba, w, h, w as usize * 4, false)))
}

#[cfg(test)]
mod tests {
    use super::*;

    static GATE_TEST_LOCK: Mutex<()> = Mutex::new(());

    fn encode_rgba_png(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut out, w, h);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut writer = enc.write_header().unwrap();
            writer.write_image_data(rgba).unwrap();
        }
        out
    }

    #[test]
    fn decode_png_shrinks_and_drops_completely_transparent_images() {
        let mut px = Vec::with_capacity(4 * 4 * 4);
        for _ in 0..16 {
            px.extend_from_slice(&[10, 200, 30, 255]);
        }
        let img = decode_png(&encode_rgba_png(4, 4, &px)).unwrap().expect("opaque image");
        assert_eq!((img.w, img.h), (4, 4));
        assert_eq!(&img.rgb[..3], &[10, 200, 30]);

        let empty = vec![0u8; 4 * 4 * 4];
        assert_eq!(decode_png(&encode_rgba_png(4, 4, &empty)).unwrap(), None, "all-transparent capture is dropped");

        let black_opaque: Vec<u8> = (0..16).flat_map(|_| [0u8, 0, 0, 255]).collect();
        assert!(decode_png(&encode_rgba_png(4, 4, &black_opaque)).unwrap().is_some(), "opaque black window is kept");
    }

    #[test]
    fn introspection_detects_old_and_new_extensions() {
        assert!(xml_has_capture(r#"<interface name="dev.obayy.Kairos.Focus1"><method name="CaptureWindow"/></interface>"#));
        assert!(!xml_has_capture(r#"<interface name="dev.obayy.Kairos.Focus1"><method name="GetWindow"/></interface>"#));
    }

    #[test]
    fn gate_file_is_only_written_while_gnome_is_active_and_removed_when_off() {
        let _lock = GATE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join(format!("kairos-gnome-gate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let path = gate_path(&dir);
        let env = SessionEnv::from_pairs(&[("XDG_RUNTIME_DIR", dir.to_str().unwrap())]);

        // Non-GNOME desktop: ACTIVE is false, so enabling Frames writes no gate file.
        ACTIVE.store(false, Ordering::SeqCst);
        set_frames_enabled(true);
        assert_eq!(ensure_gate(&env), None);
        assert!(!path.exists(), "gate file must not be written when GNOME is not active");

        // GNOME becomes active while Frames is already on: gate file is written with 0600 permissions.
        let (run, life) = running(NAME);
        let guard = ActiveGuard::activate(&env, life);
        assert!(path.exists(), "gate file should appear once GNOME is active");
        assert_eq!(fs::metadata(path.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert!(ensure_gate(&env).is_some());

        // Turning Frames off deletes the gate file immediately.
        set_frames_enabled(false);
        assert!(!path.exists(), "gate file must be removed when Frames turns off");
        assert_eq!(ensure_gate(&env), None);

        // Turning Frames back on and then dropping the GNOME backend also removes the gate file.
        set_frames_enabled(true);
        assert!(path.exists());
        drop(guard);
        assert!(!run.is_alive());
        assert!(!path.exists(), "gate file must be removed when GNOME stops");
        set_frames_enabled(false);
        let _ = fs::remove_dir_all(&dir);
    }
}
