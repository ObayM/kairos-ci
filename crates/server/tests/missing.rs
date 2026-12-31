mod common;

use axum::http::{Method, StatusCode};
use chrono::{Days, Utc};
use common::{user_id, TestApp};
use kairos_server::accounts;
use serde_json::{json, Value};

fn report() -> Value {
    json!({
        "kind": "missing", "day": Utc::now().date_naive().to_string(),
        "note": "Two hours in OpenCode after lunch",
        "facts": [{"label": "from", "value": "ada"}, {"label": "tools", "value": "OpenCode"}]
    })
}

async fn send(app: &TestApp, token: &str, body: Value) -> StatusCode {
    app.api(Method::POST, "/api/v1/missing", Some(body), Some(token)).await.status
}

#[tokio::test]
async fn reports_belong_to_the_person_and_survive_removing_a_device() {
    let app = TestApp::new().await;
    let mut b = app.browser();
    b.sign_in("Ada Lovelace", "ada@example.com").await;
    let uid = user_id(&app, "ada").await;
    let token = b.pair("laptop").await;
    let body = report();
    assert_eq!(send(&app, "wrong", body.clone()).await, StatusCode::UNAUTHORIZED);
    assert_eq!(send(&app, &token, body.clone()).await, StatusCode::OK);
    let export = b.get("/settings/export").await.json();
    let reports = export["missing_reports"].as_array().unwrap();
    assert_eq!(reports.len(), 1);
    for field in ["kind", "day", "note", "facts"] {
        assert_eq!(reports[0][field], body[field]);
    }
    assert_eq!(reports[0]["device_id"], export["devices"][0]["id"]);
    assert!(reports[0]["at"].is_string() && reports[0]["seen_at"].is_null());
    app.exec("DELETE FROM devices").await;
    assert_eq!(app.count("SELECT count(*) FROM missing_reports WHERE user_id = $1 AND device_id IS NULL", uid).await, 1);
    accounts::delete(&app.st.pool, uid).await.unwrap();
    assert_eq!(app.count("SELECT count(*) FROM missing_reports WHERE user_id = $1", uid).await, 0);
    app.finish().await;
}

#[tokio::test]
async fn checks_each_field_and_the_body_size() {
    let app = TestApp::new().await;
    let mut b = app.browser();
    b.sign_in("Ada Lovelace", "ada@example.com").await;
    let token = b.pair("laptop").await;
    let today = Utc::now().date_naive();
    let fact = json!({"label": "x", "value": "y"});
    for (key, value) in [
        ("kind", json!("anything")),
        ("day", json!("2026-02-30")),
        ("day", json!((today + Days::new(1)).to_string())),
        ("day", json!((today - Days::new(31)).to_string())),
        ("note", json!("é".repeat(2001))),
        ("note", json!("a\tb")),
        ("facts", json!(vec![fact.clone(); 21])),
        ("facts", json!([{"label": "x".repeat(33), "value": "y"}])),
        ("facts", json!([{"label": "x", "value": "y".repeat(1025)}])),
        ("facts", json!([{"label": "x\t", "value": "y"}])),
        ("facts", json!([{"label": "x", "value": "y\u{0}"}])),
    ] {
        let mut bad = report();
        bad[key] = value;
        assert_eq!(send(&app, &token, bad).await, StatusCode::BAD_REQUEST, "{key}");
    }
    let mut body = report();
    body["note"] = json!("x".repeat(16 * 1024));
    assert_eq!(send(&app, &token, body.clone()).await, StatusCode::PAYLOAD_TOO_LARGE);
    body["note"] = json!("é\n".repeat(1000));
    body["day"] = json!((today - Days::new(30)).to_string());
    body["facts"] = json!(vec![fact; 20]);
    body["facts"][0] = json!({"label": "x".repeat(32), "value": "y".repeat(1024)});
    assert_eq!(send(&app, &token, body).await, StatusCode::OK);
    app.finish().await;
}

#[tokio::test]
async fn ten_a_day_across_devices() {
    let app = TestApp::new().await;
    let mut b = app.browser();
    b.sign_in("Ada Lovelace", "ada@example.com").await;
    let laptop = b.pair("laptop").await;
    let desktop = b.pair("desktop").await;
    for i in 0..10 {
        let mut r = report();
        r["kind"] = json!(["other", "too_much", "project"][i % 3]);
        r.as_object_mut().unwrap().remove("note");
        assert_eq!(send(&app, &laptop, r).await, StatusCode::OK);
    }
    assert_eq!(send(&app, &desktop, report()).await, StatusCode::TOO_MANY_REQUESTS);
    let mut other = app.browser();
    other.sign_in("Grace Hopper", "grace@example.com").await;
    let token = other.pair("desktop").await;
    assert_eq!(send(&app, &token, report()).await, StatusCode::OK);
    app.finish().await;
}
