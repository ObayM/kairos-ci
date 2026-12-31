use std::collections::{BTreeMap, HashMap};

use askama::Template;
use axum::extract::{Query, State};
use axum::response::Response;
use chrono::{Datelike, NaiveDate};

use super::pages::{chosen, kind, picker, project_path, Picker};
use super::project::PickQ;
use super::{render, Base, Ctx};
use crate::aliases::canon_projects;
use crate::api::events::repo_url;
use crate::auth::SignedIn;
use crate::credit::local_day;
use crate::util::{human, now, Res};
use crate::St;

/// Kinds in a fixed order, so every row's bar lines up the same way.
const ORDER: &[&str] = &["typing", "reading", "remote", "editing", "making", "terminal", "testing", "bridge", "trip"];

pub struct Seg {
    pub color: &'static str,
    pub grow: String,
    pub title: String,
}

pub struct Item {
    pub label: String,
    pub href: Option<String>,
    pub repo: Option<(String, &'static str)>,
    pub last: String,
    pub pct: String,
    pub time: String,
    pub segs: Vec<Seg>,
}

#[derive(Template)]
#[template(path = "projects.html")]
struct Page {
    base: Base,
    picker: Picker,
    items: Vec<Item>,
    legend: Vec<(&'static str, &'static str)>,
}

fn rank(class: &str) -> usize {
    ORDER.iter().position(|c| *c == class).unwrap_or(ORDER.len())
}

fn last_active(day: NaiveDate, today: NaiveDate) -> String {
    match (today - day).num_days() {
        n if n <= 0 => "today".into(),
        1 => "yesterday".into(),
        n @ 2..=6 => format!("{n} days ago"),
        _ if day.year() == today.year() => day.format("%b %-d").to_string(),
        _ => day.format("%b %-d, %Y").to_string(),
    }
}

pub async fn page(State(st): State<St>, ctx: Ctx, SignedIn(s): SignedIn, Query(q): Query<PickQ>) -> Res<Response> {
    let u = &s.user;
    let today = local_day(u.tz(), now());
    let pick = chosen(q.from.as_deref(), q.to.as_deref(), today);
    let c = st.pool.get().await?;
    let per_day: BTreeMap<NaiveDate, f64> = c
        .query("SELECT day, sum(seconds)::float8 FROM user_days WHERE user_id = $1 AND class <> 'agent' GROUP BY day", &[&u.id])
        .await?
        .iter()
        .map(|r| (r.get(0), r.get(1)))
        .collect();
    let (from, to) = pick.unwrap_or_else(|| (per_day.keys().next().copied().unwrap_or(today).min(today), today));
    let mut by: BTreeMap<String, Vec<(String, f64)>> = BTreeMap::new();
    for r in c
        .query(
            "SELECT project, class, sum(seconds)::float8 FROM user_days WHERE user_id = $1 AND day >= $2 AND day <= $3 AND class <> 'agent' GROUP BY 1, 2",
            &[&u.id, &from, &to],
        )
        .await?
    {
        by.entry(r.get(0)).or_default().push((r.get(1), r.get(2)));
    }
    let last: HashMap<String, NaiveDate> = c
        .query("SELECT project, max(day) FROM user_days WHERE user_id = $1 AND class <> 'agent' GROUP BY 1", &[&u.id])
        .await?
        .iter()
        .map(|r| (r.get(0), r.get(1)))
        .collect();
    let repos: HashMap<String, Option<String>> =
        c.query(&format!("SELECT p.id, p.repo_url FROM {} p", canon_projects!()), &[&u.id]).await?.iter().map(|r| (r.get(0), r.get(1))).collect();
    drop(c);

    let mut list: Vec<(String, f64, Vec<(String, f64)>)> = by
        .into_iter()
        .map(|(p, mut classes)| {
            classes.sort_by(|a, b| rank(&a.0).cmp(&rank(&b.0)).then_with(|| a.0.cmp(&b.0)));
            (p, classes.iter().map(|c| c.1).sum::<f64>(), classes)
        })
        .filter(|r| r.1 > 0.0)
        .collect();
    list.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let max = list.first().map_or(0.0, |r| r.1);
    let items = list
        .iter()
        .map(|(project, total, classes)| {
            let repo = (!project.is_empty())
                .then(|| repos.get(project).cloned().flatten().or_else(|| repo_url(project)))
                .flatten()
                .filter(|r| r.starts_with("https://"))
                .map(|r| {
                    let host = if r.starts_with("https://github.com/") { "GitHub" } else { "Repo" };
                    (r, host)
                });
            Item {
                label: if project.is_empty() { "Other".into() } else { project.clone() },
                href: (!project.is_empty()).then(|| project_path(&u.username, project)),
                repo,
                last: last.get(project).map_or_else(String::new, |d| last_active(*d, today)),
                pct: format!("{:.1}", if max > 0.0 { total / max * 100.0 } else { 0.0 }),
                time: human(*total),
                segs: classes
                    .iter()
                    .filter(|c| c.1 > 0.0)
                    .map(|(class, secs)| {
                        let (label, color) = kind(class);
                        Seg { color, grow: format!("{secs:.0}"), title: format!("{label} · {}", human(*secs)) }
                    })
                    .collect(),
            }
        })
        .collect();
    let mut kinds: Vec<&str> = list.iter().flat_map(|r| r.2.iter().filter(|c| c.1 > 0.0).map(|c| c.0.as_str())).collect();
    kinds.sort_by_key(|c| rank(c));
    let mut legend: Vec<(&'static str, &'static str)> = Vec::new();
    for c in kinds {
        let k = kind(c);
        if !legend.contains(&k) {
            legend.push(k);
        }
    }

    let mut picker = picker("/me/projects", from, to, today, &per_day)?;
    picker.all = true;
    if pick.is_none() {
        picker.preset = "all";
        picker.label = "All time".into();
    }
    render(&Page { base: Base::new(&st, &ctx, "Projects · Kairos"), picker, items, legend })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    #[test]
    fn last_active_says_the_day_plainly() {
        let today = d("2026-12-09");
        assert_eq!(last_active(today, today), "today");
        assert_eq!(last_active(d("2026-12-08"), today), "yesterday");
        assert_eq!(last_active(d("2026-12-03"), today), "6 days ago");
        assert_eq!(last_active(d("2026-12-02"), today), "Dec 2");
        assert_eq!(last_active(d("2025-11-20"), today), "Nov 20, 2025");
    }
}
