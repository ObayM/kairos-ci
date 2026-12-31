//! Names, providers and limits of models, from OpenRouter's public list. Prices stay in `prices`.

use std::collections::{BTreeMap, HashMap};

use anyhow::{bail, Context, Result};
use deadpool_postgres::GenericClient;
use serde_json::Value;

use crate::prices::{candidates, first_party};
use crate::St;

const URL: &str = "https://openrouter.ai/api/v1/models";
// The real list has hundreds of models; a short one is a broken download.
const MIN_MODELS: usize = 50;

const PROVIDER_ICONS: &[&str] = &[
    "anthropic", "openai", "google", "x-ai", "qwen", "deepseek", "z-ai", "mistralai", "meta", "moonshotai", "nvidia", "tencent", "amazon",
    "minimax", "cohere", "perplexity", "xiaomi", "stepfun", "bytedance", "baidu", "openrouter",
];
const TOOL_ICONS: &[&str] = &[
    "claude-code", "codex", "cursor", "copilot", "antigravity", "gemini-cli", "cline", "roo-code", "kilo", "opencode", "pi", "hermes", "amp",
    "fx",
];

#[derive(Debug, Clone, PartialEq)]
pub struct Info {
    pub name: String,
    pub provider: String,
    pub provider_name: String,
    pub about: String,
    pub context: Option<i64>,
    pub max_output: Option<i64>,
}

fn known(list: &[&'static str], id: &str) -> Option<&'static str> {
    list.iter().find(|i| **i == id).copied()
}

/// The symbol in `icons.svg` for a provider.
pub fn provider_icon(provider: &str) -> Option<&'static str> {
    known(
        PROVIDER_ICONS,
        match provider {
            "meta-llama" => "meta",
            "bytedance-seed" => "bytedance",
            p => p,
        },
    )
}

/// The symbol in `icons.svg` for an AI tool.
pub fn tool_icon(harness: &str) -> Option<&'static str> {
    known(TOOL_ICONS, harness).or(match harness {
        "copilot-cli" => Some("copilot"),
        "qwen-code" => Some("qwen"),
        _ => None,
    })
}

fn key(model: &str) -> String {
    let m = model.trim().to_lowercase();
    m.rsplit('/').next().unwrap_or(&m).replace('.', "-")
}

fn clean(s: &str, max: usize) -> String {
    s.chars().filter(|c| !c.is_control()).take(max).collect::<String>().trim().to_string()
}

/// OpenRouter cuts descriptions off at a length and puts markdown in some; this keeps the whole sentences as plain text.
fn about(s: &str) -> String {
    let s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = String::new();
    let mut rest = s.as_str();
    while let Some(mid) = rest.find("](") {
        let (Some(open), Some(close)) = (rest[..mid].rfind('['), rest[mid..].find(')')) else { break };
        out.push_str(&rest[..open]);
        out.push_str(&rest[open + 1..mid]);
        rest = &rest[mid + close + 1..];
    }
    out.push_str(rest);
    let out = out.replace("**", "").replace('`', "");
    let whole = match out.strip_suffix("...") {
        Some(cut) => cut.rfind(". ").map_or(out.as_str(), |i| &cut[..=i]),
        None => &out,
    };
    clean(whole, 400)
}

fn info_of(v: &Value) -> Option<(String, Info)> {
    let id = v["id"].as_str()?;
    let (provider, _) = id.split_once('/')?;
    // `~` marks a moving alias and `:` a variant (batch, free) of a model listed on its own.
    if id.starts_with('~') || id.contains(':') || id.len() > 200 {
        return None;
    }
    let full = v["name"].as_str()?;
    let (provider_name, name) = full.split_once(": ").unwrap_or((provider, full));
    let count = |v: &Value| v.as_i64().filter(|n| *n > 0);
    Some((
        key(id),
        Info {
            name: clean(name, 80),
            provider: provider.to_string(),
            provider_name: clean(provider_name, 60),
            about: about(v["description"].as_str().unwrap_or("")),
            context: count(&v["context_length"]),
            max_output: count(&v["top_provider"]["max_completion_tokens"]),
        },
    ))
}

fn parse(text: &str) -> Result<BTreeMap<String, Info>> {
    let v: Value = serde_json::from_str(text).context("the model list is not JSON")?;
    let list: BTreeMap<String, Info> = v["data"].as_array().context("the model list has no data")?.iter().filter_map(info_of).collect();
    if list.len() < MIN_MODELS {
        bail!("the model list has only {} models", list.len());
    }
    Ok(list)
}

async fn store(c: &impl GenericClient, list: &BTreeMap<String, Info>) -> Result<()> {
    let models: Vec<&str> = list.keys().map(String::as_str).collect();
    let text = |f: fn(&Info) -> &str| list.values().map(f).collect::<Vec<&str>>();
    let (names, providers) = (text(|i| &i.name), text(|i| &i.provider));
    let (provider_names, abouts) = (text(|i| &i.provider_name), text(|i| &i.about));
    let context: Vec<Option<i64>> = list.values().map(|i| i.context).collect();
    let max_output: Vec<Option<i64>> = list.values().map(|i| i.max_output).collect();
    c.execute(
        "INSERT INTO model_info (model, name, provider, provider_name, about, context, max_output)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::int8[], $7::int8[])
         ON CONFLICT (model) DO UPDATE SET name = EXCLUDED.name, provider = EXCLUDED.provider, provider_name = EXCLUDED.provider_name,
            about = EXCLUDED.about, context = EXCLUDED.context, max_output = EXCLUDED.max_output, updated_at = now()",
        &[&models, &names, &providers, &provider_names, &abouts, &context, &max_output],
    )
    .await?;
    Ok(())
}

pub async fn refresh(st: &St) -> Result<()> {
    let text = st.http.get(URL).send().await?.error_for_status()?.text().await?;
    let list = parse(&text)?;
    store(&st.pool.get().await?, &list).await?;
    tracing::info!(models = list.len(), "model details refreshed");
    Ok(())
}

/// A date or effort the match left out stays on the name, so two rows never look the same.
fn named(name: &str, model: &str, found: &str) -> String {
    match key(model).strip_prefix(found).map(|s| s.trim_start_matches(['-', '@'])) {
        Some(rest) if !rest.is_empty() => format!("{name} {rest}"),
        _ => name.to_string(),
    }
}

/// What is known about each model. One OpenRouter doesn't list still gets its provider when the name gives it away.
pub async fn lookup(c: &impl GenericClient, models: &[String]) -> Result<HashMap<String, Info>> {
    let cands: Vec<(&String, Vec<String>)> = models.iter().map(|m| (m, candidates(m).iter().map(|s| key(s)).collect())).collect();
    let all: Vec<&str> = cands.iter().flat_map(|c| c.1.iter().map(String::as_str)).collect();
    let found: HashMap<String, Info> = c
        .query("SELECT model, name, provider, provider_name, about, context, max_output FROM model_info WHERE model = ANY($1)", &[&all])
        .await?
        .iter()
        .map(|r| {
            let i = Info { name: r.get(1), provider: r.get(2), provider_name: r.get(3), about: r.get(4), context: r.get(5), max_output: r.get(6) };
            (r.get(0), i)
        })
        .collect();
    Ok(cands
        .into_iter()
        .filter_map(|(m, list)| {
            let info = match list.iter().find_map(|k| found.get_key_value(k)) {
                Some((k, i)) => Info { name: named(&i.name, m, k), ..i.clone() },
                None => guess(m)?,
            };
            Some((m.clone(), info))
        })
        .collect())
}

fn guess(model: &str) -> Option<Info> {
    let (provider, provider_name) = match first_party(&key(model))? {
        "gemini" => ("google", "Google"),
        "anthropic" => ("anthropic", "Anthropic"),
        "openai" => ("openai", "OpenAI"),
        "xai" => ("x-ai", "xAI"),
        _ => return None,
    };
    Some(Info { name: model.to_string(), provider: provider.into(), provider_name: provider_name.into(), about: String::new(), context: None, max_output: None })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_icon_is_in_the_sprite() {
        let sprite = include_str!("../static/icons.svg");
        for id in PROVIDER_ICONS.iter().chain(TOOL_ICONS) {
            assert!(sprite.contains(&format!("<symbol id=\"{id}\"")), "{id}");
        }
        assert_eq!((provider_icon("meta-llama"), tool_icon("qwen-code"), tool_icon("freebuff")), (Some("meta"), Some("qwen"), None));
    }

    #[test]
    fn descriptions_become_whole_plain_sentences() {
        assert_eq!(about("GPT-6.1 Pro is [GPT-6.1](https://x.y/z) with `mode` set. **Cost note:** it spends far..."), "GPT-6.1 Pro is GPT-6.1 with mode set.");
        assert_eq!(about("One sentence cut off in the..."), "One sentence cut off in the...");
        assert_eq!(about("Whole. Done."), "Whole. Done.");
        assert_eq!(about("odd ]( text"), "odd ]( text");
    }

    #[test]
    fn aliases_and_variants_are_left_out() {
        let m = |id: &str| json!({ "id": id, "name": "Anthropic: Claude Opus 5.5", "context_length": 1000000, "top_provider": { "max_completion_tokens": null } });
        let (k, i) = info_of(&m("anthropic/claude-opus-5.5")).unwrap();
        assert_eq!((k.as_str(), i.name.as_str(), i.provider_name.as_str()), ("claude-opus-5-5", "Claude Opus 5.5", "Anthropic"));
        assert_eq!((i.context, i.max_output), (Some(1_000_000), None));
        assert!(info_of(&m("anthropic/claude-opus-5.5:batch")).is_none() && info_of(&m("~anthropic/claude-opus-latest")).is_none());
        assert!(parse(&json!({ "data": [m("anthropic/claude-opus-5.5")] }).to_string()).is_err());
    }

    #[test]
    fn a_date_or_effort_stays_on_the_name() {
        assert_eq!(named("Claude Opus 5.5", "claude-opus-5-5", "claude-opus-5-5"), "Claude Opus 5.5");
        assert_eq!(named("Gemini 4 Neon", "gemini-4-neon-high", "gemini-4-neon"), "Gemini 4 Neon high");
        assert_eq!(named("Claude Opus 5.5", "anthropic/claude-opus-5.5-20261101", "claude-opus-5-5"), "Claude Opus 5.5 20261101");
    }

    #[test]
    fn an_unlisted_model_still_gets_its_provider() {
        assert_eq!(guess("claude-next").map(|i| i.provider_name), Some("Anthropic".into()));
        assert_eq!(guess("big-pickle"), None);
    }
}
