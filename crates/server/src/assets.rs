use std::collections::HashMap;
use std::sync::OnceLock;

use axum::body::Bytes;
use axum::extract::Path;
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};

// Fonts and images come before the stylesheets that point at them: a stylesheet's `/static/<name>`
// references are rewritten to the hashed URLs of files listed earlier.
const FILES: &[(&str, &[u8])] = &[
    ("fonts/funnel-display.woff2", include_bytes!("../static/fonts/funnel-display.woff2")),
    ("fonts/funnel-sans.woff2", include_bytes!("../static/fonts/funnel-sans.woff2")),
    ("fonts/plex-mono-400.woff2", include_bytes!("../static/fonts/plex-mono-400.woff2")),
    ("fonts/plex-mono-500.woff2", include_bytes!("../static/fonts/plex-mono-500.woff2")),
    ("icons.svg", include_bytes!("../static/icons.svg")),
    ("day.webp", include_bytes!("../static/day.webp")),
    ("fonts.css", include_bytes!("../static/fonts.css")),
    ("kairos.css", include_bytes!("../static/kairos.css")),
    ("landing.css", include_bytes!("../static/landing.css")),
    ("privacy.css", include_bytes!("../static/privacy.css")),
    ("cells.js", include_bytes!("../static/cells.js")),
    ("sprite.js", include_bytes!("../static/sprite.js")),
    ("app.js", include_bytes!("../static/app.js")),
    ("bars.js", include_bytes!("../static/bars.js")),
    ("day.mp4", include_bytes!("../static/day.mp4")),
    ("panel.webp", include_bytes!("../static/panel.webp")),
    ("kairos-web.mp4", include_bytes!("../static/kairos-web.mp4")),
    ("drip.js", include_bytes!("../static/drip.js")),
    ("dash.js", include_bytes!("../static/dash.js")),
    ("landing.js", include_bytes!("../static/landing.js")),
    ("settings.js", include_bytes!("../static/settings.js")),
    ("timelapse.js", include_bytes!("../static/timelapse.js")),
];

struct File {
    bytes: Bytes,
    mime: &'static str,
}

pub struct Assets {
    urls: HashMap<&'static str, String>,
    files: HashMap<String, File>,
}

fn mime(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, e)| e) {
        Some("css") => "text/css; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("mp4") => "video/mp4",
        Some("webp") => "image/webp",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn build() -> Assets {
    let mut urls: HashMap<&'static str, String> = HashMap::new();
    let mut files = HashMap::new();
    for &(name, raw) in FILES {
        let mut bytes = Bytes::from_static(raw);
        if name.ends_with(".css") {
            let mut text = String::from_utf8_lossy(raw).into_owned();
            for (dep, url) in &urls {
                text = text.replace(&format!("/static/{dep}"), url);
            }
            bytes = Bytes::from(text);
        }
        let hash = blake3::hash(&bytes).to_hex();
        let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
        let url = format!("/static/{stem}.{}.{ext}", &hash[..12]);
        files.insert(url.clone(), File { bytes, mime: mime(name) });
        urls.insert(name, url);
    }
    Assets { urls, files }
}

pub fn assets() -> &'static Assets {
    static ASSETS: OnceLock<Assets> = OnceLock::new();
    ASSETS.get_or_init(build)
}

pub fn url(name: &str) -> &'static str {
    assets().urls.get(name).map_or("/static/missing", String::as_str)
}

fn byte_range(value: &str, len: usize) -> Option<std::ops::Range<usize>> {
    let (unit, spec) = value.split_once('=')?;
    if !unit.eq_ignore_ascii_case("bytes") {
        return None;
    }
    let (start, end) = spec.split_once('-')?;
    let number = |s: &str| {
        if s.is_empty() || !s.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        Some(s.parse::<usize>().unwrap_or(usize::MAX))
    };
    if start.is_empty() {
        return Some(len.saturating_sub(number(end)?)..len);
    }
    let start = number(start)?;
    let stop = if end.is_empty() { len } else { number(end)?.saturating_add(1).min(len) };
    Some(start..stop)
}

pub async fn serve(Path(path): Path<String>, method: Method, headers: HeaderMap) -> Response {
    let Some(f) = assets().files.get(&format!("/static/{path}")) else {
        return (StatusCode::NOT_FOUND, "not found").into_response();
    };
    let common = [
        (header::CONTENT_TYPE, f.mime),
        (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
        (header::ACCEPT_RANGES, "bytes"),
    ];
    let len = f.bytes.len();
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|v| byte_range(v, len));
    if let Some(r) = range.filter(|_| method == Method::GET && !headers.contains_key(header::IF_RANGE)) {
        if r.is_empty() {
            return (StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{len}"))]).into_response();
        }
        let content = format!("bytes {}-{}/{len}", r.start, r.end - 1);
        return (StatusCode::PARTIAL_CONTENT, common, [(header::CONTENT_RANGE, content)], f.bytes.slice(r)).into_response();
    }
    (common, f.bytes.clone()).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stylesheets_point_at_hashed_assets() {
        let css = &assets().files[url("fonts.css")].bytes;
        let css = String::from_utf8_lossy(css);
        assert!(css.contains(url("fonts/funnel-sans.woff2")), "{css}");
        assert!(!css.contains("/static/fonts/funnel-sans.woff2)"));
        assert!(url("kairos.css").starts_with("/static/kairos."));
        let landing = String::from_utf8_lossy(&assets().files[url("landing.css")].bytes);
        assert!(landing.contains(url("day.webp")));
    }

    #[tokio::test]
    async fn static_byte_ranges() {
        let path = url("day.mp4");
        let bytes = &assets().files[path].bytes;
        let len = bytes.len();
        let get = |value: &str| {
            let mut headers = HeaderMap::new();
            headers.insert(header::RANGE, value.parse().unwrap());
            serve(Path(path.trim_start_matches("/static/").to_string()), Method::GET, headers)
        };
        for (value, r) in [
            ("bytes=0-1", 0..2),
            ("bytes=3-3", 3..4),
            ("bytes=9-", 9..len),
            ("bytes=-7", len - 7..len),
            ("bytes=-999999999", 0..len),
            ("bytes=1-999999999", 1..len),
        ] {
            let res = get(value).await;
            assert_eq!(res.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(res.headers()[header::CONTENT_TYPE], "video/mp4");
            assert_eq!(res.headers()[header::ACCEPT_RANGES], "bytes");
            assert_eq!(res.headers()[header::CONTENT_RANGE], format!("bytes {}-{}/{len}", r.start, r.end - 1));
            assert_eq!(axum::body::to_bytes(res.into_body(), len).await.unwrap(), bytes.slice(r));
        }
        for value in [format!("bytes={len}-"), "bytes=9-2".into(), "bytes=-0".into()] {
            let res = get(&value).await;
            assert_eq!(res.status(), StatusCode::RANGE_NOT_SATISFIABLE);
            assert_eq!(res.headers()[header::CONTENT_RANGE], format!("bytes */{len}"));
        }
        for value in ["bytes=0-1,4-5", "items=1-2", "bytes=bad"] {
            let res = get(value).await;
            assert_eq!(res.status(), StatusCode::OK);
            assert_eq!(&axum::body::to_bytes(res.into_body(), len).await.unwrap(), bytes);
        }
        assert_eq!(mime("day.webp"), "image/webp");
    }
}
