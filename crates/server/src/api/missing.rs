use axum::extract::{rejection::JsonRejection, State};
use axum::http::{HeaderMap, StatusCode};
use axum::Json;
use kairos_core::missing::Report;
use serde_json::{json, Value};

use crate::api::device;
use crate::credit::{day_start, local_day};
use crate::limits::{self, Bucket};
use crate::util::{err, now, Res};
use crate::St;

pub async fn send(State(st): State<St>, h: HeaderMap, body: Result<Json<Report>, JsonRejection>) -> Res<Json<Value>> {
    let d = device::auth(&st, &h).await?;
    let Json(report) = body.map_err(|e| {
        if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
            err(e.status(), "Keep the report under 16 KB.")
        } else {
            err(StatusCode::BAD_REQUEST, "Send one report with a kind, day, optional note and facts.")
        }
    })?;
    let mut c = st.pool.get().await?;
    let tx = c.transaction().await?;
    let zone: String = tx.query_one("SELECT timezone FROM users WHERE id = $1 FOR UPDATE", &[&d.user_id]).await?.get(0);
    let tz = zone.parse().unwrap_or(chrono_tz::UTC);
    let today = local_day(tz, now());
    let day = report.validate(today).map_err(|msg| err(StatusCode::BAD_REQUEST, msg))?;
    let full = || err(StatusCode::TOO_MANY_REQUESTS, "You've sent 10 reports today. Try again tomorrow.");
    limits::check(&st, Bucket::Missing, &format!("{}:{today}", d.user_id)).map_err(|_| full())?;
    // The bucket refills gradually and resets on restart. Count today's reports under the user lock too.
    let count: i64 = tx.query_one("SELECT count(*) FROM missing_reports WHERE user_id = $1 AND at >= to_timestamp($2)",
        &[&d.user_id, &day_start(tz, today)]).await?.get(0);
    if count >= 10 {
        return Err(full());
    }
    tx.execute(
        "INSERT INTO missing_reports (user_id, device_id, kind, day, note, facts) VALUES ($1, $2, $3, $4, $5, $6)",
        &[&d.user_id, &d.id, &report.kind, &day, &report.note, &json!(report.facts)],
    ).await?;
    tx.commit().await?;
    Ok(Json(json!({ "ok": true })))
}
