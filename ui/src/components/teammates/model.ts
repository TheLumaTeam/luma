import type { AgentRecord } from "../../protocol";
import type { Choice } from "../ui/choices";
import type { ToolInfo } from "../../state";

export const NEW_TEAMMATE = "__new";

export type ChatLine = {
  id: string;
  role: "user" | "assistant" | "status" | "tool";
  content: string;
  tool?: ToolInfo;
};

export type SettingId = "personality" | "workspace" | "skills" | "mascot" | "network" | "global";

export function teammateChoices(agents: AgentRecord[]): Choice[] {
  return [
    ...agents.map((agent) => ({
      id: agent.id,
      label: agent.name,
      right: agent.status.replaceAll("_", " "),
    })),
    { id: NEW_TEAMMATE, label: "+ New teammate" },
  ];
}

/** Teammate chat has no approval prompt, so it says where there is one. */
export function taskNotice(status: string | null): string | null {
  return status === "waiting_for_approval"
    ? "This task is waiting for approval. Resolve it with /approvals in luma."
    : null;
}

/** A running task's status, as far as its latest event tells. */
export function taskStatusAfter(
  status: string | null,
  event: { type?: string; data?: unknown },
): string | null {
  if (event.type === "ConfirmationRequired") return "waiting_for_approval";
  if (event.type === "ToolStarted" || event.type === "ToolFinished" || event.type === "TextDelta" || event.type === "SystemMessage")
    return "running";
  return status;
}
