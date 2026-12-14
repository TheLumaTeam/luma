import { Box, Text, useInput } from "ink";
import type { DOMElement } from "ink";
import { useEffect, useMemo, useRef, useState } from "react";

import type { SupportedModel, SupportedProvider } from "../protocol";
import { theme } from "../theme";
import { useTerminalMouse } from "../hooks/useTerminalMouse";
import { isTerminalControlInput } from "../hooks/isTerminalControlInput";
import { ChoiceList } from "./ui/ChoiceList";
import type { Choice } from "./ui/choices";
import { KeyHints } from "./ui/KeyHints";
import { SearchLine } from "./ui/SearchLine";

type Props = {
  providers: SupportedProvider[];
  scope: "global" | "session";
  models: SupportedModel[];
  stage: "providers" | "models";
  loading: boolean;
  refreshing?: boolean;
  error: string | null;
  savedApiKeys?: Record<string, string>;
  onSelectProvider: (provider: SupportedProvider, apiKey?: string) => void;
  onChooseModel: (
    model: string,
    provider?: SupportedProvider,
    save?: boolean,
    apiKey?: string | null,
  ) => void;
  onClose: () => void;
};

type CustomStage =
  "name" | "endpoint" | "key" | "model" | "save" | "providerKey";

export function ModelPicker({
  providers,
  models,
  stage,
  loading,
  refreshing = false,
  error,
  savedApiKeys = {},
  scope,
  onSelectProvider,
  onChooseModel,
  onClose,
}: Props) {
  const [index, setIndex] = useState(0);
  const [customStage, setCustomStage] = useState<CustomStage | null>(null);
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [save, setSave] = useState(true);
  const [draftProvider, setDraftProvider] = useState<SupportedProvider | null>(
    null,
  );
  const [pendingProvider, setPendingProvider] =
    useState<SupportedProvider | null>(null);
  const [search, setSearch] = useState("");
  const rootElement = useRef<DOMElement>(null);
  const saveChoiceElement = useRef<DOMElement>(null);

  const { entries, notice } = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const matches = (text: string) => text.toLowerCase().includes(needle);
    type Entry = Choice & { provider?: SupportedProvider; model?: string };
    if (stage === "providers") {
      const found = providers.filter(
        (provider) =>
          provider.id !== "custom-openai" &&
          matches(`${provider.id} ${provider.name} ${provider.description}`),
      );
      return {
        entries: [
          ...found.map(
            (provider): Entry => ({
              id: provider.id,
              label: provider.name,
              note: provider.description,
              provider,
            }),
          ),
          { id: "__custom", label: "Custom provider" } as Entry,
        ],
        notice: needle && found.length === 0 ? "No providers match this search." : null,
      };
    }
    const found = models.filter((item) =>
      matches(`${item.id} ${item.name} ${item.description ?? ""}`),
    );
    return {
      entries: [
        ...found.map(
          (item): Entry => ({
            id: item.id,
            label: item.name,
            note: item.id === item.name ? undefined : item.id,
            model: item.id,
          }),
        ),
        { id: "__manual", label: "Enter a model ID yourself" } as Entry,
      ],
      notice:
        models.length === 0
          ? "This provider returned no models."
          : found.length === 0
            ? "No models match this search."
            : null,
    };
  }, [providers, models, stage, search]);

  useEffect(() => {
    setIndex(0);
    setSearch("");
  }, [stage]);

  function activateEntry(id: string) {
    if (loading) return;
    const selected = entries.find((entry) => entry.id === id);
    if (!selected) return;
    if (stage === "providers") {
      const { provider } = selected;
      if (!provider) setCustomStage("name");
      else if (provider.requires_api_key && !savedApiKeys[provider.id]) {
        setPendingProvider(provider);
        setApiKey("");
        setCustomStage("providerKey");
      } else onSelectProvider(provider);
    } else if (selected.model) {
      if (draftProvider && scope === "global") {
        setModel(selected.model);
        setCustomStage("save");
      } else if (draftProvider) {
        onChooseModel(selected.model, draftProvider, false, apiKey.trim() || null);
      } else onChooseModel(selected.model);
    } else setCustomStage("model");
  }

  useTerminalMouse(rootElement, (event, contains) => {
    if (
      customStage === "save" &&
      event.action === "press" &&
      event.button === 0 &&
      contains(saveChoiceElement.current)
    )
      setSave((value) => !value);
  });

  useInput((input, key) => {
    if (isTerminalControlInput(input)) return;
    if (key.escape) {
      onClose();
      return;
    }
    if (customStage) {
      if (key.backspace || key.delete) {
        if (customStage === "name") setName((value) => value.slice(0, -1));
        if (customStage === "endpoint")
          setEndpoint((value) => value.slice(0, -1));
        if (customStage === "key") setApiKey((value) => value.slice(0, -1));
        if (customStage === "providerKey")
          setApiKey((value) => value.slice(0, -1));
        if (customStage === "model") setModel((value) => value.slice(0, -1));
        return;
      }
      if (key.return) {
        if (customStage === "name" && name.trim()) setCustomStage("endpoint");
        else if (customStage === "endpoint" && endpoint.trim())
          setCustomStage("key");
        else if (customStage === "providerKey" && pendingProvider) {
          onSelectProvider(pendingProvider, apiKey.trim());
          setApiKey("");
          setPendingProvider(null);
          setCustomStage(null);
        } else if (customStage === "key") {
          const provider: SupportedProvider = {
            id: `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
            name: name.trim(),
            description: "Custom OpenAI-compatible API",
            category: "Custom",
            protocol: "OpenAiCompatible",
            endpoint: endpoint.trim().replace(/\/$/, ""),
            requires_api_key: Boolean(apiKey.trim()),
            supports_model_discovery: true,
            api_key_env: null,
          };
          if (provider.supports_model_discovery) {
            setDraftProvider(provider);
            onSelectProvider(provider, apiKey.trim());
            setCustomStage(null);
          } else {
            setDraftProvider(provider);
            setCustomStage("model");
          }
        } else if (customStage === "model" && model.trim()) {
          if (draftProvider && scope === "global") setCustomStage("save");
          else if (draftProvider)
            onChooseModel(
              model.trim(),
              draftProvider,
              false,
              apiKey.trim() || null,
            );
          else onChooseModel(model.trim());
        } else if (customStage === "save" && draftProvider)
          onChooseModel(
            model.trim(),
            draftProvider,
            save,
            apiKey.trim() || null,
          );
        return;
      }
      if (
        customStage === "save" &&
        (input.toLowerCase() === "y" || input.toLowerCase() === "n")
      )
        setSave(input.toLowerCase() === "y");
      else if (!key.ctrl && !key.meta && input) {
        if (customStage === "name") setName((value) => value + input);
        if (customStage === "endpoint") setEndpoint((value) => value + input);
        if (customStage === "key") setApiKey((value) => value + input);
        if (customStage === "providerKey") setApiKey((value) => value + input);
        if (customStage === "model") setModel((value) => value + input);
      }
      return;
    }
    if (key.upArrow || key.downArrow || key.return || key.tab || key.ctrl || key.meta)
      return;
    if (key.backspace || key.delete) setSearch((value) => value.slice(0, -1));
    else if (input) setSearch((value) => value + input);
    else return;
    setIndex(0);
  });

  if (customStage) {
    const current =
      customStage === "name"
        ? name
        : customStage === "endpoint"
          ? endpoint
          : customStage === "key"
            ? apiKey
            : model;
    const prompt =
      customStage === "name"
        ? "Provider name"
        : customStage === "endpoint"
          ? "API base URL"
          : customStage === "key"
            ? "API key (optional)"
            : customStage === "providerKey"
              ? `API key for ${pendingProvider?.name ?? "provider"}`
              : customStage === "model"
                ? "Model ID"
                : "";
    const shown =
      customStage === "key" || customStage === "providerKey"
        ? "•".repeat(apiKey.length)
        : current;
    return (
      <Box ref={rootElement} flexDirection="column">
        {customStage === "save" ? (
          <Box ref={saveChoiceElement} columnGap={2}>
            <Text color={theme.dim}>Save this provider for future use?</Text>
            <Text bold color={theme.acc}>{save ? "Yes" : "No"}</Text>
          </Box>
        ) : (
          <>
            <Text color={theme.dim}>{prompt}</Text>
            <Text color={theme.hi}>
              {shown}
              <Text color={theme.acc}>█</Text>
            </Text>
          </>
        )}
        <Box marginTop={1}>
          <KeyHints
            hints={
              customStage === "save"
                ? ["y yes", "n no", "click to toggle", "enter finish"]
                : ["enter continue"]
            }
            close={{ label: "esc back", onClose }}
          />
        </Box>
      </Box>
    );
  }

  const placeholder =
    scope === "session"
      ? stage === "providers"
        ? "Search providers for this session"
        : "Search models for this session"
      : stage === "providers"
        ? "Search providers"
        : "Search models";

  return (
    <Box ref={rootElement} flexDirection="column">
      <SearchLine value={search} placeholder={placeholder} />
      <Box flexDirection="column" marginTop={1}>
        {notice && !loading ? <Text color={theme.dim}>{notice}</Text> : null}
        {/* The list stays in place while loading, and the status line always
            holds its row, so the picker keeps its size. */}
        <ChoiceList
          items={entries}
          index={index}
          onIndexChange={setIndex}
          onActivate={activateEntry}
          active
        />
        <Text color={theme.dim}>
          {loading
            ? stage === "providers" && providers.length === 0
              ? "Loading providers…"
              : stage === "providers"
                ? "Loading models…"
                : "Loading…"
            : refreshing
              ? "Checking the provider for new models…"
              : " "}
        </Text>
        {error ? <Text color={theme.rem}>{error}</Text> : null}
      </Box>
      <Box marginTop={1}>
        <KeyHints
          hints={["type to search", "↑↓ move", "enter choose", "or click"]}
          close={{ label: "esc back", onClose }}
        />
      </Box>
    </Box>
  );
}
