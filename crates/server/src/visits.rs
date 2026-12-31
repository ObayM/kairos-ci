//! Counts how many people open the public pages and get the installer. There is no cookie, and nothing about a person is
//! saved: who was here today is only in memory, as hashes made with a random salt, and is dropped when the day is over.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

use axum::extract::{MatchedPath, Query, Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode, Uri};
use axum::middleware::Next;
use axum::response::Response;
use chrono::{NaiveDate, Utc};

use crate::limits::{client_ip, ip_key};
use crate::util::{cookie, random_bytes};
use crate::{auth, St};

/// The routes that count, and what they are called.
const PAGES: [(&str, &str); 8] = [
    ("/", "/"),
    ("/privacy", "/privacy"),
    ("/docs", "/docs"),
    ("/leaderboards", "/leaderboards"),
    ("/extension", "/extension"),
    ("/@{username}", "a profile"),
    ("/@{username}/p/{*project}", "a project"),
    ("/timelapse/{user_id}/{mac}/{*project}", "a timelapse"),
];
const INSTALLERS: [&str; 2] = ["/install.sh", "/install.ps1"];
const BOTS: [&str; 9] = ["bot", "crawl", "spider", "slurp", "preview", "externalhit", "headless", "monitor", "lighthouse"];
/// Anyone can put a made-up source in a link, so a day keeps this many and the rest are "other".
const SOURCES: usize = 100;
/// Changing the browser's name makes someone new, so one address only gets this far in a day.
const PER_ADDRESS: u32 = 200;
const PER_DAY: usize = 200_000;
const SAVE_EVERY: Duration = Duration::from_secs(60);

type Code = [u8; 16];

#[derive(Default)]
pub struct Counter(Mutex<Today>);

#[derive(Default)]
struct Today {
    day: NaiveDate,
    salt: [u8; 32],
    seen: HashSet<(&'static str, Code)>,
    addresses: HashMap<Code, u32>,
    sources: HashSet<String>,
    unsaved: HashMap<(NaiveDate, &'static str, String), i32>,
}

struct Visit {
    page: &'static str,
    /// Where they came from, only for pages. Empty when the browser doesn't say.
    source: Option<String>,
    ip: String,
    agent: String,
}

impl Today {
    fn first(&mut self, page: &'static str, who: Code, address: Code) -> bool {
        let n = self.addresses.get(&address).copied().unwrap_or(0);
        if n >= PER_ADDRESS || self.seen.len() >= PER_DAY || !self.seen.insert((page, who)) {
            return false;
        }
        self.addresses.insert(address, n + 1);
        true
    }
}

impl Counter {
    fn on(&self, day: NaiveDate) -> anyhow::Result<std::sync::MutexGuard<'_, Today>> {
        let mut t = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if t.day != day {
            *t = Today { day, salt: random_bytes()?, unsaved: std::mem::take(&mut t.unsaved), ..Today::default() };
        }
        Ok(t)
    }

    fn add(&self, day: NaiveDate, v: Visit) -> anyhow::Result<()> {
        let mut t = self.on(day)?;
        let code = |what: &str| {
            let mut c = Code::default();
            c.copy_from_slice(&blake3::keyed_hash(&t.salt, what.as_bytes()).as_bytes()[..16]);
            c
        };
        let (who, address) = (code(&format!("{}\n{}", v.ip, v.agent)), code(&v.ip));
        if t.first(v.page, who, address) {
            *t.unsaved.entry((day, v.page, String::new())).or_default() += 1;
        }
        if let Some(mut source) = v.source {
            if t.first("", who, address) {
                if !source.is_empty() && !t.sources.contains(&source) {
                    if t.sources.len() < SOURCES {
                        t.sources.insert(source.clone());
                    } else {
                        source = "other".to_string();
                    }
                }
                *t.unsaved.entry((day, "", source)).or_default() += 1;
            }
        }
        Ok(())
    }
}

pub async fn count(State(st): State<St>, req: Request, next: Next) -> Response {
    let visit = look(&st, &req);
    let res = next.run(req).await;
    if let (Some(v), StatusCode::OK) = (visit, res.status()) {
        if let Err(e) = st.visits.add(Utc::now().date_naive(), v) {
            tracing::warn!(error = format!("{e:#}"), "a visit was not counted");
        }
    }
    res
}

fn look(st: &St, req: &Request) -> Option<Visit> {
    if req.method() != Method::GET {
        return None;
    }
    let route = req.extensions().get::<MatchedPath>()?.as_str();
    let agent = text(req.headers(), "user-agent").to_ascii_lowercase();
    if BOTS.iter().any(|b| agent.contains(b)) || text(req.headers(), "sec-purpose").contains("prefetch") {
        return None;
    }
    let (page, source) = if let Some((_, name)) = PAGES.into_iter().find(|p| p.0 == route) {
        // Someone signed in has already found Kairos.
        if !agent.starts_with("mozilla/") || cookie(req.headers(), auth::session_cookie(&st.config)).is_some() {
            return None;
        }
        (name, Some(source(req.uri(), req.headers())))
    } else {
        let p = INSTALLERS.into_iter().find(|p| *p == route)?;
        // Someone reading the script in a browser isn't installing.
        if !["curl", "wget", "powershell"].iter().any(|a| agent.contains(a)) {
            return None;
        }
        (p, None)
    };
    let ip = ip_key(client_ip(req.extensions(), req.headers(), &st.config.trusted_proxies));
    Some(Visit { page, source, ip, agent })
}

fn text<'a>(h: &'a HeaderMap, name: &str) -> &'a str {
    h.get(name).and_then(|v| v.to_str().ok()).unwrap_or_default()
}

/// The `ref` or `utm_source` of the link, or else the site it was on. Never more of the address than that.
fn source(uri: &Uri, h: &HeaderMap) -> String {
    let query = Query::<HashMap<String, String>>::try_from_uri(uri).map(|q| q.0).unwrap_or_default();
    let named = ["ref", "utm_source"].iter().find_map(|k| query.get(*k).and_then(|s| tidy(s)));
    let from = || text(h, header::REFERER.as_str()).parse::<Uri>().ok()?.host().and_then(tidy);
    named.or_else(from).unwrap_or_default()
}

fn tidy(s: &str) -> Option<String> {
    let s = s.trim().to_ascii_lowercase();
    let s = s.strip_prefix("www.").unwrap_or(&s);
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_');
    (!s.is_empty() && s.len() <= 60 && s.chars().all(plain)).then(|| s.to_string())
}

/// Writes what was counted since the last time. What can't be written waits for the next one.
pub async fn save(st: &St) -> anyhow::Result<()> {
    let counted = std::mem::take(&mut st.visits.on(Utc::now().date_naive())?.unsaved);
    if counted.is_empty() {
        return Ok(());
    }
    let written = write(st, &counted).await;
    if written.is_err() {
        let mut t = st.visits.0.lock().unwrap_or_else(|e| e.into_inner());
        for (k, n) in counted {
            *t.unsaved.entry(k).or_default() += n;
        }
    }
    written
}

async fn write(st: &St, counted: &HashMap<(NaiveDate, &'static str, String), i32>) -> anyhow::Result<()> {
    let (mut days, mut pages, mut sources, mut visitors) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for ((day, page, source), n) in counted {
        days.push(*day);
        pages.push(*page);
        sources.push(source.as_str());
        visitors.push(*n);
    }
    st.pool
        .get()
        .await?
        .execute(
            "INSERT INTO visits (day, page, source, visitors) SELECT * FROM unnest($1::date[], $2::text[], $3::text[], $4::int4[])
             ON CONFLICT (day, page, source) DO UPDATE SET visitors = visits.visitors + excluded.visitors",
            &[&days, &pages, &sources, &visitors],
        )
        .await?;
    Ok(())
}

pub fn spawn(st: St) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(SAVE_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            if let Err(e) = save(&st).await {
                tracing::warn!(error = format!("{e:#}"), "visits not saved yet");
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_source_is_a_name_or_a_site_and_nothing_else() {
        let from = |uri: &str, referer: &str| {
            let mut h = HeaderMap::new();
            h.insert(header::REFERER, referer.parse().unwrap());
            source(&uri.parse().unwrap(), &h)
        };
        assert_eq!(from("/", ""), "");
        assert_eq!(from("/", "https://www.google.com/search?q=my+secret"), "google.com");
        assert_eq!(from("/?ref=Slack", "https://github.com/hackclub/kairos"), "slack");
        assert_eq!(from("/?ref=&utm_source=ysws-news", ""), "ysws-news");
        assert_eq!(from("/?ref=%3Cscript%3E", ""), "");
        assert_eq!(from(&format!("/?ref={}", "a".repeat(61)), ""), "");
    }

    fn visit(ip: &str, agent: &str, source: &str) -> Visit {
        Visit { page: "/", source: Some(source.to_string()), ip: ip.to_string(), agent: agent.to_string() }
    }

    fn total(c: &Counter, page: &str) -> i32 {
        c.0.lock().unwrap().unsaved.iter().filter(|(k, _)| k.1 == page).map(|(_, n)| n).sum()
    }

    #[test]
    fn a_new_day_forgets_who_was_here_and_keeps_the_count() {
        let (c, day) = (Counter::default(), NaiveDate::from_ymd_opt(2027, 1, 1).unwrap());
        c.add(day, visit("1.2.3.4", "a", "")).unwrap();
        c.add(day, visit("1.2.3.4", "a", "slack")).unwrap();
        assert_eq!((total(&c, "/"), total(&c, "")), (1, 1));
        let salt = c.0.lock().unwrap().salt;
        let t = c.on(day.succ_opt().unwrap()).unwrap();
        assert!(t.seen.is_empty() && t.addresses.is_empty() && t.salt != salt);
        drop(t);
        c.add(day.succ_opt().unwrap(), visit("1.2.3.4", "a", "")).unwrap();
        assert_eq!(total(&c, "/"), 2);
    }

    #[test]
    fn one_address_cant_make_up_a_crowd_or_use_up_the_sources() {
        let (c, day) = (Counter::default(), NaiveDate::from_ymd_opt(2027, 1, 1).unwrap());
        for n in 0..1000 {
            c.add(day, visit("1.2.3.4", "same", &format!("junk{n}"))).unwrap();
        }
        assert_eq!((total(&c, ""), c.0.lock().unwrap().sources.len()), (1, 1));
        for n in 0..1000 {
            c.add(day, visit("1.2.3.4", &format!("agent {n}"), "")).unwrap();
        }
        assert_eq!(total(&c, "/") + total(&c, ""), PER_ADDRESS as i32);
        for n in 0..150 {
            c.add(day, visit(&format!("10.0.0.{n}"), "a", &format!("site{n}"))).unwrap();
        }
        let t = c.0.lock().unwrap();
        assert_eq!((t.sources.len(), t.unsaved[&(day, "", "other".to_string())]), (SOURCES, 51));
    }
}
