//! Public stats, kept for a few minutes. Sites that compare trackers ask about everyone over and over, an answer can take
//! seconds, and they hang up before a slow one is ready.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, PoisonError};

use axum::http::StatusCode;
use serde_json::Value;
use tokio::sync::{OwnedMutexGuard, Semaphore};
use tokio::time::{timeout, Duration, Instant};

use crate::util::{err, Res};

const FRESH: Duration = Duration::from_secs(8 * 60);
// Between FRESH and KEPT the old answer is given at once while a new one is worked out.
const KEPT: Duration = Duration::from_secs(15 * 60);
const MOST: usize = 2000;
// Each takes several of the pool's connections.
const AT_ONCE: usize = 3;
const LINE_MAX: Duration = Duration::from_secs(10);

#[derive(Default)]
struct Slot {
    answer: Mutex<Option<(Instant, Arc<Value>)>>,
    turn: Arc<tokio::sync::Mutex<()>>,
}

impl Slot {
    fn younger_than(&self, age: Duration) -> Option<Arc<Value>> {
        let answer = self.answer.lock().unwrap_or_else(PoisonError::into_inner);
        answer.as_ref().filter(|(at, _)| at.elapsed() < age).map(|(_, v)| v.clone())
    }
}

pub struct Kept {
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    room: Arc<Semaphore>,
}

impl Default for Kept {
    fn default() -> Self {
        Kept { slots: Mutex::default(), room: Arc::new(Semaphore::new(AT_ONCE)) }
    }
}

impl Kept {
    /// The answer kept under `key`, or `work`'s. `key` has to hold everything a person can change that must show at once.
    pub async fn get<F>(&self, key: String, work: F) -> Res<Arc<Value>>
    where
        F: Future<Output = Res<Value>> + Send + 'static,
    {
        let slot = self.slot(key);
        if let Some(v) = slot.younger_than(FRESH) {
            return Ok(v);
        }
        let room = self.room.clone();
        if let Some(v) = slot.younger_than(KEPT) {
            if let Ok(turn) = slot.turn.clone().try_lock_owned() {
                tokio::spawn(async move { fill(&slot, turn, &room, work).await });
            }
            return Ok(v);
        }
        // A task of its own, so the answer is there for the next one who asks even if this one hangs up.
        let answer = tokio::spawn(async move {
            let turn = slot.turn.clone().lock_owned().await;
            match slot.younger_than(FRESH) {
                Some(v) => Ok(v),
                None => fill(&slot, turn, &room, work).await,
            }
        });
        answer.await?
    }

    fn slot(&self, key: String) -> Arc<Slot> {
        let mut slots = self.slots.lock().unwrap_or_else(PoisonError::into_inner);
        if slots.len() >= MOST && !slots.contains_key(&key) {
            slots.retain(|_, s| Arc::strong_count(s) > 1 || s.younger_than(KEPT).is_some());
            if slots.len() >= MOST {
                return Arc::default();
            }
        }
        slots.entry(key).or_default().clone()
    }
}

async fn fill<F>(slot: &Slot, _turn: OwnedMutexGuard<()>, room: &Semaphore, work: F) -> Res<Arc<Value>>
where
    F: Future<Output = Res<Value>>,
{
    let _room = timeout(LINE_MAX, room.acquire()).await.map_err(|_| err(StatusCode::SERVICE_UNAVAILABLE, "Too many people are asking right now. Try again in a minute."))??;
    let v = Arc::new(work.await?);
    *slot.answer.lock().unwrap_or_else(PoisonError::into_inner) = Some((Instant::now(), v.clone()));
    Ok(v)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU32, Ordering};

    use serde_json::json;
    use tokio::time::{advance, sleep};

    use super::*;

    #[derive(Clone, Default)]
    struct Counted(Arc<AtomicU32>);

    impl Counted {
        async fn work(self) -> Res<Value> {
            sleep(Duration::from_secs(5)).await;
            Ok(json!(self.0.fetch_add(1, Ordering::SeqCst) + 1))
        }

        fn runs(&self) -> u32 {
            self.0.load(Ordering::SeqCst)
        }
    }

    async fn ask(kept: &Kept, key: &str, work: &Counted) -> Value {
        (*kept.get(key.into(), work.clone().work()).await.ok().expect("an answer")).clone()
    }

    #[tokio::test(start_paused = true)]
    async fn everyone_asking_at_once_shares_one_answer() {
        let (kept, work) = (Kept::default(), Counted::default());
        let (a, b, c) = tokio::join!(ask(&kept, "ada", &work), ask(&kept, "ada", &work), ask(&kept, "ada", &work));
        assert_eq!((a, b, c), (json!(1), json!(1), json!(1)));
        assert_eq!(ask(&kept, "bob", &work).await, json!(2));
    }

    #[tokio::test(start_paused = true)]
    async fn an_answer_nobody_waited_for_is_there_the_next_time() {
        let (kept, work) = (Kept::default(), Counted::default());
        assert!(timeout(Duration::from_secs(4), ask(&kept, "ada", &work)).await.is_err());
        sleep(Duration::from_secs(2)).await;
        let next = timeout(Duration::from_millis(1), ask(&kept, "ada", &work)).await;
        assert_eq!(next.expect("at once"), json!(1));
    }

    #[tokio::test(start_paused = true)]
    async fn an_old_answer_is_given_while_the_new_one_is_worked_out() {
        let (kept, work) = (Kept::default(), Counted::default());
        ask(&kept, "ada", &work).await;
        advance(FRESH).await;
        for _ in 0..3 {
            let old = timeout(Duration::from_millis(1), ask(&kept, "ada", &work)).await;
            assert_eq!(old.expect("at once"), json!(1));
        }
        sleep(Duration::from_secs(6)).await;
        assert_eq!((ask(&kept, "ada", &work).await, work.runs()), (json!(2), 2));
        advance(KEPT).await;
        assert_eq!(ask(&kept, "ada", &work).await, json!(3), "too old to give");
    }

    #[tokio::test(start_paused = true)]
    async fn a_failure_is_not_kept() {
        let (kept, work) = (Kept::default(), Counted::default());
        let failed = kept.get("ada".into(), async { Err(err(StatusCode::UNPROCESSABLE_ENTITY, "Invalid start_date")) }).await;
        assert_eq!(failed.err().expect("the error").status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(ask(&kept, "ada", &work).await, json!(1));
    }

    #[tokio::test(start_paused = true)]
    async fn a_long_line_is_turned_away() {
        let kept = Kept::default();
        let slow = |k: usize| kept.get(k.to_string(), async { sleep(Duration::from_secs(60)).await; Ok(json!(1)) });
        let (a, b, c, d) = tokio::join!(slow(1), slow(2), slow(3), slow(4));
        assert!(a.is_ok() && b.is_ok() && c.is_ok());
        assert_eq!(d.err().expect("turned away").status, StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test(start_paused = true)]
    async fn it_never_grows_past_its_limit() {
        let kept = Kept::default();
        for i in 0..MOST + 50 {
            kept.get(i.to_string(), async { Ok(json!(1)) }).await.ok().expect("an answer");
        }
        assert_eq!(kept.slots.lock().unwrap().len(), MOST);
        advance(KEPT).await;
        kept.get("new".into(), async { Ok(json!(1)) }).await.ok().expect("an answer");
        assert_eq!(kept.slots.lock().unwrap().len(), 1);
    }
}
