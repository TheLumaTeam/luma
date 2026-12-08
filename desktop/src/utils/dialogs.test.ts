import { afterEach, describe, expect, test } from "bun:test";
import { alertUser, confirmAction, dialogQueue } from "./dialogs";

let detach: (() => void) | null = null;

function mountHost() {
  detach = dialogQueue.attachHost();
}

afterEach(() => {
  detach?.();
  detach = null;
});

describe("dialogs", () => {
  test("confirm resolves true only on accept", async () => {
    mountHost();
    const answer = confirmAction("Delete it?");
    expect(dialogQueue.current()?.message).toBe("Delete it?");
    dialogQueue.resolve(true);
    expect(await answer).toBe(true);
    expect(dialogQueue.current()).toBeNull();
  });

  test("dismiss resolves false", async () => {
    mountHost();
    const answer = confirmAction("Delete it?");
    dialogQueue.resolve(false);
    expect(await answer).toBe(false);
  });

  test("a second request resolves the first as false", async () => {
    mountHost();
    const first = confirmAction("First?");
    const second = confirmAction("Second?");
    expect(await first).toBe(false);
    expect(dialogQueue.current()?.message).toBe("Second?");
    dialogQueue.resolve(true);
    expect(await second).toBe(true);
  });

  test("with no mounted host a confirm resolves false", async () => {
    expect(await confirmAction("Anyone?")).toBe(false);
    expect(dialogQueue.current()).toBeNull();
  });

  test("unmounting the host dismisses the open request", async () => {
    mountHost();
    const answer = confirmAction("Still there?");
    detach?.();
    detach = null;
    expect(await answer).toBe(false);
  });

  test("alerts resolve when dismissed and use an OK button", async () => {
    mountHost();
    const done = alertUser("Saved.");
    const request = dialogQueue.current();
    expect(request?.kind).toBe("alert");
    expect(request?.confirmLabel).toBe("OK");
    dialogQueue.resolve(false);
    await done;
    expect(dialogQueue.current()).toBeNull();
  });

  test("subscribers hear opens and closes", async () => {
    mountHost();
    let calls = 0;
    const unsubscribe = dialogQueue.subscribe(() => { calls += 1; });
    const answer = confirmAction("Ping?");
    dialogQueue.resolve(true);
    await answer;
    unsubscribe();
    expect(calls).toBe(2);
  });
});
