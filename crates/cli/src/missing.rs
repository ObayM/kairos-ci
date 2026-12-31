use std::io::{self, IsTerminal, Read, Write};
use std::time::Duration;

use anyhow::{anyhow, bail, Result};
use chrono::Local;
use kairos_core::missing::{Fact, Report};
use kairos_core::{account, paths, upload};
use reqwest::blocking::Client;
use reqwest::StatusCode;
use serde_json::Value;

const SIGN_IN: &str = "Sign in to Kairos first, then try again.";
const RETRY: &str = "Couldn't send your report. Check your connection and try again.";

fn backend(name: &Value) -> Option<&str> {
    match name.as_str()? {
        s @ ("GetForegroundWindow" | "GetLastInputInfo" | "cgwindowlist" | "cgeventsource" | "x11" | "x11-screensaver"
        | "mutter" | "screensaver-dbus" | "ext-idle-notify" | "gnome-shell" | "kwin" | "sway" | "i3" | "cosmic"
        | "wlr-toplevel" | "hyprland" | "niri") => Some(s),
        _ => None,
    }
}

fn tools(readers: &Value) -> String {
    let mut names = Vec::new();
    for (id, counts) in readers.as_object().into_iter().flatten() {
        let name = match id.as_str() {
            "claude-code" => "Claude Code",
            "codex" => "Codex",
            "cursor" => "Cursor",
            "copilot" => "GitHub Copilot",
            "copilot-cli" => "Copilot CLI",
            "antigravity" => "Antigravity",
            "gemini-cli" => "Gemini CLI",
            "cline" => "Cline",
            "roo-code" => "Roo Code",
            "kilo" => "Kilo",
            "opencode" => "OpenCode",
            "qwen-code" => "Qwen Code",
            "pi" => "Pi",
            "hermes" => "Hermes",
            "amp" => "Amp",
            "freebuff" => "Freebuff",
            "fx" => "fx",
            _ => continue,
        };
        match counts["unreadable"].as_u64().unwrap_or(0) {
            0 => names.push(name.to_string()),
            n => names.push(format!("{name} ({n} unreadable)")),
        }
    }
    if names.is_empty() { "none".into() } else { names.join(", ") }
}

fn facts(status: &Value, user: Option<&str>, quit: bool, waiting: bool) -> Vec<Fact> {
    let mut problems = Vec::new();
    let focus = backend(&status["focus"]);
    let idle = backend(&status["idle"]);
    let running = status.is_object();
    if !running {
        problems.push(if quit { "quit" } else { "not running" });
    } else {
        if status["paused_until"].is_number() {
            problems.push("paused");
        }
        if status["upload_error"].is_string() || status["upload_failures"].as_u64().unwrap_or(0) > 0 {
            problems.push("uploads failing");
        }
        if focus.is_none() {
            problems.push("can't see the window in front");
        }
        if idle.is_none() {
            problems.push("can't see input");
        }
        if status["update_failing"] == true {
            problems.push("update failing");
        }
    }
    let user = user.filter(|s| !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-')));
    let user = user.filter(|_| status["token_rejected"] != true).unwrap_or_else(|| {
        problems.push("signed out");
        "signed out"
    });
    let last = match status["last_upload"].as_f64() {
        Some(t) => match (Local::now().timestamp() as f64 - t) as u64 {
            0..=59 => "just now".into(),
            60..=119 => "1 minute ago".into(),
            s if s < 3600 => format!("{} minutes ago", s / 60),
            3600..=7199 => "1 hour ago".into(),
            s => format!("{} hours ago", s / 3600),
        },
        None => "unknown".to_string(),
    };
    let sees = |b: Option<&str>| b.map_or_else(|| "no".into(), |s| format!("yes ({s})"));
    let system = match std::env::consts::OS {
        "macos" => "macOS",
        "windows" => "Windows",
        "linux" => "Linux",
        other => other,
    };
    let row = |label: &str, value: String| Fact { label: label.into(), value };
    vec![
        row("from", user.into()),
        row("kairos", env!("CARGO_PKG_VERSION").into()),
        row("system", format!("{system}, {}", std::env::consts::ARCH)),
        row("sees", format!("windows {}, mouse and keyboard {}", sees(focus), sees(idle))),
        row("tools", if running { tools(&status["readers"]) } else { "unknown".into() }),
        row("last sent", format!("{last}, {}", if waiting { "uploads waiting" } else { "nothing waiting" })),
        row("problems", if problems.is_empty() { "none".into() } else { problems.join(", ") }),
    ]
}

fn preview() -> Vec<Fact> {
    let dir = paths::data_dir();
    let status = Client::builder().no_proxy().timeout(Duration::from_secs(3)).redirect(reqwest::redirect::Policy::none()).build()
        .and_then(|c| c.get(format!("http://127.0.0.1:{}/v1/status", paths::API_PORT)).send())
        .and_then(|r| r.error_for_status()).and_then(|r| r.json()).unwrap_or(Value::Null);
    let account = account::load(&dir);
    let waiting = upload::next_batch(&dir, &upload::State::load(&dir), 1).is_some();
    facts(&status, account.as_ref().map(|a| a.username.as_str()), dir.join(paths::QUIT_MARKER).exists(), waiting)
}

fn send(body: Vec<u8>) -> Result<()> {
    if body.len() > 16 * 1024 {
        bail!("Keep the report under 16 KB.");
    }
    let report: Report = serde_json::from_slice(&body).map_err(|_| anyhow!("Give kairos missing --send one JSON report on stdin."))?;
    report.validate(Local::now().date_naive()).map_err(|e| anyhow!(e))?;
    let account = account::load(&paths::data_dir()).ok_or_else(|| anyhow!(SIGN_IN))?;
    if !report.facts.iter().any(|f| f.label == "from" && f.value == account.username) {
        bail!("Open the report again after signing in.");
    }
    let response = Client::builder().timeout(Duration::from_secs(15)).redirect(reqwest::redirect::Policy::none()).build()
        .and_then(|c| c.post(format!("{}/api/v1/missing", account.server.trim_end_matches('/')))
            .bearer_auth(&account.token).header("Content-Type", "application/json").body(body).send())
        .map_err(|_| anyhow!(RETRY))?;
    match response.status() {
        StatusCode::UNAUTHORIZED => bail!(SIGN_IN),
        StatusCode::TOO_MANY_REQUESTS => bail!("You've sent 10 reports today. Try again tomorrow."),
        StatusCode::BAD_REQUEST => bail!("Check the day against your Kairos time zone and try again."),
        code if code.is_success() => Ok(()),
        _ => bail!(RETRY),
    }
}

fn ask(question: &str) -> Result<String> {
    print!("{question}");
    io::stdout().flush()?;
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    Ok(line.trim_end_matches(['\r', '\n']).to_string())
}

pub fn command(args: &[String]) -> Result<()> {
    match args {
        [flag] if flag == "--json" => {
            println!("{}", serde_json::to_string(&preview())?);
            return Ok(());
        }
        [flag] if flag == "--send" => {
            let mut body = Vec::new();
            io::stdin().take(16 * 1024 + 1).read_to_end(&mut body)?;
            return send(body);
        }
        [] if !io::stdin().is_terminal() => {
            println!("Run kairos missing in a terminal to review and send a report, or kairos missing --json to see the facts.");
            return Ok(());
        }
        [] => {}
        _ => bail!("usage: kairos missing [--json | --send]"),
    }
    let facts = preview();
    if facts.iter().any(|f| f.label == "from" && f.value == "signed out") {
        bail!("Sign in first with kairos login.");
    }
    let kind = match ask("What looks wrong?   1 time is missing   2 too much time   3 wrong project   4 something else\n> ")?.trim() {
        "1" => "missing",
        "2" => "too_much",
        "3" => "project",
        "4" => "other",
        _ => bail!("Choose a number from 1 to 4."),
    };
    let day = ask("Which day? (Enter for today, or YYYY-MM-DD)\n> ")?;
    let today = Local::now().date_naive();
    let day = if day.is_empty() { today.to_string() } else { day };
    let note = ask("What were you doing? (optional)\n> ")?;
    let report = Report { kind: kind.into(), day, note: (!note.is_empty()).then_some(note), facts };
    report.validate(today).map_err(|e| anyhow!(e))?;
    println!("\nSent with your answers:");
    for fact in &report.facts {
        println!("  {:<11}{}", fact.label, fact.value);
    }
    if matches!(ask("Send it? [y/N] ")?.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
        send(serde_json::to_vec(&report)?)?;
        println!("Your report is in.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn status_text_never_goes_in_the_report() {
        let status = json!({
            "username": "secret", "version": "/secret", "server": "https://secret", "left_alone": {"secret": "secret"},
            "focus": "/secret", "idle": "secret", "focus_error": "secret", "idle_error": "secret",
            "upload_error": "failed to open /secret", "update": "secret", "update_failing": true,
            "readers": {"secret": {"read": 42}, "opencode": {"unreadable": 2, "skipped": {"secret": 1}}}
        });
        let rows = facts(&status, Some("/secret"), false, true);
        let text = serde_json::to_string(&rows).unwrap();
        assert!(!text.contains("secret"));
        assert!(text.contains("OpenCode (2 unreadable)") && text.contains("uploads failing") && text.contains("update failing"));
        assert!(text.contains("signed out") && text.contains("can't see input"));
    }

    #[test]
    fn can_still_copy_when_quit_or_signed_out() {
        let rows = facts(&Value::Null, Some("ada"), true, false);
        assert_eq!(rows[0].value, "ada");
        assert_eq!(rows.last().unwrap().value, "quit");
        let rows = facts(&Value::Null, None, false, false);
        assert_eq!(rows.last().unwrap().value, "not running, signed out");
    }
}
