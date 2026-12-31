mod common;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use common::TestApp;
use kairos_server::visits::save;

const FIREFOX: &str = "Mozilla/5.0 (X11; Linux x86_64; rv:148.0) Gecko/20100101 Firefox/148.0";

async fn open(app: &TestApp, path: &str, agent: &str, referer: &str) {
    let req = Request::get(path).header("user-agent", agent).header("referer", referer).body(Body::empty()).unwrap();
    assert_eq!(app.send(req).await.status, StatusCode::OK, "{path}");
}

async fn counted(app: &TestApp) -> Vec<(String, String, i32)> {
    let c = app.st.pool.get().await.unwrap();
    let rows = c.query("SELECT page, source, visitors FROM visits ORDER BY page, source", &[]).await.unwrap();
    rows.iter().map(|r| (r.get(0), r.get(1), r.get(2))).collect()
}

fn rows(want: &[(&str, &str, i32)]) -> Vec<(String, String, i32)> {
    want.iter().map(|w| (w.0.to_string(), w.1.to_string(), w.2)).collect()
}

#[tokio::test]
async fn people_are_counted_once_a_day() {
    let app = TestApp::new().await;
    open(&app, "/?ref=slack", FIREFOX, "").await;
    save(&app.st).await.unwrap();
    assert_eq!(counted(&app).await, rows(&[("", "slack", 1), ("/", "", 1)]));
    open(&app, "/privacy", FIREFOX, "https://github.com/hackclub/kairos").await;
    open(&app, "/", FIREFOX, "https://github.com/hackclub/kairos").await;
    open(&app, "/", "Mozilla/5.0 (Macintosh) Safari/605", "https://github.com/x").await;
    for agent in ["Slackbot-LinkExpanding 1.0", "Mozilla/5.0 (compatible; Googlebot/2.1)", "curl/8.9", ""] {
        open(&app, "/", agent, "").await;
    }
    open(&app, "/install.sh", "curl/8.9", "").await;
    open(&app, "/install.ps1", "Mozilla/5.0 (Windows NT; Windows NT 10.0) WindowsPowerShell/5.1", "").await;
    open(&app, "/install.sh", FIREFOX, "").await;
    let nowhere = Request::get("/@nobody").header("user-agent", FIREFOX).body(Body::empty()).unwrap();
    assert_eq!(app.send(nowhere).await.status, StatusCode::NOT_FOUND);
    save(&app.st).await.unwrap();
    save(&app.st).await.unwrap();
    let all = rows(&[("", "github.com", 1), ("", "slack", 1), ("/", "", 2), ("/install.ps1", "", 1), ("/install.sh", "", 1), ("/privacy", "", 1)]);
    assert_eq!(counted(&app).await, all);
    app.finish().await;
}

#[tokio::test]
async fn people_signed_in_arent_visitors() {
    let app = TestApp::new().await;
    let cookie = format!("{}=anything", kairos_server::auth::session_cookie(&app.st.config));
    let req = Request::get("/docs").header("user-agent", FIREFOX).header("cookie", cookie).body(Body::empty()).unwrap();
    assert_eq!(app.send(req).await.status, StatusCode::OK);
    save(&app.st).await.unwrap();
    assert_eq!(counted(&app).await, []);
    app.finish().await;
}

#[tokio::test]
async fn a_count_that_cant_be_saved_waits() {
    let app = TestApp::new().await;
    open(&app, "/", FIREFOX, "").await;
    app.exec("ALTER TABLE visits RENAME TO away").await;
    assert!(save(&app.st).await.is_err());
    app.exec("ALTER TABLE away RENAME TO visits").await;
    save(&app.st).await.unwrap();
    assert_eq!(counted(&app).await, rows(&[("", "", 1), ("/", "", 1)]));
    app.finish().await;
}
