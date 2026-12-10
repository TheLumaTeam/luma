import { describe, expect, test } from "bun:test";
import { describeApproval } from "./approvalText";

const action = (tool: string, args: string) => describeApproval(tool, args).action;

describe("describeApproval", () => {
  test("reads a role as a sentence, with or without the tool-name prefix", () => {
    const want = 'set its role to "Chatting about things like a Gen-Z member"';
    expect(action("set_my_role", '{"role":"Chatting about things like a Gen-Z member"}')).toBe(want);
    expect(action("set_my_role", 'set_my_role {"role":"Chatting about things like a Gen-Z member"}')).toBe(want);
  });

  test("names the command, file, and site", () => {
    expect(action("run_command", '{"command":"npm test"}')).toBe('run the command "npm test"');
    expect(action("write_file", '{"path":"/a/b/notes.md","content":"x"}')).toBe('write the file "/a/b/notes.md"');
    expect(action("patch_file", '{"path":"src/App.tsx"}')).toBe('edit the file "src/App.tsx"');
    expect(action("http_request", '{"method":"post","url":"https://www.example.com/x"}')).toBe('send a POST request to "https://www.example.com/x"');
  });

  test("teammate messages, delegation, and schedules include what matters", () => {
    expect(action("message_teammate", '{"teammate":"Ada","message":"Ship it"}')).toBe('message Ada: "Ship it"');
    expect(action("delegate_task", '{"agent_id":"agent_1","task":"Review the PR"}')).toBe('hand a task to a teammate: "Review the PR"');
    expect(action("schedule_task", '{"title":"Standup","prompt":"p","every_minutes":60}')).toBe('schedule "Standup" every hour');
    expect(action("schedule_task", '{"title":"Report","prompt":"p","at":["09:00"],"days":["mon","fri"]}')).toBe('schedule "Report" at 09:00 on mon, fri');
  });

  test("long values are shortened and missing arguments degrade to a plain phrase", () => {
    expect(action("run_command", JSON.stringify({ command: "x".repeat(400) })).length).toBeLessThan(200);
    expect(action("set_my_role", "not json")).toBe("set its role");
    expect(action("write_file", "{}")).toBe("write a file");
  });

  test("plans and unknown tools keep their raw detail visible", () => {
    expect(describeApproval("approve_plan", "1. do it")).toEqual({ action: "you to approve a plan", detailIsContent: true });
    expect(describeApproval("some_new_tool", "{}")).toEqual({ action: "use some new tool", detailIsContent: true });
  });

  test("anything that runs, writes or sends keeps its full request visible", () => {
    for (const tool of ["run_command", "write_file", "patch_file", "http_request", "message_teammate", "delegate_task"]) {
      expect(describeApproval(tool, "{}").detailIsContent).toBe(true);
    }
    // Low-risk tools collapse the raw request until a value had to be shortened.
    expect(describeApproval("set_my_role", '{"role":"Reviewer"}').detailIsContent).toBe(false);
    expect(describeApproval("cancel_scheduled_task", '{"id":"s1"}').detailIsContent).toBe(false);
    expect(describeApproval("set_my_role", JSON.stringify({ role: "r".repeat(300) })).detailIsContent).toBe(true);
  });

  test("a path outside the project is shown in full, not reduced to a file name", () => {
    expect(action("write_file", '{"path":"/Users/me/.ssh/authorized_keys"}')).toBe('write the file "/Users/me/.ssh/authorized_keys"');
  });
});
