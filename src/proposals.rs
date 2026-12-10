//! Actions a Teammate suggests and the user approves or dismisses.
//!
//! A background run that finds something worth doing, but that changes
//! things or needs the user's judgment, records a proposal instead of acting.
//! Accepting one queues an ordinary task for that Teammate: it runs with the
//! Teammate's own permissions and approval rules, never more, and the user
//! has seen the exact request before it starts.

use anyhow::{Result, anyhow, bail};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::notifications::{NewNotification, Priority};
use crate::runtime::{RuntimeStore, TaskRecord, new_id, now};

pub const MIGRATION_V16: &str = "BEGIN IMMEDIATE;
    CREATE TABLE proposals (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        origin_task_id TEXT,
        title TEXT NOT NULL,
        reason TEXT NOT NULL,
        action TEXT NOT NULL,
        priority TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('open','accepted','dismissed','expired')),
        dedup_key TEXT,
        from_outside_event INTEGER NOT NULL DEFAULT 0,
        occurrences INTEGER NOT NULL DEFAULT 1,
        result_task_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        resolved_at INTEGER
    );
    CREATE INDEX proposals_status ON proposals(status, agent_id, updated_at);
    PRAGMA user_version = 16;
    COMMIT;";

/// An open proposal nobody acted on in this time is no longer offered.
pub const EXPIRY_SECONDS: i64 = 7 * 24 * 60 * 60;
const MAX_OPEN_PER_AGENT: usize = 20;
const MAX_STORED: i64 = 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProposalStatus {
    Open,
    Accepted,
    Dismissed,
    Expired,
}

impl ProposalStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Accepted => "accepted",
            Self::Dismissed => "dismissed",
            Self::Expired => "expired",
        }
    }

    fn parse(value: &str) -> Result<Self> {
        Ok(match value {
            "open" => Self::Open,
            "accepted" => Self::Accepted,
            "dismissed" => Self::Dismissed,
            "expired" => Self::Expired,
            other => bail!("unknown proposal status: {other}"),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposalRecord {
    pub id: String,
    pub agent_id: String,
    pub origin_task_id: Option<String>,
    pub title: String,
    /// Why the Teammate suggests it.
    pub reason: String,
    /// The exact request the Teammate receives if the user accepts.
    pub action: String,
    pub priority: Priority,
    pub status: ProposalStatus,
    pub dedup_key: Option<String>,
    /// Suggested by a run that a file change or webhook started.
    pub from_outside_event: bool,
    /// How many times the same suggestion was made while open.
    pub occurrences: i64,
    /// The task an accepted proposal queued.
    pub result_task_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    pub resolved_at: Option<i64>,
}

pub struct NewProposal<'a> {
    pub agent_id: &'a str,
    pub origin_task_id: Option<&'a str>,
    pub title: &'a str,
    pub reason: &'a str,
    pub action: &'a str,
    pub priority: Priority,
    pub dedup_key: Option<&'a str>,
    pub from_outside_event: bool,
}

const COLUMNS: &str = "id,agent_id,origin_task_id,title,reason,action,priority,status,dedup_key,from_outside_event,occurrences,result_task_id,created_at,updated_at,resolved_at";

fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProposalRecord> {
    let convert = |index: usize, error: anyhow::Error| {
        rusqlite::Error::FromSqlConversionFailure(index, rusqlite::types::Type::Text, error.into())
    };
    let priority: String = row.get(6)?;
    let status: String = row.get(7)?;
    Ok(ProposalRecord {
        id: row.get(0)?,
        agent_id: row.get(1)?,
        origin_task_id: row.get(2)?,
        title: row.get(3)?,
        reason: row.get(4)?,
        action: row.get(5)?,
        priority: serde_json::from_value(serde_json::Value::String(priority))
            .map_err(|error| convert(6, error.into()))?,
        status: ProposalStatus::parse(&status).map_err(|error| convert(7, error))?,
        dedup_key: row.get(8)?,
        from_outside_event: row.get(9)?,
        occurrences: row.get(10)?,
        result_task_id: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
        resolved_at: row.get(14)?,
    })
}

fn priority_text(priority: Priority) -> String {
    serde_json::to_value(priority)
        .ok()
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_else(|| "normal".into())
}

fn notification_key(id: &str) -> String {
    format!("proposal:{id}")
}

impl RuntimeStore {
    /// Record a suggestion and notify the user. The same open suggestion
    /// (same `dedup_key`) is updated rather than repeated.
    pub fn propose(&self, new: NewProposal<'_>) -> Result<ProposalRecord> {
        let title = new.title.trim();
        let reason = new.reason.trim();
        let action = new.action.trim();
        if title.is_empty() || title.chars().count() > 120 {
            bail!("a proposal needs a title of 1–120 characters");
        }
        if reason.is_empty() || reason.chars().count() > 2_000 {
            bail!("a proposal needs a reason of 1–2000 characters");
        }
        if action.is_empty() || action.chars().count() > 8_000 {
            bail!("a proposal needs an action of 1–8000 characters");
        }
        let dedup_key = new
            .dedup_key
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .map(|key| key.chars().take(200).collect::<String>());
        // Breaking through quiet hours is the user's call, not a Teammate's.
        let priority = new.priority.min(Priority::High);
        let agent = self
            .get_agent(new.agent_id)?
            .ok_or_else(|| anyhow!("agent not found: {}", new.agent_id))?;
        self.expire_proposals(now())?;
        let timestamp = now();
        let existing = match dedup_key.as_deref() {
            Some(key) => {
                let db = self.db()?;
                db.query_row(
                    &format!("SELECT {COLUMNS} FROM proposals WHERE agent_id=?1 AND dedup_key=?2 AND status='open'"),
                    params![new.agent_id, key],
                    from_row,
                )
                .optional()?
            }
            None => None,
        };
        let proposal = if let Some(existing) = existing {
            let db = self.db()?;
            db.execute(
                "UPDATE proposals SET title=?2, reason=?3, action=?4, priority=?5, occurrences=occurrences+1, updated_at=?6, from_outside_event=MAX(from_outside_event,?7) WHERE id=?1",
                params![existing.id, title, reason, action, priority_text(priority), timestamp, new.from_outside_event],
            )?;
            db.query_row(
                &format!("SELECT {COLUMNS} FROM proposals WHERE id=?1"),
                [&existing.id],
                from_row,
            )?
        } else {
            let open = self.list_proposals(Some(new.agent_id), false, MAX_OPEN_PER_AGENT + 1)?;
            if open.len() >= MAX_OPEN_PER_AGENT {
                bail!(
                    "you already have {MAX_OPEN_PER_AGENT} open proposals; wait for the user to act on them"
                );
            }
            let proposal = ProposalRecord {
                id: new_id("proposal"),
                agent_id: new.agent_id.to_owned(),
                origin_task_id: new.origin_task_id.map(str::to_owned),
                title: title.to_owned(),
                reason: reason.to_owned(),
                action: action.to_owned(),
                priority,
                status: ProposalStatus::Open,
                dedup_key,
                from_outside_event: new.from_outside_event,
                occurrences: 1,
                result_task_id: None,
                created_at: timestamp,
                updated_at: timestamp,
                resolved_at: None,
            };
            let db = self.db()?;
            db.execute(
                &format!("INSERT INTO proposals ({COLUMNS}) VALUES (?1,?2,?3,?4,?5,?6,?7,'open',?8,?9,1,NULL,?10,?10,NULL)"),
                params![proposal.id, proposal.agent_id, proposal.origin_task_id, proposal.title, proposal.reason, proposal.action, priority_text(priority), proposal.dedup_key, proposal.from_outside_event, timestamp],
            )?;
            db.execute(
                "DELETE FROM proposals WHERE status<>'open' AND id NOT IN (SELECT id FROM proposals ORDER BY updated_at DESC LIMIT ?1)",
                [MAX_STORED],
            )?;
            proposal
        };
        let notification_title = format!("{} suggests: {}", agent.name, proposal.title);
        self.record_notification(NewNotification {
            agent_id: Some(new.agent_id),
            task_id: new.origin_task_id,
            kind: "proposal",
            priority,
            title: &notification_title,
            body: &proposal.reason,
            dedup_key: Some(&notification_key(&proposal.id)),
        })?;
        self.append_event(
            Some(new.agent_id),
            new.origin_task_id,
            "proposal.created",
            serde_json::to_value(&proposal)?,
        )?;
        Ok(proposal)
    }

    fn expire_proposals(&self, timestamp: i64) -> Result<usize> {
        let db = self.db()?;
        Ok(db.execute(
            "UPDATE proposals SET status='expired', resolved_at=?1 WHERE status='open' AND updated_at<?2",
            params![timestamp, timestamp - EXPIRY_SECONDS],
        )?)
    }

    /// Newest first. Open ones only, unless `include_resolved`.
    pub fn list_proposals(
        &self,
        agent_id: Option<&str>,
        include_resolved: bool,
        limit: usize,
    ) -> Result<Vec<ProposalRecord>> {
        self.expire_proposals(now())?;
        let db = self.db()?;
        let mut statement = db.prepare(&format!(
            "SELECT {COLUMNS} FROM proposals WHERE (?1 IS NULL OR agent_id=?1) AND (?2 OR status='open') ORDER BY updated_at DESC LIMIT ?3"
        ))?;
        let rows = statement
            .query_map(
                params![agent_id, include_resolved, limit.clamp(1, 500) as i64],
                from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    pub fn get_proposal(&self, id: &str) -> Result<Option<ProposalRecord>> {
        let db = self.db()?;
        Ok(db
            .query_row(
                &format!("SELECT {COLUMNS} FROM proposals WHERE id=?1"),
                [id],
                from_row,
            )
            .optional()?)
    }

    /// Accept (queue the action as a normal task for the Teammate) or
    /// dismiss an open proposal. Only one caller can resolve a proposal.
    pub fn resolve_proposal(
        &self,
        id: &str,
        accept: bool,
    ) -> Result<(ProposalRecord, Option<TaskRecord>)> {
        self.expire_proposals(now())?;
        let status = if accept {
            ProposalStatus::Accepted
        } else {
            ProposalStatus::Dismissed
        };
        let timestamp = now();
        {
            let db = self.db()?;
            let claimed = db.execute(
                "UPDATE proposals SET status=?2, resolved_at=?3 WHERE id=?1 AND status='open'",
                params![id, status.as_str(), timestamp],
            )?;
            if claimed == 0 {
                let current = db
                    .query_row("SELECT status FROM proposals WHERE id=?1", [id], |row| {
                        row.get::<_, String>(0)
                    })
                    .optional()?;
                match current {
                    None => bail!("proposal not found: {id}"),
                    Some(status) => bail!("this proposal was already {status}"),
                }
            }
        }
        let proposal = self
            .get_proposal(id)?
            .ok_or_else(|| anyhow!("proposal disappeared: {id}"))?;
        let task = if accept {
            let workspace = self
                .get_agent(&proposal.agent_id)?
                .and_then(|agent| agent.configuration.workspace);
            let request = format!(
                "{}\n\n(You suggested this as \"{}\" and the user approved it.)",
                proposal.action, proposal.title
            );
            match self.create_task(
                &proposal.agent_id,
                &request,
                Some(proposal.title.clone()),
                workspace,
                false,
                None,
            ) {
                Ok(task) => Some(task),
                Err(error) => {
                    // Leave it open so the user can try again.
                    let db = self.db()?;
                    db.execute(
                        "UPDATE proposals SET status='open', resolved_at=NULL WHERE id=?1",
                        [id],
                    )?;
                    return Err(error);
                }
            }
        } else {
            None
        };
        {
            let db = self.db()?;
            if let Some(task) = task.as_ref() {
                db.execute(
                    "UPDATE proposals SET result_task_id=?2 WHERE id=?1",
                    params![id, task.id],
                )?;
            }
            db.execute(
                "UPDATE notifications SET read_at=?2 WHERE dedup_key=?1 AND read_at IS NULL",
                params![notification_key(id), timestamp],
            )?;
        }
        let proposal = self
            .get_proposal(id)?
            .ok_or_else(|| anyhow!("proposal disappeared: {id}"))?;
        self.append_event(
            Some(&proposal.agent_id),
            proposal.result_task_id.as_deref(),
            if accept {
                "proposal.accepted"
            } else {
                "proposal.dismissed"
            },
            serde_json::to_value(&proposal)?,
        )?;
        Ok((proposal, task))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{AgentConfiguration, AgentKind, TaskStatus};

    fn setup() -> (RuntimeStore, String) {
        let store = RuntimeStore::open_in_memory_for_tests();
        let agent = store
            .create_agent(
                "Ada",
                None,
                AgentKind::Teammates,
                AgentConfiguration::default(),
            )
            .unwrap();
        (store, agent.id)
    }

    fn proposal<'a>(agent: &'a str, key: Option<&'a str>, priority: Priority) -> NewProposal<'a> {
        NewProposal {
            agent_id: agent,
            origin_task_id: None,
            title: "Fix the flaky test",
            reason: "CI failed twice on the same test.",
            action: "Make tests/net.rs deterministic and run the suite.",
            priority,
            dedup_key: key,
            from_outside_event: true,
        }
    }

    #[test]
    fn proposals_notify_once_per_suggestion_and_cannot_break_quiet_hours() {
        let (store, agent) = setup();
        let first = store
            .propose(proposal(&agent, Some("flaky"), Priority::Urgent))
            .unwrap();
        assert_eq!(first.priority, Priority::High);
        let again = store
            .propose(proposal(&agent, Some("flaky"), Priority::Normal))
            .unwrap();
        assert_eq!(
            (again.id.as_str(), again.occurrences),
            (first.id.as_str(), 2)
        );
        let (notifications, unread) = store.list_notifications(10, false).unwrap();
        assert_eq!((notifications.len(), unread), (1, 1));
        assert_eq!(notifications[0].kind, "proposal");
        assert_eq!(notifications[0].title, "Ada suggests: Fix the flaky test");
        assert_eq!(
            store.list_proposals(Some(&agent), false, 10).unwrap().len(),
            1
        );
    }

    #[test]
    fn accepting_queues_exactly_the_shown_action_as_a_normal_task() {
        let (store, agent) = setup();
        let open = store
            .propose(proposal(&agent, None, Priority::Normal))
            .unwrap();
        let (accepted, task) = store.resolve_proposal(&open.id, true).unwrap();
        let task = task.unwrap();
        assert_eq!(accepted.status, ProposalStatus::Accepted);
        assert_eq!(accepted.result_task_id.as_deref(), Some(task.id.as_str()));
        assert!(task.request.starts_with(&open.action));
        assert_eq!(task.status, TaskStatus::Queued);
        // An ordinary run: no ceiling, not a background or triggered run.
        assert!(
            task.permission_ceiling.is_none()
                && task.origin_trigger_id.is_none()
                && !task.is_background()
        );
        // The notification is read and the proposal can't be resolved again.
        assert_eq!(store.list_notifications(10, false).unwrap().1, 0);
        assert!(store.resolve_proposal(&open.id, false).is_err());
        assert!(
            store
                .list_proposals(Some(&agent), false, 10)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            store.list_proposals(Some(&agent), true, 10).unwrap().len(),
            1
        );
    }

    #[test]
    fn dismissed_and_stale_proposals_start_nothing() {
        let (store, agent) = setup();
        let open = store
            .propose(proposal(&agent, None, Priority::Low))
            .unwrap();
        let (dismissed, task) = store.resolve_proposal(&open.id, false).unwrap();
        assert_eq!(dismissed.status, ProposalStatus::Dismissed);
        assert!(task.is_none());
        assert!(store.list_tasks(Some(&agent), 10).unwrap().is_empty());

        let stale = store
            .propose(proposal(&agent, None, Priority::Low))
            .unwrap();
        {
            let db = store.db().unwrap();
            db.execute(
                "UPDATE proposals SET updated_at=?2 WHERE id=?1",
                params![stale.id, now() - EXPIRY_SECONDS - 1],
            )
            .unwrap();
        }
        assert!(
            store
                .list_proposals(Some(&agent), false, 10)
                .unwrap()
                .is_empty()
        );
        assert!(store.resolve_proposal(&stale.id, true).is_err());
        assert!(store.list_tasks(Some(&agent), 10).unwrap().is_empty());
    }
}
