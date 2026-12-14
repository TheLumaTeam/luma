//! Notifications owned by the core.
//!
//! Every notification is stored with its priority, why it was or wasn't
//! shown, and whether the user read it, so history survives restarts and is
//! the same in every client. Policy (mute, quiet hours, duplicates) is applied
//! here once, when a notification is recorded; clients only render.
//!
//! Showing a notification is a claim: the first deliverer to claim it (the
//! desktop app through the gateway, or the gateway's own system fallback)
//! shows it, and nobody else does.

use anyhow::{Result, bail};
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::runtime::{RuntimeStore, new_id, now};

pub const MIGRATION_V14: &str = "BEGIN IMMEDIATE;
    CREATE TABLE notifications (
        id TEXT PRIMARY KEY,
        agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
        task_id TEXT,
        kind TEXT NOT NULL,
        priority TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        dedup_key TEXT,
        occurrences INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        read_at INTEGER,
        delivered_at INTEGER,
        delivered_by TEXT,
        suppressed TEXT
    );
    CREATE INDEX notifications_recent ON notifications(updated_at DESC);
    CREATE INDEX notifications_dedup ON notifications(dedup_key, updated_at);
    CREATE INDEX notifications_pending ON notifications(delivered_at, suppressed, created_at);
    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    );
    PRAGMA user_version = 14;
    COMMIT;";

/// A repeat with the same key inside this window updates the earlier
/// notification instead of alerting again.
pub const DEDUP_WINDOW_SECONDS: i64 = 10 * 60;
/// Notifications nobody delivered within this time are not shown late.
pub const DELIVERY_WINDOW_SECONDS: i64 = 15 * 60;
const MAX_STORED: i64 = 2_000;
const MAX_TITLE_CHARS: usize = 120;
const MAX_BODY_CHARS: usize = 1_000;
const SETTINGS_KEY: &str = "notifications";

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    Low,
    Normal,
    High,
    /// Breaks through quiet hours. Mute still applies.
    Urgent,
}

impl Priority {
    fn as_str(self) -> &'static str {
        match self {
            Priority::Low => "low",
            Priority::Normal => "normal",
            Priority::High => "high",
            Priority::Urgent => "urgent",
        }
    }

    fn parse(value: &str) -> Self {
        match value {
            "low" => Priority::Low,
            "high" => Priority::High,
            "urgent" => Priority::Urgent,
            _ => Priority::Normal,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NotificationRecord {
    pub id: String,
    pub agent_id: Option<String>,
    pub task_id: Option<String>,
    /// What happened: `completed`, `question`, `approval`, `message`,
    /// `failed`, `proposal`, ...
    pub kind: String,
    pub priority: Priority,
    pub title: String,
    pub body: String,
    pub dedup_key: Option<String>,
    pub occurrences: u32,
    pub created_at: i64,
    pub updated_at: i64,
    pub read_at: Option<i64>,
    pub delivered_at: Option<i64>,
    /// `desktop`, `system`, or `expired` when nobody delivered it in time.
    pub delivered_by: Option<String>,
    /// Why it was recorded without being shown: `disabled`, `muted`,
    /// `quiet_hours`.
    pub suppressed: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct NotificationSettings {
    pub enabled: bool,
    pub quiet_hours_enabled: bool,
    /// Local "HH:MM". A start later than the end runs overnight.
    pub quiet_start: String,
    pub quiet_end: String,
    pub muted_agents: Vec<String>,
    /// With no desktop app running, show notifications through the native
    /// operating-system notification service.
    pub system_fallback: bool,
    /// Play a sound when a notification needs the user (high priority or
    /// above: questions, approvals, failures).
    pub sound: bool,
    /// False until the user saves settings once; lets clients migrate older
    /// client-side preferences exactly once.
    pub customized: bool,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            quiet_hours_enabled: false,
            quiet_start: "22:00".into(),
            quiet_end: "08:00".into(),
            muted_agents: Vec::new(),
            system_fallback: true,
            sound: true,
            customized: false,
        }
    }
}

fn minutes_of(value: &str) -> Option<u32> {
    let (hours, minutes) = value.split_once(':')?;
    if hours.len() != 2 || minutes.len() != 2 {
        return None;
    }
    let hours: u32 = hours.parse().ok()?;
    let minutes: u32 = minutes.parse().ok()?;
    (hours < 24 && minutes < 60).then_some(hours * 60 + minutes)
}

impl NotificationSettings {
    pub fn validate(mut self) -> Result<Self> {
        if minutes_of(&self.quiet_start).is_none() || minutes_of(&self.quiet_end).is_none() {
            bail!("quiet hours must use HH:MM times");
        }
        self.muted_agents.retain(|id| !id.trim().is_empty());
        self.muted_agents.sort();
        self.muted_agents.dedup();
        self.muted_agents.truncate(500);
        Ok(self)
    }

    /// Whether `minute` (minutes after local midnight) is inside quiet hours.
    pub fn in_quiet_hours(&self, minute: u32) -> bool {
        if !self.quiet_hours_enabled {
            return false;
        }
        let (Some(start), Some(end)) = (minutes_of(&self.quiet_start), minutes_of(&self.quiet_end))
        else {
            return false;
        };
        if start <= end {
            minute >= start && minute < end
        } else {
            minute >= start || minute < end
        }
    }

    /// Whether showing `notification` should also play a sound.
    pub fn wants_sound(&self, notification: &NotificationRecord) -> bool {
        self.sound && notification.priority >= Priority::High
    }

    /// Why a notification would be held back now, if it would.
    pub fn suppression(
        &self,
        agent_id: Option<&str>,
        priority: Priority,
        minute: u32,
    ) -> Option<&'static str> {
        if !self.enabled {
            return Some("disabled");
        }
        if agent_id.is_some_and(|id| self.muted_agents.iter().any(|muted| muted == id)) {
            return Some("muted");
        }
        if priority < Priority::Urgent && self.in_quiet_hours(minute) {
            return Some("quiet_hours");
        }
        None
    }
}

fn local_minute() -> u32 {
    use chrono::Timelike;
    let time = chrono::Local::now();
    time.hour() * 60 + time.minute()
}

fn bounded(value: &str, max: usize) -> String {
    let value = value.trim();
    if value.chars().count() <= max {
        return value.to_owned();
    }
    let mut text: String = value.chars().take(max.saturating_sub(1)).collect();
    text.push('…');
    text
}

/// A notification to record.
#[derive(Debug, Clone)]
pub struct NewNotification<'a> {
    pub agent_id: Option<&'a str>,
    pub task_id: Option<&'a str>,
    pub kind: &'a str,
    pub priority: Priority,
    pub title: &'a str,
    pub body: &'a str,
    /// Repeats with the same key inside [`DEDUP_WINDOW_SECONDS`] update the
    /// earlier notification rather than alerting again.
    pub dedup_key: Option<&'a str>,
}

/// What [`RuntimeStore::record_notification`] did.
#[derive(Debug, Clone)]
pub struct Recorded {
    pub notification: NotificationRecord,
    /// True when an earlier unread notification absorbed this one.
    pub deduplicated: bool,
}

const COLUMNS: &str = "id,agent_id,task_id,kind,priority,title,body,dedup_key,occurrences,created_at,updated_at,read_at,delivered_at,delivered_by,suppressed";

fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<NotificationRecord> {
    Ok(NotificationRecord {
        id: row.get(0)?,
        agent_id: row.get(1)?,
        task_id: row.get(2)?,
        kind: row.get(3)?,
        priority: Priority::parse(&row.get::<_, String>(4)?),
        title: row.get(5)?,
        body: row.get(6)?,
        dedup_key: row.get(7)?,
        occurrences: row.get::<_, i64>(8)?.max(1) as u32,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        read_at: row.get(11)?,
        delivered_at: row.get(12)?,
        delivered_by: row.get(13)?,
        suppressed: row.get(14)?,
    })
}

impl RuntimeStore {
    pub fn notification_settings(&self) -> Result<NotificationSettings> {
        let db = self.db()?;
        let value: Option<String> = db
            .query_row(
                "SELECT value FROM settings WHERE key=?1",
                [SETTINGS_KEY],
                |row| row.get(0),
            )
            .optional()?;
        Ok(value
            .and_then(|value| serde_json::from_str(&value).ok())
            .unwrap_or_default())
    }

    pub fn save_notification_settings(
        &self,
        settings: NotificationSettings,
    ) -> Result<NotificationSettings> {
        let mut settings = settings.validate()?;
        settings.customized = true;
        let db = self.db()?;
        db.execute(
            "INSERT INTO settings (key,value,updated_at) VALUES (?1,?2,?3)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
            params![SETTINGS_KEY, serde_json::to_string(&settings)?, now()],
        )?;
        Ok(settings)
    }

    /// Record a notification, applying mute, quiet hours and duplicate
    /// suppression from the current settings.
    pub fn record_notification(&self, new: NewNotification<'_>) -> Result<Recorded> {
        self.record_notification_at(new, now(), local_minute())
    }

    pub(crate) fn record_notification_at(
        &self,
        new: NewNotification<'_>,
        timestamp: i64,
        minute: u32,
    ) -> Result<Recorded> {
        let title = bounded(new.title, MAX_TITLE_CHARS);
        let body = bounded(new.body, MAX_BODY_CHARS);
        if title.is_empty() {
            bail!("a notification needs a title");
        }
        let settings = self.notification_settings()?;
        let suppressed = settings.suppression(new.agent_id, new.priority, minute);
        let db = self.db()?;
        if let Some(key) = new.dedup_key {
            let existing: Option<String> = db
                .query_row(
                    "SELECT id FROM notifications WHERE dedup_key=?1 AND read_at IS NULL AND updated_at>=?2 ORDER BY updated_at DESC LIMIT 1",
                    params![key, timestamp - DEDUP_WINDOW_SECONDS],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(id) = existing {
                db.execute(
                    "UPDATE notifications SET occurrences=occurrences+1, body=?2, updated_at=?3 WHERE id=?1",
                    params![id, body, timestamp],
                )?;
                let notification = db.query_row(
                    &format!("SELECT {COLUMNS} FROM notifications WHERE id=?1"),
                    [&id],
                    from_row,
                )?;
                return Ok(Recorded {
                    notification,
                    deduplicated: true,
                });
            }
        }
        let notification = NotificationRecord {
            id: new_id("notification"),
            agent_id: new.agent_id.map(str::to_owned),
            task_id: new.task_id.map(str::to_owned),
            kind: new.kind.to_owned(),
            priority: new.priority,
            title,
            body,
            dedup_key: new.dedup_key.map(str::to_owned),
            occurrences: 1,
            created_at: timestamp,
            updated_at: timestamp,
            read_at: None,
            delivered_at: None,
            delivered_by: None,
            suppressed: suppressed.map(str::to_owned),
        };
        db.execute(
            &format!("INSERT INTO notifications ({COLUMNS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?9,NULL,NULL,NULL,?10)"),
            params![
                notification.id,
                notification.agent_id,
                notification.task_id,
                notification.kind,
                notification.priority.as_str(),
                notification.title,
                notification.body,
                notification.dedup_key,
                timestamp,
                notification.suppressed,
            ],
        )?;
        db.execute(
            "DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY updated_at DESC LIMIT ?1)",
            [MAX_STORED],
        )?;
        Ok(Recorded {
            notification,
            deduplicated: false,
        })
    }

    /// Newest first, with the number of unread notifications.
    pub fn list_notifications(
        &self,
        limit: usize,
        unread_only: bool,
    ) -> Result<(Vec<NotificationRecord>, u64)> {
        let db = self.db()?;
        let filter = if unread_only {
            "WHERE read_at IS NULL"
        } else {
            ""
        };
        let mut statement = db.prepare(&format!(
            "SELECT {COLUMNS} FROM notifications {filter} ORDER BY updated_at DESC, created_at DESC LIMIT ?1"
        ))?;
        let records = statement
            .query_map([limit.clamp(1, 500) as i64], from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let unread: i64 = db.query_row(
            "SELECT COUNT(*) FROM notifications WHERE read_at IS NULL",
            [],
            |row| row.get(0),
        )?;
        Ok((records, unread as u64))
    }

    /// Mark the given notifications read, or all of them when `ids` is None.
    pub fn mark_notifications_read(&self, ids: Option<&[String]>) -> Result<usize> {
        let db = self.db()?;
        let timestamp = now();
        let changed = match ids {
            None => db.execute(
                "UPDATE notifications SET read_at=?1 WHERE read_at IS NULL",
                [timestamp],
            )?,
            Some(ids) => {
                let mut changed = 0;
                for id in ids.iter().take(500) {
                    changed += db.execute(
                        "UPDATE notifications SET read_at=?1 WHERE id=?2 AND read_at IS NULL",
                        params![timestamp, id],
                    )?;
                }
                changed
            }
        };
        Ok(changed)
    }

    /// Claim a notification for showing. Only the first claim succeeds.
    pub fn claim_notification(&self, id: &str, by: &str) -> Result<bool> {
        let db = self.db()?;
        Ok(db.execute(
            "UPDATE notifications SET delivered_at=?1, delivered_by=?2 WHERE id=?3 AND delivered_at IS NULL AND suppressed IS NULL",
            params![now(), by, id],
        )? == 1)
    }

    /// Notifications waiting to be shown. Ones nobody showed within
    /// [`DELIVERY_WINDOW_SECONDS`] are marked expired instead of shown late.
    pub fn pending_notifications(&self, timestamp: i64) -> Result<Vec<NotificationRecord>> {
        let db = self.db()?;
        db.execute(
            "UPDATE notifications SET delivered_at=?1, delivered_by='expired' WHERE delivered_at IS NULL AND suppressed IS NULL AND created_at<?2",
            params![timestamp, timestamp - DELIVERY_WINDOW_SECONDS],
        )?;
        let mut statement = db.prepare(&format!(
            "SELECT {COLUMNS} FROM notifications WHERE delivered_at IS NULL AND suppressed IS NULL ORDER BY created_at ASC LIMIT 50"
        ))?;
        let records = statement
            .query_map([], from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(records)
    }
}

/// Show a notification through the native macOS notification center when no
/// desktop app is running.
pub fn show_with_system(notification: &NotificationRecord, sound: bool) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        use mac_notification_sys::Notification;

        let mut native = Notification::new();
        native
            .title("Luma")
            .subtitle(&notification.title)
            .message(&notification.body)
            .asynchronous(true);
        if sound {
            native.default_sound();
        }
        native
            .send()
            .map_err(|error| anyhow::anyhow!("native notification failed: {error}"))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (notification, sound);
        bail!("system notifications without the desktop app are available on macOS only")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::{AgentConfiguration, AgentKind};

    fn store_with_agent() -> (RuntimeStore, String) {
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

    fn new<'a>(agent: &'a str, priority: Priority, key: Option<&'a str>) -> NewNotification<'a> {
        NewNotification {
            agent_id: Some(agent),
            task_id: None,
            kind: "message",
            priority,
            title: "Ada",
            body: "The build is green",
            dedup_key: key,
        }
    }

    #[test]
    fn notifications_persist_and_track_read_state() {
        let (store, agent) = store_with_agent();
        let first = store
            .record_notification_at(new(&agent, Priority::Normal, None), 100, 600)
            .unwrap();
        store
            .record_notification_at(new(&agent, Priority::High, None), 200, 600)
            .unwrap();
        let (list, unread) = store.list_notifications(10, false).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(unread, 2);
        assert_eq!(list[0].priority, Priority::High, "newest first");
        assert_eq!(
            store
                .mark_notifications_read(Some(std::slice::from_ref(&first.notification.id)))
                .unwrap(),
            1
        );
        assert_eq!(store.list_notifications(10, true).unwrap().0.len(), 1);
        assert_eq!(store.mark_notifications_read(None).unwrap(), 1);
        assert_eq!(store.list_notifications(10, false).unwrap().1, 0);
    }

    #[test]
    fn repeats_inside_the_window_update_instead_of_alerting_again() {
        let (store, agent) = store_with_agent();
        let first = store
            .record_notification_at(new(&agent, Priority::Normal, Some("ci")), 1_000, 600)
            .unwrap();
        let again = store
            .record_notification_at(new(&agent, Priority::Normal, Some("ci")), 1_100, 600)
            .unwrap();
        assert!(again.deduplicated);
        assert_eq!(again.notification.id, first.notification.id);
        assert_eq!(again.notification.occurrences, 2);
        // Outside the window, or once read, it alerts again.
        let later = store
            .record_notification_at(
                new(&agent, Priority::Normal, Some("ci")),
                1_100 + DEDUP_WINDOW_SECONDS + 1,
                600,
            )
            .unwrap();
        assert!(!later.deduplicated);
        store.mark_notifications_read(None).unwrap();
        let after_read = store
            .record_notification_at(
                new(&agent, Priority::Normal, Some("ci")),
                1_100 + DEDUP_WINDOW_SECONDS + 2,
                600,
            )
            .unwrap();
        assert!(!after_read.deduplicated);
    }

    #[test]
    fn quiet_hours_hold_back_all_but_urgent_and_mute_holds_back_everything() {
        let (store, agent) = store_with_agent();
        store
            .save_notification_settings(NotificationSettings {
                quiet_hours_enabled: true,
                quiet_start: "22:00".into(),
                quiet_end: "08:00".into(),
                ..NotificationSettings::default()
            })
            .unwrap();
        let night = 23 * 60;
        let quiet = store
            .record_notification_at(new(&agent, Priority::High, None), 1, night)
            .unwrap();
        assert_eq!(
            quiet.notification.suppressed.as_deref(),
            Some("quiet_hours")
        );
        let urgent = store
            .record_notification_at(new(&agent, Priority::Urgent, None), 2, night)
            .unwrap();
        assert_eq!(urgent.notification.suppressed, None);
        let day = store
            .record_notification_at(new(&agent, Priority::Normal, None), 3, 12 * 60)
            .unwrap();
        assert_eq!(day.notification.suppressed, None);

        let mut settings = store.notification_settings().unwrap();
        assert!(settings.customized);
        settings.muted_agents.push(agent.clone());
        store.save_notification_settings(settings).unwrap();
        let muted = store
            .record_notification_at(new(&agent, Priority::Urgent, None), 4, 12 * 60)
            .unwrap();
        assert_eq!(muted.notification.suppressed.as_deref(), Some("muted"));
        // Held-back notifications stay in history but are never delivered.
        assert!(
            !store
                .claim_notification(&muted.notification.id, "desktop")
                .unwrap()
        );
    }

    #[test]
    fn overnight_and_same_day_quiet_hours() {
        let overnight = NotificationSettings {
            quiet_hours_enabled: true,
            ..NotificationSettings::default()
        };
        assert!(overnight.in_quiet_hours(23 * 60));
        assert!(overnight.in_quiet_hours(7 * 60 + 59));
        assert!(!overnight.in_quiet_hours(8 * 60));
        let afternoon = NotificationSettings {
            quiet_hours_enabled: true,
            quiet_start: "13:00".into(),
            quiet_end: "14:00".into(),
            ..NotificationSettings::default()
        };
        assert!(afternoon.in_quiet_hours(13 * 60 + 30));
        assert!(!afternoon.in_quiet_hours(14 * 60));
        assert!(
            NotificationSettings {
                quiet_start: "25:00".into(),
                ..NotificationSettings::default()
            }
            .validate()
            .is_err()
        );
    }

    #[test]
    fn only_the_first_claim_delivers_and_stale_ones_expire() {
        let (store, agent) = store_with_agent();
        let now = crate::runtime::now();
        let fresh = store
            .record_notification_at(new(&agent, Priority::Normal, None), now, 600)
            .unwrap();
        let stale = store
            .record_notification_at(
                new(&agent, Priority::Normal, None),
                now - DELIVERY_WINDOW_SECONDS - 5,
                600,
            )
            .unwrap();
        let pending = store.pending_notifications(now).unwrap();
        assert_eq!(
            pending
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            [fresh.notification.id.as_str()]
        );
        assert!(
            store
                .claim_notification(&fresh.notification.id, "desktop")
                .unwrap()
        );
        assert!(
            !store
                .claim_notification(&fresh.notification.id, "system")
                .unwrap()
        );
        assert!(
            !store
                .claim_notification(&stale.notification.id, "desktop")
                .unwrap()
        );
        assert!(store.pending_notifications(now).unwrap().is_empty());
        let (list, _) = store.list_notifications(10, false).unwrap();
        let stale = list
            .iter()
            .find(|item| item.id == stale.notification.id)
            .unwrap();
        assert_eq!(stale.delivered_by.as_deref(), Some("expired"));
    }

    #[test]
    fn deleting_a_teammate_removes_its_notifications() {
        let (store, agent) = store_with_agent();
        store
            .record_notification_at(new(&agent, Priority::Normal, None), 1, 600)
            .unwrap();
        store.delete_agent(&agent).unwrap();
        assert!(store.list_notifications(10, false).unwrap().0.is_empty());
    }
}
