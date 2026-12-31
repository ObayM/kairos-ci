//! A picture of the window in front, for frames, through ScreenCaptureKit's `SCScreenshotManager` (macOS 14+) with a
//! single-window `SCContentFilter`. Loaded dynamically so kairosd still starts on macOS 12 and 13.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Mutex, Once, OnceLock};
use std::time::Duration;

use anyhow::{anyhow, bail, Result};
use block2::RcBlock;
use objc2::rc::{autoreleasepool, Allocated, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{msg_send, sel};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGColorSpace, CGContext, CGDataProvider, CGEvent, CGEventSource,
    CGEventSourceStateID, CGImage, CGImageAlphaInfo, CGImageByteOrderInfo, CGMouseButton,
    CGPreflightScreenCaptureAccess, CGRequestScreenCaptureAccess,
};
use objc2_foundation::{NSArray, NSError};

use super::front;
use crate::frames::{shrink, Image, Spot};
use crate::platform::{CaptureAccess, CaptureBlocked};

const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_SIDE: usize = 16384;
const SC_STREAM_ERROR_DOMAIN: &str = "com.apple.ScreenCaptureKit.SCStreamErrorDomain";
const SC_STREAM_ERROR_USER_DECLINED: isize = -3801;

// Set when ScreenCaptureKit reports UserDeclined so kairosd stops calling it and never re-pops the system prompt even if
// CGPreflightScreenCaptureAccess returns a stale true.
static DECLINED: AtomicBool = AtomicBool::new(false);
static ASKED: Once = Once::new();

struct Classes {
    shareable: &'static AnyClass,
    filter: &'static AnyClass,
    config: &'static AnyClass,
    screenshot: &'static AnyClass,
}

fn classes() -> Option<&'static Classes> {
    static CLASSES: OnceLock<Option<Classes>> = OnceLock::new();
    CLASSES
        .get_or_init(|| {
            // SAFETY: static framework path; stays loaded for the process lifetime.
            let handle = unsafe {
                libc::dlopen(
                    c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit".as_ptr(),
                    libc::RTLD_LAZY,
                )
            };
            if handle.is_null() {
                return None;
            }
            Some(Classes {
                shareable: AnyClass::get(c"SCShareableContent")?,
                filter: AnyClass::get(c"SCContentFilter")?,
                config: AnyClass::get(c"SCStreamConfiguration")?,
                screenshot: AnyClass::get(c"SCScreenshotManager")?,
            })
        })
        .as_ref()
}

/// Whether this process can capture window pictures right now, without triggering any system prompt.
pub fn capture_access() -> CaptureAccess {
    if classes().is_none() {
        return CaptureAccess::Unsupported;
    }
    if DECLINED.load(Ordering::Relaxed) || !CGPreflightScreenCaptureAccess() {
        return CaptureAccess::Denied;
    }
    CaptureAccess::Allowed
}

/// True only when this process's own TCC preflight is false (not merely a runtime `-3801` decline).
pub fn capture_preflight_denied() -> bool {
    classes().is_some() && !CGPreflightScreenCaptureAccess()
}

/// Runs a fresh short-lived child of this binary to check whether Screen Recording has since been granted.
pub fn preflight_in_child() -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    let Ok(child) = std::process::Command::new(exe)
        .arg("--preflight-capture")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    else {
        return false;
    };
    kairos_core::child::finish(child, Duration::from_secs(5))
        .ok()
        .flatten()
        .is_some_and(|s| s.success())
}

/// Asks macOS for Screen Recording permission at most once per process, only when needed. Also says whether it asked now.
pub fn request_capture_access() -> (CaptureAccess, bool) {
    let current = capture_access();
    if current != CaptureAccess::Denied {
        return (current, false);
    }
    let mut asked = false;
    ASKED.call_once(|| {
        let _ = CGRequestScreenCaptureAccess();
        asked = true;
    });
    (capture_access(), asked)
}

/// Often enough to see most clicks.
pub fn pointer_every(_backend: &str) -> Option<Duration> {
    Some(Duration::from_millis(100))
}

/// Where the pointer is over `window` of process `pid`, None when that window isn't in front.
pub fn pointer(_backend: &str, window: u64, pid: u32) -> Option<Spot> {
    let (wx, wy, ww, wh) = front::front_window_bounds(window, pid)?;
    let event = CGEvent::new(None)?;
    let loc = CGEvent::location(Some(&event));
    let down = [CGMouseButton::Left, CGMouseButton::Right, CGMouseButton::Center]
        .into_iter()
        .any(|b| CGEventSource::button_state(CGEventSourceStateID::HIDSystemState, b));
    Some(Spot { x: loc.x - wx, y: loc.y - wy, w: ww, h: wh, down: Some(down) })
}

/// The window `window` of process `pid` if it is still the one in front, None when another one is.
pub fn capture(_backend: &str, window: u64, pid: u32) -> Result<Option<Image>> {
    if front::front_window_bounds(window, pid).is_none() {
        return Ok(None);
    }
    let Ok(wid) = u32::try_from(window) else { return Ok(None) };
    if wid == 0 {
        return Ok(None);
    }
    capture_window(wid, pid)
}

fn capture_window(window_id: u32, pid: u32) -> Result<Option<Image>> {
    match capture_access() {
        CaptureAccess::Allowed => {}
        blocked => return Err(CaptureBlocked(blocked).into()),
    }
    let Some(cls) = classes() else {
        return Err(CaptureBlocked(CaptureAccess::Unsupported).into());
    };
    let (tx, rx) = mpsc::sync_channel::<Result<Option<Image>>>(1);
    let slot = Arc::new(Mutex::new(Some(tx)));
    let list_slot = Arc::clone(&slot);
    let list_block = RcBlock::new(move |content: *mut AnyObject, err: *mut NSError| {
        autoreleasepool(|_| {
            if !err.is_null() {
                // SAFETY: `err` is a valid NSError reference for the duration of this callback.
                let err = unsafe { &*err };
                send_once(&list_slot, Err(sc_error("SCShareableContent", err)));
                return;
            }
            if content.is_null() {
                send_once(&list_slot, Ok(None));
                return;
            }
            // SAFETY: `content` is a valid SCShareableContent for the duration of this callback.
            let content = unsafe { &*content };
            let Some(sc_win) = (unsafe { find_window(content, window_id, pid) }) else {
                send_once(&list_slot, Ok(None));
                return;
            };
            // SAFETY: `cls.filter` is SCContentFilter; `sc_win` is a retained SCWindow.
            let filter: Option<Retained<AnyObject>> = unsafe {
                let alloc: Allocated<AnyObject> = msg_send![cls.filter, alloc];
                msg_send![alloc, initWithDesktopIndependentWindow: &*sc_win]
            };
            let Some(filter) = filter else {
                send_once(&list_slot, Err(anyhow!("could not create SCContentFilter")));
                return;
            };
            // SAFETY: `filter` is SCContentFilter and `sc_win` is SCWindow.
            let (w, h) = unsafe { window_pixel_size(&filter, &sc_win) };
            if !(1..=MAX_SIDE).contains(&w) || !(1..=MAX_SIDE).contains(&h) {
                send_once(&list_slot, Ok(None));
                return;
            }
            // SAFETY: `cls.config` is SCStreamConfiguration; all selectors match Apple's ScreenCaptureKit headers.
            let config: Retained<AnyObject> = unsafe { msg_send![cls.config, new] };
            unsafe {
                let _: () = msg_send![&*config, setWidth: w];
                let _: () = msg_send![&*config, setHeight: h];
                let _: () = msg_send![&*config, setShowsCursor: false];
                let _: () = msg_send![&*config, setPixelFormat: u32::from_be_bytes(*b"BGRA")];
                let _: () = msg_send![&*config, setScalesToFit: true];
                let has_ignore: bool = msg_send![&*config, respondsToSelector: sel!(setIgnoreShadowsSingleWindow:)];
                if has_ignore {
                    let _: () = msg_send![&*config, setIgnoreShadowsSingleWindow: true];
                }
                let has_res: bool = msg_send![&*config, respondsToSelector: sel!(setCaptureResolution:)];
                if has_res {
                    let _: () = msg_send![&*config, setCaptureResolution: 1isize];
                }
            }
            let shot_slot = Arc::clone(&list_slot);
            let shot_block = RcBlock::new(move |img: *mut std::ffi::c_void, err: *mut NSError| {
                autoreleasepool(|_| {
                    if !err.is_null() {
                        // SAFETY: `err` is a valid NSError reference for the duration of this callback.
                        let err = unsafe { &*err };
                        send_once(&shot_slot, Err(sc_error("SCScreenshotManager", err)));
                        return;
                    }
                    if img.is_null() {
                        send_once(&shot_slot, Ok(None));
                        return;
                    }
                    // SAFETY: `img` is a valid CGImageRef for the duration of this callback.
                    send_once(&shot_slot, cgimage_to_image(unsafe { &*img.cast::<CGImage>() }).map(Some));
                });
            });
            // SAFETY: `cls.screenshot` is SCScreenshotManager; block is copied by Objective-C for async completion.
            unsafe {
                let _: () = msg_send![
                    cls.screenshot,
                    captureImageWithFilter: &*filter,
                    configuration: &*config,
                    completionHandler: &*shot_block
                ];
            }
        });
    });
    // SAFETY: `cls.shareable` is SCShareableContent; block is copied by Objective-C for async completion.
    unsafe {
        let _: () = msg_send![
            cls.shareable,
            getShareableContentExcludingDesktopWindows: true,
            onScreenWindowsOnly: true,
            completionHandler: &*list_block
        ];
    }
    match rx.recv_timeout(TIMEOUT) {
        Ok(res) => res,
        Err(_) => bail!("ScreenCaptureKit timed out"),
    }
}

fn send_once<T>(slot: &Mutex<Option<SyncSender<T>>>, value: T) {
    if let Some(tx) = slot.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = tx.try_send(value);
    }
}

fn sc_error(call: &str, err: &NSError) -> anyhow::Error {
    let domain = err.domain().to_string();
    let code = err.code();
    if domain == SC_STREAM_ERROR_DOMAIN && code == SC_STREAM_ERROR_USER_DECLINED {
        DECLINED.store(true, Ordering::Relaxed);
        return CaptureBlocked(CaptureAccess::Denied).into();
    }
    anyhow!("{call} failed ({domain} {code}): {}", err.localizedDescription())
}

unsafe fn find_window(content: &AnyObject, window_id: u32, pid: u32) -> Option<Retained<AnyObject>> {
    let windows: Retained<NSArray<AnyObject>> = msg_send![content, windows];
    for i in 0..windows.count() {
        let w = windows.objectAtIndex(i);
        let wid: u32 = msg_send![&*w, windowID];
        if wid != window_id {
            continue;
        }
        let app: Option<Retained<AnyObject>> = msg_send![&*w, owningApplication];
        let owner_pid: i32 = app.map_or(0, |a| msg_send![&*a, processID]);
        if u32::try_from(owner_pid).ok() == Some(pid) {
            return Some(w);
        }
    }
    None
}

unsafe fn window_pixel_size(filter: &AnyObject, sc_win: &AnyObject) -> (usize, usize) {
    let has_rect: bool = msg_send![filter, respondsToSelector: sel!(contentRect)];
    let has_scale: bool = msg_send![filter, respondsToSelector: sel!(pointPixelScale)];
    let (size, scale) = if has_rect && has_scale {
        let rect: CGRect = msg_send![filter, contentRect];
        let s: f32 = msg_send![filter, pointPixelScale];
        let scale = if s.is_finite() && s > 0.0 { f64::from(s) } else { 1.0 };
        if rect.size.width >= 1.0 && rect.size.height >= 1.0 {
            (rect.size, scale)
        } else {
            let frame: CGRect = msg_send![sc_win, frame];
            (frame.size, scale)
        }
    } else {
        let frame: CGRect = msg_send![sc_win, frame];
        (frame.size, 1.0)
    };
    let w = (size.width * scale).round();
    let h = (size.height * scale).round();
    if !w.is_finite() || !h.is_finite() || w < 1.0 || h < 1.0 {
        return (0, 0);
    }
    (w as usize, h as usize)
}

fn fast_pixel_layout(img: &CGImage) -> Option<bool> {
    // kCGBitmapFloatComponents = 1 << 8 in CGImage.h.
    const FLOAT_COMPONENTS: u32 = 1 << 8;
    if CGImage::bits_per_component(Some(img)) != 8 || CGImage::bits_per_pixel(Some(img)) != 32 {
        return None;
    }
    if CGImage::bitmap_info(Some(img)).0 & FLOAT_COMPONENTS != 0 {
        return None;
    }
    let order = CGImage::byte_order_info(Some(img));
    let alpha = CGImage::alpha_info(Some(img));
    match (order, alpha) {
        (
            CGImageByteOrderInfo::Order32Little,
            CGImageAlphaInfo::PremultipliedFirst | CGImageAlphaInfo::First | CGImageAlphaInfo::NoneSkipFirst,
        ) => Some(true),
        (
            CGImageByteOrderInfo::Order32Big | CGImageByteOrderInfo::OrderDefault,
            CGImageAlphaInfo::PremultipliedLast | CGImageAlphaInfo::Last | CGImageAlphaInfo::NoneSkipLast,
        ) => Some(false),
        _ => None,
    }
}

fn cgimage_to_image(img: &CGImage) -> Result<Image> {
    let w = CGImage::width(Some(img));
    let h = CGImage::height(Some(img));
    if !(1..=MAX_SIDE).contains(&w) || !(1..=MAX_SIDE).contains(&h) {
        bail!("unexpected image size {w}x{h}");
    }
    if let Some(bgr) = fast_pixel_layout(img) {
        if let Some(provider) = CGImage::data_provider(Some(img)) {
            if let Some(data) = CGDataProvider::data(Some(&provider)) {
                let stride = CGImage::bytes_per_row(Some(img));
                // SAFETY: `data` is an immutable CFData copy owned for this scope.
                let px = unsafe { data.as_bytes_unchecked() };
                if stride >= w * 4 && px.len() >= stride * h {
                    return Ok(shrink(px, w as u32, h as u32, stride, bgr));
                }
            }
        }
    }
    let stride = w * 4;
    let mut buf = vec![0u8; stride * h];
    let space = CGColorSpace::new_device_rgb().ok_or_else(|| anyhow!("could not create RGB color space"))?;
    let bitmap_info = CGImageAlphaInfo::PremultipliedFirst.0 | CGImageByteOrderInfo::Order32Little.0;
    // SAFETY: `buf` is `stride * h` bytes and stays alive until `ctx` is dropped.
    let ctx = unsafe { CGBitmapContextCreate(buf.as_mut_ptr().cast(), w, h, 8, stride, Some(&space), bitmap_info) }
        .ok_or_else(|| anyhow!("could not create bitmap context for {w}x{h}"))?;
    let rect = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(w as f64, h as f64));
    CGContext::draw_image(Some(&ctx), rect, Some(img));
    drop(ctx);
    Ok(shrink(&buf, w as u32, h as u32, stride, true))
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::process::{Command, Stdio};
    use std::time::Instant;

    use objc2_core_graphics::CGBitmapContextCreateImage;

    use super::*;

    #[test]
    fn cgimage_conversion_keeps_rgb_channels_and_shrinks() {
        let (w, h) = (4usize, 2usize);
        let stride = w * 4;
        // BGRA little-endian: pixel = [B, G, R, A].
        let mut buf = vec![0u8; stride * h];
        for y in 0..h {
            for x in 0..w {
                let i = y * stride + x * 4;
                let (r, g, b) = if x < 2 { (220, 40, 10) } else { (10, 60, 210) };
                buf[i..i + 4].copy_from_slice(&[b, g, r, 255]);
            }
        }
        let space = CGColorSpace::new_device_rgb().unwrap();
        let info = CGImageAlphaInfo::PremultipliedFirst.0 | CGImageByteOrderInfo::Order32Little.0;
        let ctx = unsafe { CGBitmapContextCreate(buf.as_mut_ptr().cast(), w, h, 8, stride, Some(&space), info) }.unwrap();
        let cg = CGBitmapContextCreateImage(Some(&ctx)).unwrap();
        assert_eq!(fast_pixel_layout(&cg), Some(true));
        let img = cgimage_to_image(&cg).unwrap();
        assert_eq!((img.w, img.h), (4, 2));
        assert_eq!(&img.rgb[0..3], &[220, 40, 10]);
        assert_eq!(&img.rgb[6..9], &[10, 60, 210]);
    }

    #[test]
    fn non_front_or_zero_window_returns_none_without_prompting() {
        assert_eq!(capture("cgwindowlist", 0, std::process::id()).unwrap(), None);
        assert_eq!(capture("cgwindowlist", u64::MAX, std::process::id()).unwrap(), None);
        assert_eq!(pointer("cgwindowlist", 0, std::process::id()), None);
        assert_eq!(pointer_every("cgwindowlist"), Some(Duration::from_millis(100)));
    }

    fn avg_rgb(img: &Image, x0: u32, y0: u32, x1: u32, y1: u32) -> (f64, f64, f64) {
        let (mut r, mut g, mut b, mut n) = (0u64, 0u64, 0u64, 0u64);
        for y in y0..y1 {
            for x in x0..x1 {
                let i = (y * img.w + x) as usize * 3;
                r += u64::from(img.rgb[i]);
                g += u64::from(img.rgb[i + 1]);
                b += u64::from(img.rgb[i + 2]);
                n += 1;
            }
        }
        (r as f64 / n as f64, g as f64 / n as f64, b as f64 / n as f64)
    }

    fn save_jpg(img: &Image, path: &std::path::Path) {
        let mut jpg = Vec::new();
        jpeg_encoder::Encoder::new(&mut jpg, 75)
            .encode(&img.rgb, img.w as u16, img.h as u16, jpeg_encoder::ColorType::Rgb)
            .unwrap();
        std::fs::write(path, jpg).unwrap();
    }

    fn cpu_ms() -> f64 {
        let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
        unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
        let u = usage.ru_utime.tv_sec as f64 * 1000.0 + usage.ru_utime.tv_usec as f64 / 1000.0;
        let s = usage.ru_stime.tv_sec as f64 * 1000.0 + usage.ru_stime.tv_usec as f64 / 1000.0;
        u + s
    }

    fn rss_kib() -> Option<u64> {
        let out = Command::new("ps").args(["-o", "rss=", "-p", &std::process::id().to_string()]).output().ok()?;
        String::from_utf8_lossy(&out.stdout).trim().parse().ok()
    }

    // Needs a logged-in macOS GUI session with Screen Recording permission; .github/workflows/macos-check.yml runs it.
    #[test]
    #[ignore = "opens real macOS windows, needs Screen Recording permission"]
    fn macos_capture_takes_the_window_in_front_and_nothing_else() {
        let preflight = CGPreflightScreenCaptureAccess();
        println!("preflight={preflight} access={:?}", capture_access());
        assert!(preflight, "Screen Recording permission is not granted for the test runner");

        let dir = std::env::temp_dir().join(format!("kairos-mac-cap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("fixture.swift");
        let bin = dir.join("fixture");
        std::fs::write(
            &src,
            r#"import AppKit
import Metal
import QuartzCore

final class ColorView: NSView {
    let color: NSColor
    init(frame: NSRect, color: NSColor) {
        self.color = color
        super.init(frame: frame)
    }
    required init?(coder: NSCoder) { fatalError() }
    override func draw(_ dirtyRect: NSRect) {
        color.setFill()
        dirtyRect.fill()
    }
}

final class MetalView: NSView {
    var metalLayer: CAMetalLayer?
    var device: MTLDevice?
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        if let dev = MTLCreateSystemDefaultDevice() {
            let ml = CAMetalLayer()
            ml.device = dev
            ml.pixelFormat = .bgra8Unorm
            ml.frame = bounds
            ml.drawableSize = CGSize(width: bounds.width, height: bounds.height)
            layer = ml
            metalLayer = ml
            device = dev
        }
    }
    required init?(coder: NSCoder) { fatalError() }
    func renderMagenta() -> Bool {
        guard let dev = device, let ml = metalLayer,
              let queue = dev.makeCommandQueue(),
              let drawable = ml.nextDrawable(),
              let buf = queue.makeCommandBuffer() else { return false }
        let pass = MTLRenderPassDescriptor()
        pass.colorAttachments[0].texture = drawable.texture
        pass.colorAttachments[0].loadAction = .clear
        pass.colorAttachments[0].storeAction = .store
        pass.colorAttachments[0].clearColor = MTLClearColorMake(0.86, 0.12, 0.86, 1.0)
        guard let enc = buf.makeRenderCommandEncoder(descriptor: pass) else { return false }
        enc.endEncoding()
        buf.present(drawable)
        buf.commit()
        buf.waitUntilCompleted()
        return true
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)

let scale = NSScreen.main?.backingScaleFactor ?? 1.0
let greenColor = NSColor(srgbRed: 0.08, green: 0.80, blue: 0.25, alpha: 1.0)
let blueColor = NSColor(srgbRed: 0.06, green: 0.20, blue: 0.92, alpha: 1.0)
let redColor = NSColor(srgbRed: 0.92, green: 0.12, blue: 0.12, alpha: 1.0)

let mainWin = NSWindow(
    contentRect: NSRect(x: 120, y: 180, width: 600, height: 420),
    styleMask: [.titled, .closable, .resizable],
    backing: .buffered,
    defer: false
)
mainWin.title = "Kairos Target"
mainWin.contentView = ColorView(frame: NSRect(x: 0, y: 0, width: 600, height: 420), color: greenColor)
mainWin.makeKeyAndOrderFront(nil)

let coverWin = NSWindow(
    contentRect: NSRect(x: 220, y: 240, width: 320, height: 240),
    styleMask: [.borderless],
    backing: .buffered,
    defer: false
)
coverWin.level = .floating
coverWin.contentView = ColorView(frame: NSRect(x: 0, y: 0, width: 320, height: 240), color: blueColor)
coverWin.orderFrontRegardless()

let metalWin = NSWindow(
    contentRect: NSRect(x: 140, y: 200, width: 420, height: 300),
    styleMask: [.titled, .closable],
    backing: .buffered,
    defer: false
)
metalWin.title = "Kairos Metal"
let mv = MetalView(frame: NSRect(x: 0, y: 0, width: 420, height: 300))
metalWin.contentView = mv

let normalCover = NSWindow(
    contentRect: NSRect(x: 100, y: 160, width: 640, height: 460),
    styleMask: [.titled, .closable],
    backing: .buffered,
    defer: false
)
normalCover.title = "Kairos Occluder"
normalCover.contentView = ColorView(frame: NSRect(x: 0, y: 0, width: 640, height: 460), color: redColor)

app.activate(ignoringOtherApps: true)

DispatchQueue.global().async {
    Thread.sleep(forTimeInterval: 0.6)
    DispatchQueue.main.sync {
        mainWin.display()
        coverWin.display()
        print("READY \(ProcessInfo.processInfo.processIdentifier) \(mainWin.windowNumber) \(coverWin.windowNumber) \(scale)")
        fflush(stdout)
    }
    while let line = readLine() {
        if line == "COVER" {
            DispatchQueue.main.sync {
                normalCover.makeKeyAndOrderFront(nil)
                normalCover.display()
                print("COVERED \(normalCover.windowNumber)")
                fflush(stdout)
            }
        } else if line == "METAL" {
            DispatchQueue.main.sync {
                coverWin.orderOut(nil)
                normalCover.orderOut(nil)
                metalWin.makeKeyAndOrderFront(nil)
                let ok = mv.renderMagenta()
                print("METAL \(metalWin.windowNumber) \(ok)")
                fflush(stdout)
            }
        } else if line == "QUIT" {
            DispatchQueue.main.sync { app.terminate(nil) }
            break
        }
    }
}

app.run()
"#,
        )
        .unwrap();

        let status = Command::new("swiftc")
            .args([
                src.to_str().unwrap(),
                "-o",
                bin.to_str().unwrap(),
                "-framework",
                "AppKit",
                "-framework",
                "Metal",
                "-framework",
                "QuartzCore",
            ])
            .status()
            .expect("swiftc");
        assert!(status.success(), "failed to compile Swift fixture");

        let mut child = Command::new(&bin)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("spawn fixture");
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = BufReader::new(child.stdout.take().unwrap());

        let mut line = String::new();
        stdout.read_line(&mut line).unwrap();
        let parts: Vec<&str> = line.split_whitespace().collect();
        assert_eq!(parts.first().copied(), Some("READY"), "unexpected fixture output: {line:?}");
        let pid: u32 = parts[1].parse().unwrap();
        let win: u64 = parts[2].parse().unwrap();
        let scale: f64 = parts[4].parse().unwrap();
        println!("fixture pid={pid} win={win} backingScaleFactor={scale}");

        // Wait until CGWindowList sees the target window in front.
        let deadline = Instant::now() + Duration::from_secs(10);
        while front::front_window_bounds(win, pid).is_none() {
            assert!(Instant::now() < deadline, "target window never came to front; front={:?}", front::front_windows());
            std::thread::sleep(Duration::from_millis(100));
        }
        let bounds = front::front_window_bounds(win, pid).unwrap();
        println!("front bounds: {bounds:?}");

        let spot = pointer("cgwindowlist", win, pid).expect("pointer over front window");
        assert!((spot.w - bounds.2).abs() < 1.0 && (spot.h - bounds.3).abs() < 1.0);
        assert!(spot.down.is_some());
        assert_eq!(pointer("cgwindowlist", win, pid + 1), None);

        let rss_before = rss_kib();
        let cpu_before = cpu_ms();
        let started = Instant::now();
        let img = capture("cgwindowlist", win, pid).unwrap().expect("captured front window");
        let wall_first = started.elapsed();
        let cpu_first = cpu_ms() - cpu_before;
        let rss_after_first = rss_kib();
        println!(
            "first capture: {}x{} wall={wall_first:?} cpu={cpu_first:.2}ms rss={rss_before:?}->{rss_after_first:?} KiB",
            img.w, img.h
        );

        let out_dir = std::env::var("KAIROS_FRAME_OUT_DIR").ok().map(std::path::PathBuf::from);
        if let Some(d) = &out_dir {
            let _ = std::fs::create_dir_all(d);
            save_jpg(&img, &d.join("target-under-floating.jpg"));
        }

        // Center of the target window is covered by the blue floating window, yet the picture must show only green.
        let (r, g, b) = avg_rgb(&img, img.w / 3, img.h / 2, img.w * 2 / 3, img.h * 3 / 4);
        println!("target center avg RGB = ({r:.1}, {g:.1}, {b:.1})");
        assert!(g > 150.0 && r < 80.0 && b < 110.0, "expected green window content without blue floating cover, got ({r:.1}, {g:.1}, {b:.1})");

        assert_eq!(capture("cgwindowlist", win, pid + 1).unwrap(), None, "wrong pid");
        assert_eq!(capture("cgwindowlist", win + 1, pid).unwrap(), None, "wrong window");

        // Measure 10 consecutive captures for CPU/memory cost.
        let cpu_10 = cpu_ms();
        let t_10 = Instant::now();
        for _ in 0..10 {
            let shot = capture("cgwindowlist", win, pid).unwrap().unwrap();
            assert_eq!((shot.w, shot.h), (img.w, img.h));
        }
        println!(
            "10 captures: wall={:?} ({:.1}ms/frame) cpu={:.2}ms ({:.2}ms/frame) rss={:?} KiB",
            t_10.elapsed(),
            t_10.elapsed().as_secs_f64() * 100.0,
            cpu_ms() - cpu_10,
            (cpu_ms() - cpu_10) / 10.0,
            rss_kib()
        );

        // Also check a window wider than MAX_W so shrink() exercises downscaling on real pixels.
        let wide_img = capture_window(win as u32, pid).unwrap().unwrap();
        assert!(wide_img.w <= crate::frames::MAX_W);

        // Cover the target window with a normal layer-0 red window.
        writeln!(stdin, "COVER").unwrap();
        stdin.flush().unwrap();
        line.clear();
        stdout.read_line(&mut line).unwrap();
        assert!(line.starts_with("COVERED"), "unexpected cover output: {line:?}");
        std::thread::sleep(Duration::from_millis(300));

        // Public `capture` must return None because the target window is no longer in front.
        assert_eq!(capture("cgwindowlist", win, pid).unwrap(), None, "covered by another normal window");
        // Internal `capture_window` still captures ONLY the occluded green window, not the red window on top.
        let occluded = capture_window(win as u32, pid).unwrap().expect("occluded window still capturable");
        let (or, og, ob) = avg_rgb(&occluded, occluded.w / 3, occluded.h / 2, occluded.w * 2 / 3, occluded.h * 3 / 4);
        println!("occluded center avg RGB = ({or:.1}, {og:.1}, {ob:.1})");
        assert!(og > 150.0 && or < 80.0 && ob < 110.0, "occluded window leaked red cover: ({or:.1}, {og:.1}, {ob:.1})");
        if let Some(d) = &out_dir {
            save_jpg(&occluded, &d.join("target-occluded.jpg"));
        }

        // Check a Metal (GPU) window if the runner provides a Metal device.
        writeln!(stdin, "METAL").unwrap();
        stdin.flush().unwrap();
        line.clear();
        stdout.read_line(&mut line).unwrap();
        let mparts: Vec<&str> = line.split_whitespace().collect();
        if mparts.first().copied() == Some("METAL") && mparts.get(2).copied() == Some("true") {
            let mwin: u64 = mparts[1].parse().unwrap();
            std::thread::sleep(Duration::from_millis(300));
            let mimg = capture("cgwindowlist", mwin, pid).unwrap().expect("captured Metal window");
            let (mr, mg, mb) = avg_rgb(&mimg, mimg.w / 4, mimg.h / 2, mimg.w * 3 / 4, mimg.h * 3 / 4);
            println!("Metal window {}x{} avg RGB = ({mr:.1}, {mg:.1}, {mb:.1})", mimg.w, mimg.h);
            assert!(mr > 150.0 && mb > 150.0 && mg < 90.0, "expected magenta Metal output, got ({mr:.1}, {mg:.1}, {mb:.1})");
            if let Some(d) = &out_dir {
                save_jpg(&mimg, &d.join("metal-window.jpg"));
            }
        } else {
            println!("Metal unavailable on this runner ({line:?})");
        }

        let _ = writeln!(stdin, "QUIT");
        let _ = stdin.flush();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Run in a LaunchAgent context that lacks Screen Recording permission, with a real window in front.
    #[test]
    #[ignore = "needs a macOS GUI session without Screen Recording permission"]
    fn macos_capture_reports_denied_without_permission() {
        assert!(!CGPreflightScreenCaptureAccess(), "expected Screen Recording permission to be missing here");
        assert_eq!(capture_access(), CaptureAccess::Denied);
        let (front, _) = front::front_windows();
        let (pid, win) = front.expect("a visible normal window in front");
        // Pointer tracking still works without Screen Recording permission.
        assert!(pointer("cgwindowlist", win, pid).is_some(), "pointer should not need Screen Recording");
        let err = capture("cgwindowlist", win, pid).unwrap_err();
        assert_eq!(
            err.downcast_ref::<CaptureBlocked>().copied(),
            Some(CaptureBlocked(CaptureAccess::Denied)),
            "expected CaptureBlocked(Denied), got {err:#}"
        );
    }
}
