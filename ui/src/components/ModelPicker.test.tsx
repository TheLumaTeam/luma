import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { render } from "ink";

import type { SupportedModel, SupportedProvider } from "../protocol";
import { ModelPicker } from "./ModelPicker";

class FakeStdin extends EventEmitter {
  isTTY = true;
  setRawMode() {}
  setEncoding() {}
  ref() {}
  unref() {}
  read() {
    return null;
  }
}

class FakeStdout extends EventEmitter {
  columns = 100;
  rows = 40;
  isTTY = false;
  last = "";
  write(frame: string) {
    this.last = frame;
    return true;
  }
}

function provider(id: string): SupportedProvider {
  return {
    id,
    name: id,
    description: `${id} models`,
    category: "Cloud",
    protocol: "OpenAiCompatible",
    endpoint: `https://${id}.example/v1`,
    requires_api_key: false,
    supports_model_discovery: true,
    api_key_env: null,
  };
}

const providers = ["alpha", "beta", "gamma"].map(provider);
const models: SupportedModel[] = ["m1", "m2"].map((id) => ({
  id,
  name: id,
  description: null,
  context_window: null,
}));

function frame(props: Partial<Parameters<typeof ModelPicker>[0]>): string {
  const stdout = new FakeStdout();
  const app = render(
    <ModelPicker
      providers={providers}
      models={[]}
      stage="providers"
      scope="global"
      loading={false}
      error={null}
      onSelectProvider={() => {}}
      onChooseModel={() => {}}
      onClose={() => {}}
      {...props}
    />,
    {
      stdout: stdout as unknown as NodeJS.WriteStream,
      stdin: new FakeStdin() as unknown as NodeJS.ReadStream,
      debug: true,
      patchConsole: false,
    },
  );
  // Read the frame before unmounting: in CI mode Ink rewrites the output and
  // ends with a bare newline on unmount, so the last write is not the frame.
  const rendered = stdout.last;
  app.unmount();
  return rendered;
}

const height = (text: string) => text.split("\n").length;

test("the provider list stays in place while models load", () => {
  const idle = frame({});
  const loading = frame({ loading: true });
  expect(loading).toContain("alpha");
  expect(loading).toContain("Loading models…");
  expect(height(loading)).toBe(height(idle));
});

test("saved models are listed while the provider is checked for new ones", () => {
  const idle = frame({ stage: "models", models });
  const refreshing = frame({ stage: "models", models, refreshing: true });
  expect(refreshing).toContain("m1");
  expect(refreshing).toContain("Checking the provider for new models…");
  expect(height(refreshing)).toBe(height(idle));
});
