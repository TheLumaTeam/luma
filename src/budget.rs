//! Spending limits for Teammates.
//!
//! Costs are known only after a call returns, so a limit stops the next call
//! and can be passed by the one that reaches it.

use anyhow::{Result, bail};
use std::sync::{Arc, Mutex};

use crate::{
    event::AgentEvent,
    runtime::{AgentConfiguration, RuntimeStore, unix_now},
    usage::{UsageTotals, start_of_today},
};

const PAUSE_ACKNOWLEDGEMENT: &str =
    "Paused at a budget limit between steps, so every recorded action had a known outcome.";

pub fn validate(configuration: &AgentConfiguration) -> Result<()> {
    let usd = [
        configuration.daily_budget_usd,
        configuration.task_budget_usd,
    ];
    if usd
        .into_iter()
        .flatten()
        .any(|limit| !limit.is_finite() || limit <= 0.0)
    {
        bail!("a dollar budget must be a number above zero");
    }
    let tokens = [
        configuration.daily_token_budget,
        configuration.task_token_budget,
    ];
    if tokens.into_iter().flatten().any(|limit| limit == 0) {
        bail!("a token limit must be above zero");
    }
    Ok(())
}

fn has_limits(configuration: &AgentConfiguration) -> bool {
    configuration.daily_budget_usd.is_some()
        || configuration.daily_token_budget.is_some()
        || configuration.task_budget_usd.is_some()
        || configuration.task_token_budget.is_some()
}

fn money(amount: f64) -> String {
    if amount < 0.01 {
        // Two places would show a tiny limit as zero.
        format!("${amount}")
    } else {
        format!("${amount:.2}")
    }
}

/// Why no further model call may be made, if a limit has been reached.
fn reached(
    configuration: &AgentConfiguration,
    today: &UsageTotals,
    task: &UsageTotals,
) -> Option<String> {
    let dollars = |totals: &UsageTotals, limit: f64| {
        totals.cost_usd_micros >= (limit * 1_000_000.0).round() as u64
    };
    if let Some(limit) = configuration.daily_budget_usd
        && dollars(today, limit)
    {
        return Some(format!("Reached the daily budget of {}.", money(limit)));
    }
    if let Some(limit) = configuration.daily_token_budget
        && today.total_tokens >= limit
    {
        return Some(format!("Reached the daily limit of {limit} tokens."));
    }
    if let Some(limit) = configuration.task_budget_usd
        && dollars(task, limit)
    {
        return Some(format!("Reached the task budget of {}.", money(limit)));
    }
    if let Some(limit) = configuration.task_token_budget
        && task.total_tokens >= limit
    {
        return Some(format!("Reached the task limit of {limit} tokens."));
    }
    None
}

impl RuntimeStore {
    /// Why a task must not start, judged from the ledger.
    pub fn budget_block(&self, agent_id: &str, task_id: &str) -> Result<Option<String>> {
        let Some(agent) = self.get_agent(agent_id)? else {
            return Ok(None);
        };
        if !has_limits(&agent.configuration) {
            return Ok(None);
        }
        Ok(reached(
            &agent.configuration,
            &self.usage_totals(agent_id, None, Some(start_of_today()))?,
            &self.usage_totals(agent_id, Some(task_id), None)?,
        ))
    }

    /// Why the Teammate's queued work is waiting for tomorrow, if it is.
    pub fn daily_budget_block(&self, agent_id: &str) -> Result<Option<String>> {
        let Some(agent) = self.get_agent(agent_id)? else {
            return Ok(None);
        };
        Ok(reached(
            &agent.configuration,
            &self.usage_totals(agent_id, None, Some(start_of_today()))?,
            &UsageTotals::default(),
        ))
    }

    /// Acknowledge a paused task's journal so it can simply be resumed. Returns
    /// false, changing nothing, when an action's outcome is not known.
    pub fn settle_paused_actions(&self, task_id: &str) -> Result<bool> {
        let (pending, unknown) = self
            .list_task_actions(task_id)?
            .into_iter()
            .filter(|action| action.reconciliation.is_none())
            .fold((0, 0), |(pending, unknown), action| {
                let known = matches!(action.status.as_str(), "finished" | "failed");
                (pending + 1, unknown + usize::from(!known))
            });
        if unknown > 0 {
            return Ok(false);
        }
        if pending > 0 {
            self.reconcile_task_actions(task_id, PAUSE_ACKNOWLEDGEMENT)?;
        }
        Ok(true)
    }
}

/// Checks limits during a run. The gateway writes this run's calls to the ledger
/// after the fact, so they are counted here instead and skipped there.
#[derive(Clone)]
pub struct BudgetGuard {
    store: RuntimeStore,
    agent_id: String,
    task_id: String,
    /// Ledger rows of this task above this ID belong to this run.
    last_earlier_record: i64,
    run: Arc<Mutex<Run>>,
}

#[derive(Default)]
struct Run {
    calls: Vec<(i64, UsageTotals)>,
    warned: bool,
}

impl BudgetGuard {
    pub fn new(store: RuntimeStore, agent_id: &str, task_id: &str) -> Result<Self> {
        let last_earlier_record = store.last_usage_record()?;
        Ok(Self {
            store,
            agent_id: agent_id.to_owned(),
            task_id: task_id.to_owned(),
            last_earlier_record,
            run: Arc::default(),
        })
    }

    fn configuration(&self) -> Result<Option<AgentConfiguration>> {
        // Read live, so a raised or new limit applies to a run in progress.
        Ok(self
            .store
            .get_agent(&self.agent_id)?
            .map(|agent| agent.configuration))
    }

    fn run(&self) -> std::sync::MutexGuard<'_, Run> {
        self.run
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Count a call. Returns a warning the first time a limit cannot see it.
    pub fn observe(&self, event: &AgentEvent) -> Option<String> {
        let call = UsageTotals::of(event)?;
        let configuration = self.configuration().ok().flatten()?;
        let mut run = self.run();
        run.calls.push((unix_now(), call));
        if run.warned || !has_limits(&configuration) {
            return None;
        }
        let dollar_limit =
            configuration.daily_budget_usd.is_some() || configuration.task_budget_usd.is_some();
        let warning = if call.unreported_calls > 0 {
            "The provider sent no token counts for a model call, so budgets can't count it. This run will continue."
        } else if dollar_limit && call.unpriced_calls > 0 {
            "A model call has no price, so dollar budgets can't count it. Add a [[pricing]] entry, or use a token limit. This run will continue."
        } else {
            return None;
        };
        run.warned = true;
        Some(warning.to_owned())
    }

    pub fn exceeded(&self) -> Result<Option<String>> {
        let Some(configuration) = self.configuration()? else {
            return Ok(None);
        };
        if !has_limits(&configuration) {
            return Ok(None);
        }
        let day = start_of_today();
        let this_run = Some((self.task_id.as_str(), self.last_earlier_record));
        let mut today =
            self.store
                .usage_totals_without(&self.agent_id, None, Some(day), this_run)?;
        let mut task =
            self.store
                .usage_totals_without(&self.agent_id, Some(&self.task_id), None, this_run)?;
        for (at, call) in &self.run().calls {
            task.add(call);
            if *at >= day {
                today.add(call);
            }
        }
        Ok(reached(&configuration, &today, &task))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        event::AgentEvent,
        runtime::{AgentConfiguration, AgentKind, RuntimeStore, TaskStatus},
    };

    fn call(tokens: u64, cost: Option<f64>, reported: bool) -> AgentEvent {
        AgentEvent::Usage {
            prompt_tokens: tokens,
            completion_tokens: 0,
            total_tokens: tokens,
            cost_usd: cost.unwrap_or(0.0),
            priced: cost.is_some(),
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            provider: "test".into(),
            model: "test-model".into(),
            reported,
        }
    }

    fn setup(configuration: AgentConfiguration) -> (RuntimeStore, String, String) {
        let store = RuntimeStore::open_in_memory_for_tests();
        let agent = store
            .create_agent("Ada", None, AgentKind::Teammates, configuration)
            .unwrap();
        let task = store
            .create_task(&agent.id, "Plan", None, None, false, None)
            .unwrap();
        (store, agent.id, task.id)
    }

    fn limits(change: impl FnOnce(&mut AgentConfiguration)) -> AgentConfiguration {
        let mut configuration = AgentConfiguration::default();
        change(&mut configuration);
        configuration
    }

    #[test]
    fn without_limits_nothing_is_blocked() {
        let (store, agent, task) = setup(AgentConfiguration::default());
        store
            .record_usage(&agent, &task, &call(1_000_000, Some(99.0), true))
            .unwrap();
        assert_eq!(store.budget_block(&agent, &task).unwrap(), None);
    }

    #[test]
    fn each_kind_of_limit_blocks_once_reached() {
        for (configuration, expected) in [
            (
                limits(|c| c.daily_budget_usd = Some(2.0)),
                "daily budget of $2.00",
            ),
            (
                limits(|c| c.daily_token_budget = Some(500)),
                "daily limit of 500 tokens",
            ),
            (
                limits(|c| c.task_budget_usd = Some(2.0)),
                "task budget of $2.00",
            ),
            (
                limits(|c| c.task_token_budget = Some(500)),
                "task limit of 500 tokens",
            ),
        ] {
            let (store, agent, task) = setup(configuration);
            store
                .record_usage(&agent, &task, &call(499, Some(1.99), true))
                .unwrap();
            assert_eq!(
                store.budget_block(&agent, &task).unwrap(),
                None,
                "{expected}"
            );
            store
                .record_usage(&agent, &task, &call(1, Some(0.01), true))
                .unwrap();
            let reason = store.budget_block(&agent, &task).unwrap().unwrap();
            assert!(reason.contains(expected), "{reason}");
        }
    }

    #[test]
    fn a_task_limit_does_not_count_other_tasks_but_a_daily_one_does() {
        let (store, agent, task) = setup(limits(|c| {
            c.task_token_budget = Some(100);
            c.daily_token_budget = Some(1_000);
        }));
        store
            .record_usage(&agent, "another", &call(900, None, true))
            .unwrap();
        assert_eq!(store.budget_block(&agent, &task).unwrap(), None);
        store
            .record_usage(&agent, "another", &call(100, None, true))
            .unwrap();
        assert!(
            store
                .budget_block(&agent, &task)
                .unwrap()
                .unwrap()
                .contains("daily")
        );
    }

    #[test]
    fn a_tiny_budget_is_not_shown_as_zero() {
        assert_eq!(money(0.001), "$0.001");
        assert_eq!(money(2.0), "$2.00");
    }

    #[test]
    fn limits_must_be_positive_numbers() {
        let store = RuntimeStore::open_in_memory_for_tests();
        for configuration in [
            limits(|c| c.daily_budget_usd = Some(0.0)),
            limits(|c| c.task_budget_usd = Some(f64::NAN)),
            limits(|c| c.daily_token_budget = Some(0)),
            limits(|c| c.task_token_budget = Some(0)),
        ] {
            assert!(
                store
                    .create_agent("Bo", None, AgentKind::Teammates, configuration)
                    .is_err()
            );
        }
    }

    #[test]
    fn a_run_counts_its_own_calls_once_however_far_the_ledger_lags() {
        let (store, agent, task) = setup(limits(|c| c.task_token_budget = Some(300)));
        // Spent by an earlier run of the same task.
        store
            .record_usage(&agent, &task, &call(100, None, true))
            .unwrap();
        let guard = BudgetGuard::new(store.clone(), &agent, &task).unwrap();
        guard.observe(&call(150, None, true));
        assert_eq!(guard.exceeded().unwrap(), None);
        // The gateway records the same call later.
        store
            .record_usage(&agent, &task, &call(150, None, true))
            .unwrap();
        assert_eq!(guard.exceeded().unwrap(), None);
        guard.observe(&call(50, None, true));
        assert!(guard.exceeded().unwrap().is_some());
    }

    #[test]
    fn a_run_warns_once_when_a_limit_cannot_see_all_spending() {
        let (store, agent, task) = setup(limits(|c| c.daily_budget_usd = Some(5.0)));
        let guard = BudgetGuard::new(store, &agent, &task).unwrap();
        assert_eq!(guard.observe(&call(10, Some(0.1), true)), None);
        assert!(
            guard
                .observe(&call(10, None, true))
                .unwrap()
                .contains("price")
        );
        assert_eq!(guard.observe(&call(10, None, true)), None);
    }

    #[test]
    fn a_run_without_limits_never_warns() {
        let (store, agent, task) = setup(AgentConfiguration::default());
        let guard = BudgetGuard::new(store, &agent, &task).unwrap();
        assert_eq!(guard.observe(&call(0, None, false)), None);
    }

    #[test]
    fn a_task_paused_between_steps_can_be_queued_again() {
        let (store, _, task) = setup(AgentConfiguration::default());
        store.claim_queued_task(&task).unwrap();
        let action = store.start_task_action(&task, "write_file", "{}").unwrap();
        store
            .finish_task_action(&action.id, Some("written"), false)
            .unwrap();
        store
            .transition_task(&task, TaskStatus::Paused, Some("limit".into()), None)
            .unwrap();
        assert!(store.settle_paused_actions(&task).unwrap());
        let queued = store
            .transition_task(&task, TaskStatus::Queued, None, None)
            .unwrap();
        let recovery = &queued.checkpoint.unwrap()["action_recovery"];
        assert_eq!(recovery["actions"][0]["tool"], "write_file");
    }

    #[test]
    fn a_pause_leaves_uncertain_actions_for_the_user_to_review() {
        let (store, _, task) = setup(AgentConfiguration::default());
        store.claim_queued_task(&task).unwrap();
        store.start_task_action(&task, "run_command", "{}").unwrap();
        store.mark_unfinished_task_actions_uncertain(&task).unwrap();
        store
            .transition_task(&task, TaskStatus::Paused, None, None)
            .unwrap();
        assert!(!store.settle_paused_actions(&task).unwrap());
        assert!(
            store
                .transition_task(&task, TaskStatus::Queued, None, None)
                .is_err()
        );
        // Reviewing the journal is allowed while paused.
        assert_eq!(store.reconcile_task_actions(&task, "checked").unwrap(), 1);
        store
            .transition_task(&task, TaskStatus::Queued, None, None)
            .unwrap();
    }
}
