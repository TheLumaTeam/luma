//! The ledger of model calls made by Teammate tasks.

use anyhow::Result;
use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::{
    event::AgentEvent,
    runtime::{RuntimeStore, unix_now},
};

/// Summed usage. The cost is a lower bound while `unpriced_calls` is not zero.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageTotals {
    pub calls: u64,
    pub prompt_tokens: u64,
    pub completion_tokens: u64,
    pub total_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub cost_usd_micros: u64,
    /// Calls with no known cost, including the unreported ones.
    pub unpriced_calls: u64,
    /// Calls the provider sent no token counts for.
    pub unreported_calls: u64,
}

const SUMMARY_TASKS: i64 = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskUsage {
    pub task_id: String,
    pub totals: UsageTotals,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageSummary {
    /// Since local midnight.
    pub today: UsageTotals,
    pub all_time: UsageTotals,
    /// Why queued work is waiting for the daily budget to reset.
    pub blocked: Option<String>,
    /// The most recently active tasks first.
    pub tasks: Vec<TaskUsage>,
}

/// Unix time of the latest local midnight.
pub fn start_of_today() -> i64 {
    let now = chrono::Local::now();
    now.date_naive()
        .and_time(chrono::NaiveTime::MIN)
        .and_local_timezone(chrono::Local)
        .earliest()
        // Some zones skip midnight when clocks change.
        .map_or_else(|| now.timestamp() - 24 * 60 * 60, |start| start.timestamp())
}

impl UsageTotals {
    /// The totals of one `Usage` event.
    pub fn of(event: &AgentEvent) -> Option<Self> {
        let AgentEvent::Usage {
            prompt_tokens,
            completion_tokens,
            total_tokens,
            cost_usd,
            priced,
            cache_read_tokens,
            cache_write_tokens,
            reported,
            ..
        } = event
        else {
            return None;
        };
        Some(Self {
            calls: 1,
            prompt_tokens: *prompt_tokens,
            completion_tokens: *completion_tokens,
            total_tokens: *total_tokens,
            cache_read_tokens: *cache_read_tokens,
            cache_write_tokens: *cache_write_tokens,
            cost_usd_micros: if *priced {
                (cost_usd * 1_000_000.0).round() as u64
            } else {
                0
            },
            unpriced_calls: u64::from(!priced),
            unreported_calls: u64::from(!reported),
        })
    }

    pub fn add(&mut self, other: &Self) {
        self.calls += other.calls;
        self.prompt_tokens += other.prompt_tokens;
        self.completion_tokens += other.completion_tokens;
        self.total_tokens += other.total_tokens;
        self.cache_read_tokens += other.cache_read_tokens;
        self.cache_write_tokens += other.cache_write_tokens;
        self.cost_usd_micros += other.cost_usd_micros;
        self.unpriced_calls += other.unpriced_calls;
        self.unreported_calls += other.unreported_calls;
    }
}

impl RuntimeStore {
    pub fn last_usage_record(&self) -> Result<i64> {
        Ok(self
            .db()?
            .query_row("SELECT COALESCE(MAX(id),0) FROM usage_records", [], |row| {
                row.get(0)
            })?)
    }

    pub fn usage_summary(&self, agent_id: &str) -> Result<UsageSummary> {
        let task_ids = {
            let db = self.db()?;
            let mut statement = db.prepare(
                "SELECT task_id FROM usage_records WHERE agent_id=?1 GROUP BY task_id ORDER BY MAX(id) DESC LIMIT ?2",
            )?;
            statement
                .query_map(params![agent_id, SUMMARY_TASKS], |row| {
                    row.get::<_, String>(0)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
        };
        Ok(UsageSummary {
            today: self.usage_totals(agent_id, None, Some(start_of_today()))?,
            all_time: self.usage_totals(agent_id, None, None)?,
            blocked: self.daily_budget_block(agent_id)?,
            tasks: task_ids
                .into_iter()
                .map(|task_id| {
                    let totals = self.usage_totals(agent_id, Some(&task_id), None)?;
                    Ok(TaskUsage { task_id, totals })
                })
                .collect::<Result<_>>()?,
        })
    }

    /// Save a `Usage` event to the ledger; other events are ignored.
    pub fn record_usage(&self, agent_id: &str, task_id: &str, event: &AgentEvent) -> Result<()> {
        let AgentEvent::Usage {
            prompt_tokens,
            completion_tokens,
            total_tokens,
            cost_usd,
            priced,
            cache_read_tokens,
            cache_write_tokens,
            provider,
            model,
            reported,
        } = event
        else {
            return Ok(());
        };
        // Kept as priced at the time, so later price changes leave history alone.
        let cost = priced.then(|| (cost_usd * 1_000_000.0).round() as i64);
        self.db()?.execute(
            "INSERT INTO usage_records(agent_id,task_id,provider,model,prompt_tokens,completion_tokens,total_tokens,cache_read_tokens,cache_write_tokens,cost_usd_micros,reported,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![
                agent_id,
                task_id,
                provider,
                model,
                *prompt_tokens as i64,
                *completion_tokens as i64,
                *total_tokens as i64,
                *cache_read_tokens as i64,
                *cache_write_tokens as i64,
                cost,
                reported,
                unix_now()
            ],
        )?;
        Ok(())
    }

    /// Totals for a Teammate, optionally for one task or since a Unix time.
    pub fn usage_totals(
        &self,
        agent_id: &str,
        task_id: Option<&str>,
        since: Option<i64>,
    ) -> Result<UsageTotals> {
        self.usage_totals_without(agent_id, task_id, since, None)
    }

    /// `usage_totals`, leaving out one task's records above a record ID.
    pub fn usage_totals_without(
        &self,
        agent_id: &str,
        task_id: Option<&str>,
        since: Option<i64>,
        without: Option<(&str, i64)>,
    ) -> Result<UsageTotals> {
        Ok(self.db()?.query_row(
            "SELECT COUNT(*),TOTAL(prompt_tokens),TOTAL(completion_tokens),TOTAL(total_tokens),TOTAL(cache_read_tokens),TOTAL(cache_write_tokens),TOTAL(cost_usd_micros),TOTAL(cost_usd_micros IS NULL),TOTAL(reported=0) FROM usage_records WHERE agent_id=?1 AND (?2 IS NULL OR task_id=?2) AND (?3 IS NULL OR created_at>=?3) AND (?4 IS NULL OR NOT (task_id=?4 AND id>?5))",
            params![agent_id, task_id, since, without.map(|(task, _)| task), without.map(|(_, id)| id)],
            |row| {
                // TOTAL yields a float, and zero rather than NULL for no rows.
                let sum = |index| row.get::<_, f64>(index).map(|value| value as u64);
                Ok(UsageTotals {
                    calls: row.get::<_, i64>(0)? as u64,
                    prompt_tokens: sum(1)?,
                    completion_tokens: sum(2)?,
                    total_tokens: sum(3)?,
                    cache_read_tokens: sum(4)?,
                    cache_write_tokens: sum(5)?,
                    cost_usd_micros: sum(6)?,
                    unpriced_calls: sum(7)?,
                    unreported_calls: sum(8)?,
                })
            },
        )?)
    }
}

#[cfg(test)]
mod tests {
    use crate::{
        event::AgentEvent,
        runtime::{AgentConfiguration, AgentKind, RuntimeStore},
    };

    pub(crate) fn call(tokens: u64, cost: Option<f64>, reported: bool) -> AgentEvent {
        AgentEvent::Usage {
            prompt_tokens: tokens,
            completion_tokens: tokens / 2,
            total_tokens: tokens + tokens / 2,
            cost_usd: cost.unwrap_or(0.0),
            priced: cost.is_some(),
            cache_read_tokens: tokens / 4,
            cache_write_tokens: 0,
            provider: "test".into(),
            model: "test-model".into(),
            reported,
        }
    }

    fn setup() -> (RuntimeStore, String, String) {
        let store = RuntimeStore::open_in_memory_for_tests();
        let agent = store
            .create_agent(
                "Ada",
                None,
                AgentKind::Teammates,
                AgentConfiguration::default(),
            )
            .unwrap();
        let task = store
            .create_task(&agent.id, "Plan", None, None, false, None)
            .unwrap();
        (store, agent.id, task.id)
    }

    #[test]
    fn totals_separate_unpriced_and_unreported_calls() {
        let (store, agent, task) = setup();
        store
            .record_usage(&agent, &task, &call(100, Some(0.25), true))
            .unwrap();
        store
            .record_usage(&agent, &task, &call(40, None, true))
            .unwrap();
        store
            .record_usage(&agent, &task, &call(0, None, false))
            .unwrap();
        let totals = store.usage_totals(&agent, Some(&task), None).unwrap();
        assert_eq!(totals.calls, 3);
        assert_eq!(totals.prompt_tokens, 140);
        assert_eq!(totals.total_tokens, 210);
        assert_eq!(totals.cache_read_tokens, 35);
        assert_eq!(totals.cost_usd_micros, 250_000);
        assert_eq!(totals.unpriced_calls, 2);
        assert_eq!(totals.unreported_calls, 1);
    }

    #[test]
    fn events_other_than_usage_are_ignored() {
        let (store, agent, task) = setup();
        store
            .record_usage(&agent, &task, &AgentEvent::Finished)
            .unwrap();
        assert_eq!(store.usage_totals(&agent, None, None).unwrap().calls, 0);
    }

    #[test]
    fn deleting_a_task_keeps_what_it_spent() {
        let (store, agent, task) = setup();
        store
            .record_usage(&agent, &task, &call(100, Some(1.0), true))
            .unwrap();
        store
            .transition_task(&task, crate::runtime::TaskStatus::Cancelled, None, None)
            .unwrap();
        assert!(store.delete_task(&task).unwrap());
        let totals = store.usage_totals(&agent, None, None).unwrap();
        assert_eq!(totals.cost_usd_micros, 1_000_000);
    }

    #[test]
    fn totals_can_start_from_a_point_in_time() {
        let (store, agent, task) = setup();
        store
            .record_usage(&agent, &task, &call(100, Some(1.0), true))
            .unwrap();
        let later = crate::runtime::unix_now() + 60;
        assert_eq!(
            store.usage_totals(&agent, None, Some(later)).unwrap().calls,
            0
        );
        assert_eq!(store.usage_totals(&agent, None, Some(0)).unwrap().calls, 1);
    }

    #[test]
    fn upgrading_copies_earlier_token_counts_without_their_guessed_cost() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("runtime.sqlite3");
        let (agent, task) = {
            let store = RuntimeStore::open(&path).unwrap();
            let agent = store
                .create_agent(
                    "Ada",
                    None,
                    AgentKind::Teammates,
                    AgentConfiguration::default(),
                )
                .unwrap();
            let task = store
                .create_task(&agent.id, "Plan", None, None, false, None)
                .unwrap();
            store
                .append_event(
                    Some(&agent.id),
                    Some(&task.id),
                    "task.agent_event",
                    serde_json::json!({"type":"Usage","data":{"prompt_tokens":100,"completion_tokens":40,"total_tokens":140,"cost_usd":0.9}}),
                )
                .unwrap();
            (agent.id, task.id)
        };
        // Return the database to the previous schema.
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute_batch(
                "PRAGMA foreign_keys = OFF;
                DROP TABLE proposals;
                DROP TABLE event_trigger_backlog; DROP TABLE event_source_deliveries;
                DROP TABLE event_source_files; DROP TABLE event_sources;
                CREATE TABLE event_triggers_v14 AS SELECT id,agent_id,title,prompt,event_type,cooldown_seconds,enabled,last_triggered_at,created_after_sequence,created_at FROM event_triggers;
                DROP TABLE event_triggers; ALTER TABLE event_triggers_v14 RENAME TO event_triggers;
                DROP TABLE notifications; DROP TABLE settings; DROP TABLE usage_records;
                PRAGMA user_version = 12;",
            )
            .unwrap();
        let store = RuntimeStore::open(&path).unwrap();
        let totals = store.usage_totals(&agent, Some(&task), None).unwrap();
        assert_eq!((totals.calls, totals.total_tokens), (1, 140));
        assert_eq!((totals.cost_usd_micros, totals.unpriced_calls), (0, 1));
    }

    #[test]
    fn a_summary_splits_today_from_all_time_and_lists_each_task() {
        let (store, agent, task) = setup();
        let other = store
            .create_task(&agent, "Second", None, None, false, None)
            .unwrap();
        store
            .record_usage(&agent, &task, &call(100, Some(1.0), true))
            .unwrap();
        store
            .db()
            .unwrap()
            .execute("UPDATE usage_records SET created_at=0", [])
            .unwrap();
        store
            .record_usage(&agent, &other.id, &call(40, Some(2.0), true))
            .unwrap();
        let summary = store.usage_summary(&agent).unwrap();
        assert_eq!(summary.all_time.cost_usd_micros, 3_000_000);
        assert_eq!(summary.today.cost_usd_micros, 2_000_000);
        assert_eq!(summary.tasks.len(), 2);
        let spent = |id: &str| {
            summary
                .tasks
                .iter()
                .find(|entry| entry.task_id == id)
                .unwrap()
                .totals
                .cost_usd_micros
        };
        assert_eq!((spent(&task), spent(&other.id)), (1_000_000, 2_000_000));
    }

    #[test]
    fn the_day_starts_at_the_most_recent_local_midnight() {
        use super::start_of_today;
        let now = crate::runtime::unix_now();
        let start = start_of_today();
        assert!(start <= now && now - start <= 25 * 60 * 60);
    }
}
