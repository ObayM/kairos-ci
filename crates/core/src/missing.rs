use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Fact {
    pub label: String,
    pub value: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    pub kind: String,
    pub day: String,
    pub note: Option<String>,
    pub facts: Vec<Fact>,
}

impl Report {
    pub fn validate(&self, today: NaiveDate) -> Result<NaiveDate, &'static str> {
        if !matches!(self.kind.as_str(), "missing" | "too_much" | "project" | "other") {
            return Err("Choose what looks wrong.");
        }
        let day = self.day.parse::<NaiveDate>().ok().filter(|d| d.to_string() == self.day && (0..=30).contains(&(today - *d).num_days()))
            .ok_or("Choose today or a day in the past 30 days (YYYY-MM-DD).")?;
        if let Some(note) = &self.note {
            if note.chars().count() > 1000 {
                return Err("Shorten your note to 1,000 characters or fewer.");
            }
            if note.chars().any(|c| c.is_control() && c != '\n') {
                return Err("Keep tabs and control characters out of your note.");
            }
        }
        if self.facts.len() > 20 {
            return Err("Send at most 20 facts.");
        }
        for fact in &self.facts {
            if fact.label.trim().is_empty() || fact.label.chars().count() > 32 || fact.value.chars().count() > 1024 {
                return Err("Use 1 to 32 characters for each label and at most 1,024 for each value.");
            }
            if fact.label.chars().chain(fact.value.chars()).any(char::is_control) {
                return Err("Remove control characters from the facts.");
            }
        }
        Ok(day)
    }
}
