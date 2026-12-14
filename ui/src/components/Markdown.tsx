import { marked, type Token, type Tokens } from "marked";
import { Box, Text } from "ink";
import { memo, useRef, type ReactNode } from "react";
import hljs from "highlight.js/lib/common";

import { theme } from "../theme";
import { safeText } from "./ui/layout";

type InlineToken = Token;

type HighlightNode = string | { scope?: string; children: HighlightNode[] };

const syntaxColor = (scope: string | undefined) => {
  if (!scope) return theme.tx;
  if (scope === "comment" || scope === "doctag") return theme.faint;
  if (scope === "string" || scope === "regexp" || scope === "char.escape") return theme.add;
  if (scope === "number" || scope === "literal" || scope === "symbol") return theme.acc;
  if (scope === "keyword" || scope === "built_in" || scope === "type" || scope === "meta") return theme.acc;
  if (scope.startsWith("title.function") || scope.startsWith("title.class")) return theme.hi;
  if (scope === "attr" || scope === "attribute") return theme.acc;
  if (scope === "operator" || scope === "punctuation") return theme.dim;
  return theme.tx;
};

export function highlightedCode(source: string, language?: string): ReactNode[] {
  try {
    const requested = language?.trim().split(/[\s,{]/, 1)[0]?.toLowerCase();
    const result = requested && hljs.getLanguage(requested)
      ? hljs.highlight(source, { language: requested, ignoreIllegals: true })
      : requested
        ? null
        : hljs.highlightAuto(source);
    if (!result) return [source];
    const root = (result._emitter as unknown as { rootNode: { children: HighlightNode[] } }).rootNode;
    const renderNodes = (nodes: HighlightNode[], key: string): ReactNode[] =>
      nodes.map((node, index) => {
        if (typeof node === "string") return node;
        return (
          <Text key={`${key}-${index}`} color={syntaxColor(node.scope)} bold={node.scope?.startsWith("title.function") || node.scope?.startsWith("title.class")} italic={node.scope === "comment"}>
            {renderNodes(node.children, `${key}-${index}`)}
          </Text>
        );
      });
    return renderNodes(root.children, "syntax");
  } catch {
    return [source];
  }
}

function children(tokens: Token[] | undefined, key: string): ReactNode[] {
  return inline(tokens ?? [], key);
}

function inline(tokens: InlineToken[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (token.type) {
      case "strong":
        return (
          <Text key={key} bold>
            {children(token.tokens, key)}
          </Text>
        );
      case "em":
        return (
          <Text key={key} italic>
            {children(token.tokens, key)}
          </Text>
        );
      case "del":
        return (
          <Text key={key} strikethrough>
            {children(token.tokens, key)}
          </Text>
        );
      case "codespan":
        return (
          <Text key={key} color={theme.acc}>
            {token.text}
          </Text>
        );
      case "br":
        return <Text key={key}>{"\n"}</Text>;
      case "link":
        return (
          <Text key={key} underline>
            {children(token.tokens, key)}{" "}
            <Text color={theme.faint}>({token.href})</Text>
          </Text>
        );
      case "image":
        return (
          <Text key={key} color={theme.dim}>
            [image: {token.text}]
          </Text>
        );
      case "escape":
      case "text":
        return (
          <Text key={key}>
            {"tokens" in token && token.tokens
              ? inline(token.tokens, key)
              : token.text}
          </Text>
        );
      case "html":
        return <Text key={key}>{token.text}</Text>;
      default:
        return (
          <Text key={key}>{"text" in token ? String(token.text) : ""}</Text>
        );
    }
  });
}

/** `user` is your own message: bold and bright. `reply` is Luma's. */
type Tone = "user" | "reply";

function blocks(tokens: Token[], keyPrefix = "md", tone: Tone = "reply"): ReactNode[] {
  const body = { bold: tone === "user", color: tone === "user" ? theme.hi : theme.tx };
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (token.type) {
      case "space":
        return null;
      case "heading":
        return (
          <Box key={key} marginTop={index === 0 ? 0 : 1}>
            <Text bold color={theme.hi}>
              {children(token.tokens, key)}
            </Text>
          </Box>
        );
      case "paragraph":
        return (
          <Box key={key} marginTop={index > 0 ? 1 : 0}>
            <Text {...body}>{children(token.tokens, key)}</Text>
          </Box>
        );
      case "text":
        return (
          <Box key={key}>
            <Text {...body}>
              {"tokens" in token && token.tokens
                ? inline(token.tokens, key)
                : token.text}
            </Text>
          </Box>
        );
      case "code":
        return (
          <Box key={key} flexDirection="column" marginY={1} marginLeft={2}>
            {token.lang ? <Text color={theme.faint}>{token.lang.split(/[\s,{]/, 1)[0]}</Text> : null}
            <Text wrap="wrap">{highlightedCode(token.text, token.lang)}</Text>
          </Box>
        );
      case "blockquote":
        return (
          <Box key={key} flexDirection="column" marginLeft={2}>
            {blocks(token.tokens ?? [], key, tone)}
          </Box>
        );
      case "list":
        const list = token as Tokens.List;
        return (
          <Box key={key} flexDirection="column" marginY={1}>
            {list.items.map((item, itemIndex) => (
              <Box key={`${key}-${itemIndex}`} flexDirection="row">
                <Text color={theme.dim}>
                  {item.task
                    ? item.checked
                      ? "✓ "
                      : "○ "
                    : list.ordered
                      ? `${Number(list.start || 1) + itemIndex}. `
                      : "• "}
                </Text>
                <Box flexGrow={1} flexDirection="column">
                  {blocks(item.tokens, `${key}-${itemIndex}`, tone)}
                </Box>
              </Box>
            ))}
          </Box>
        );
      case "hr":
        return <Box key={key} height={1} />;
      case "table":
        const table = token as Tokens.Table;
        return (
          <Box key={key} flexDirection="column" marginY={1}>
            {[table.header, ...table.rows].map((row, rowIndex) => (
              <Text key={`${key}-row-${rowIndex}`} {...body}>
                {row.map((cell, cellIndex) => (
                  <Text key={`${key}-${rowIndex}-${cellIndex}`}>
                    {cellIndex ? "  │  " : ""}
                    <Text bold={rowIndex === 0 || tone === "user"}>
                      {inline(cell.tokens, `${key}-${rowIndex}-${cellIndex}`)}
                    </Text>
                  </Text>
                ))}
              </Text>
            ))}
          </Box>
        );
      case "html":
        return (
          <Box key={key}>
            <Text {...body}>{token.text}</Text>
          </Box>
        );
      default:
        return null;
    }
  });
}

export const Markdown = memo(function Markdown({
  content,
  streaming = false,
  tone = "reply",
}: {
  content: string;
  streaming?: boolean;
  tone?: Tone;
}) {
  const incremental = useRef<{ source: string; tokens: Token[] }>({
    source: "",
    tokens: [],
  });
  const safeContent = safeText(content);
  if (streaming) {
    // Commit only complete top-level blocks. The unfinished tail is parsed on
    // each delta, while already completed blocks are retained as tokens.
    // This keeps streaming Markdown formatted without re-lexing the transcript.
    let boundary = -1;
    let fence: string | null = null;
    const lines = safeContent.match(/.*(?:\n|$)/g) ?? [];
    let offset = 0;
    for (const line of lines) {
      const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1]![0]!;
        if (fence === null) fence = marker;
        else if (fence === marker) fence = null;
      }
      if (fence === null && /^\s*\n$/.test(line)) boundary = offset + line.length;
      offset += line.length;
    }

    let cached = incremental.current;
    if (!safeContent.startsWith(cached.source)) cached = { source: "", tokens: [] };
    const completedEnd = Math.max(cached.source.length, boundary);
    if (completedEnd > cached.source.length) {
      const newlyCompleted = safeContent.slice(cached.source.length, completedEnd);
      cached = {
        source: safeContent.slice(0, completedEnd),
        tokens: [...cached.tokens, ...marked.lexer(newlyCompleted, { gfm: true, breaks: true })],
      };
      incremental.current = cached;
    }
    const tail = safeContent.slice(cached.source.length);
    const tailTokens = tail ? marked.lexer(tail, { gfm: true, breaks: true }) : [];
    return <Box flexDirection="column">{blocks([...cached.tokens, ...tailTokens], "md", tone)}</Box>;
  }
  incremental.current = { source: safeContent, tokens: [] };
  const tokens = marked.lexer(safeContent, { gfm: true, breaks: true });
  return <Box flexDirection="column">{blocks(tokens, "md", tone)}</Box>;
});
