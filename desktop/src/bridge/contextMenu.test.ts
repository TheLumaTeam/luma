import { describe, expect, test } from "bun:test";
import { contextMenuPlan } from "./contextMenu";

describe("contextMenuPlan", () => {
  test("plain page areas show no menu, so no browser Reload or Inspect", () => {
    expect(contextMenuPlan({ link: null, editable: false, selection: "" })).toEqual({ kind: "none" });
    expect(contextMenuPlan({ link: null, editable: false, selection: "   " })).toEqual({ kind: "none" });
  });

  test("editable fields keep the native menu with spelling and editing", () => {
    expect(contextMenuPlan({ link: null, editable: true, selection: "word" })).toEqual({ kind: "native" });
  });

  test("web links offer opening in the browser and copying", () => {
    expect(contextMenuPlan({ link: "https://example.com", editable: false, selection: "" }))
      .toEqual({ kind: "menu", items: ["open-link", "copy-link"] });
  });

  test("non-web links are not offered", () => {
    expect(contextMenuPlan({ link: "javascript:alert(1)", editable: false, selection: "" })).toEqual({ kind: "none" });
    expect(contextMenuPlan({ link: "tauri://localhost/x", editable: false, selection: "" })).toEqual({ kind: "none" });
  });

  test("selected text offers copy and select all", () => {
    expect(contextMenuPlan({ link: null, editable: false, selection: "hello" }))
      .toEqual({ kind: "menu", items: ["copy", "select-all"] });
  });

  test("a selected link offers both, separated", () => {
    expect(contextMenuPlan({ link: "http://example.com", editable: false, selection: "example" }))
      .toEqual({ kind: "menu", items: ["open-link", "copy-link", "separator", "copy", "select-all"] });
  });
});
