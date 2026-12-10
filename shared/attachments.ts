export type ChatAttachment = {
  name: string;
  content: string;
};

export async function readBrowserChatAttachments(files: FileList | File[]): Promise<ChatAttachment[]> {
  const selected = Array.from(files);
  if (selected.length > 8) throw new Error("Attach at most 8 files at a time.");

  let totalBytes = 0;
  const attachments: ChatAttachment[] = [];
  for (const file of selected) {
    if (file.size > 1024 * 1024) throw new Error(`${file.name} is larger than the 1 MiB per-file limit.`);
    totalBytes += file.size;
    if (totalBytes > 4 * 1024 * 1024) throw new Error("The total attachment size cannot exceed 4 MiB.");
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.includes(0)) throw new Error(`${file.name} is binary and cannot be attached as text.`);
    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error(`${file.name} is not valid UTF-8 text.`);
    }
    attachments.push({ name: file.name, content });
  }
  return attachments;
}

export function formatChatPrompt(text: string, attachments: ChatAttachment[]): string {
  if (attachments.length === 0) return text;

  const sections = attachments.map((attachment) => {
    const name = attachment.name.replace(/[\r\n]/g, " ");
    const longestFence = Math.max(0, ...Array.from(attachment.content.matchAll(/`+/g), (match) => match[0].length));
    const fence = "`".repeat(Math.max(3, longestFence + 1));
    return `File: ${name}\n${fence}\n${attachment.content}\n${fence}`;
  });

  return `${text}\n\nUser-attached files (reference material):\n\n${sections.join("\n\n")}`;
}

const ATTACHMENT_HEADER = "\n\nUser-attached files (reference material):\n\n";

/**
 * The reverse of `formatChatPrompt`: the user's own text, and the names of the
 * attached files without their contents. `null` when the prompt has none.
 */
export function splitChatPrompt(prompt: string): { text: string; files: string[] } | null {
  const start = prompt.indexOf(ATTACHMENT_HEADER);
  if (start < 0) return null;
  const files: string[] = [];
  let rest = prompt.slice(start + ATTACHMENT_HEADER.length);
  while (rest.length > 0) {
    const section = /^File: ([^\n]*)\n(`{3,})\n/.exec(rest);
    if (!section) return null;
    const [head, name, fence] = section;
    // The fence is longer than any run of backticks inside the file.
    const end = rest.indexOf(`\n${fence}`, head.length - 1);
    if (end < 0) return null;
    files.push(name!);
    rest = rest.slice(end + 1 + fence!.length).replace(/^\n\n/, "");
  }
  return files.length > 0 ? { text: prompt.slice(0, start), files } : null;
}
