import { useState } from "react";
import type { AgentConfiguration } from "../../../shared/protocol";

type LimitKey = "daily_budget_usd" | "task_budget_usd" | "daily_token_budget" | "task_token_budget";

const FIELDS: Array<{ key: LimitKey; label: string; whole: boolean }> = [
  { key: "daily_budget_usd", label: "Dollars per day", whole: false },
  { key: "task_budget_usd", label: "Dollars per task", whole: false },
  { key: "daily_token_budget", label: "Tokens per day", whole: true },
  { key: "task_token_budget", label: "Tokens per task", whole: true },
];

interface BudgetSettingsProps {
  configuration: AgentConfiguration;
  busy: boolean;
  onSave: (configuration: AgentConfiguration) => void;
}

/** A Teammate's spending limits. Mount with a `key` per Teammate. */
export default function BudgetSettings({ configuration, busy, onSave }: BudgetSettingsProps) {
  const [draft, setDraft] = useState(() => Object.fromEntries(
    FIELDS.map(({ key }) => [key, configuration[key]?.toString() ?? ""]),
  ) as Record<LimitKey, string>);

  const parsed = FIELDS.map(({ key, whole }) => {
    const text = draft[key].trim();
    const value = text === "" ? null : Number(text);
    const valid = value === null || (Number.isFinite(value) && value > 0 && (!whole || Number.isInteger(value)));
    return { key, value, valid };
  });
  const invalid = parsed.some((field) => !field.valid);
  const changed = parsed.some((field) => field.value !== (configuration[field.key] ?? null));

  return <>
    <div className="luma-settings-divider" />
    <div className="luma-settings-subheading"><h3>Budget</h3></div>
    <div className="luma-settings-form-grid">
      {FIELDS.map(({ key, label }) => <label key={key}>{label}
        <input inputMode="decimal" value={draft[key]} onChange={(event) => setDraft((current) => ({ ...current, [key]: event.target.value }))} className="luma-input" placeholder="No limit" />
      </label>)}
    </div>
    <div className="luma-settings-save-row">
      <span>{invalid
        ? "Limits must be numbers above zero, and token limits whole numbers."
        : "Work pauses before the next model call once a limit is reached, so the last call can go over. Dollar limits only count models that have a price."}</span>
      <button type="button" disabled={busy || invalid || !changed} onClick={() => onSave({ ...configuration, ...Object.fromEntries(parsed.map((field) => [field.key, field.value])) })} className="luma-btn-primary">Save budget</button>
    </div>
  </>;
}
