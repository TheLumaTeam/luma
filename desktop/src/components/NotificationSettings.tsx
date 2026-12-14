import { useEffect, useState } from "react";
import type { AutostartStatus, NotificationSettings as Settings } from "../../../shared/protocol";

/**
 * When Teammates may notify you. Settings live in Core, so the gateway applies
 * the same mute and quiet hours while every Luma window is closed.
 */
export function NotificationSettings({ agentId, name }: { agentId: string; name: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [autostart, setAutostart] = useState<AutostartStatus | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    void window.luma.getNotificationSettings().then(setSettings).catch((reason: unknown) => setError(String(reason)));
    void window.luma.getGatewayAutostart().then(setAutostart).catch(() => setAutostart(null));
  }, []);

  if (!settings) return error ? <p role="alert" className="luma-inspector-empty">{error}</p> : null;

  const save = (change: Partial<Settings>) => {
    const previous = settings;
    const next = { ...settings, ...change };
    setSettings(next);
    setError("");
    window.luma.saveNotificationSettings(next).then(setSettings).catch((reason: unknown) => {
      setSettings(previous);
      setError(String(reason));
    });
  };
  const toggleAutostart = (enabled: boolean) => {
    setError("");
    window.luma.setGatewayAutostart(enabled).then(setAutostart).catch((reason: unknown) => setError(String(reason)));
  };
  const muted = settings.muted_agents.includes(agentId);

  return <>
    <div className="luma-settings-subheading"><h3>Notifications</h3><p>Shown when Luma is in the background or closed. Every notification is kept in the inbox.</p></div>
    <div className="flex flex-col gap-2 text-[12.5px]">
      <label className="flex items-center gap-2"><input type="checkbox" checked={settings.enabled} onChange={(event) => save({ enabled: event.target.checked })} /> Notify me when Teammates finish, reply, or need me</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={muted} disabled={!settings.enabled} onChange={(event) => save({ muted_agents: event.target.checked ? [...settings.muted_agents, agentId] : settings.muted_agents.filter((id) => id !== agentId) })} /> Mute {name}</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={settings.quiet_hours_enabled} disabled={!settings.enabled} onChange={(event) => save({ quiet_hours_enabled: event.target.checked })} /> Quiet hours for all Teammates (urgent items still come through)</label>
      {settings.quiet_hours_enabled && <div className="flex items-center gap-2 pl-6">
        <input type="time" aria-label="Quiet hours start" className="luma-input" value={settings.quiet_start} onChange={(event) => save({ quiet_start: event.target.value })} />
        <span>to</span>
        <input type="time" aria-label="Quiet hours end" className="luma-input" value={settings.quiet_end} onChange={(event) => save({ quiet_end: event.target.value })} />
      </div>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={settings.system_fallback} disabled={!settings.enabled} onChange={(event) => save({ system_fallback: event.target.checked })} /> When Luma isn’t open, show them as system notifications</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={settings.sound} disabled={!settings.enabled} onChange={(event) => save({ sound: event.target.checked })} /> Play a sound when a Teammate needs you</label>
      {autostart?.supported && <label className="flex items-center gap-2"><input type="checkbox" checked={autostart.installed} onChange={(event) => toggleAutostart(event.target.checked)} /> Start Luma in the background when I log in, so schedules and triggers run after a restart</label>}
      {error && <p role="alert" className="text-[var(--luma-danger)]">{error}</p>}
    </div>
  </>;
}
