export type Frontmatter = {
  readonly fields: Readonly<Record<string, string>>;
  readonly body: string;
};

const fieldLine = /^([A-Za-z][\w-]*):\s*(.*)$/;

function unquote(value: string) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function frontmatter(markdown: string): Frontmatter {
  const text = (
    markdown.charCodeAt(0) === 0xfeff ? markdown.slice(1) : markdown
  ).replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { fields: {}, body: text };
  const end = lines.findIndex(
    (line, index) => index > 0 && line.trim() === "---",
  );
  if (end < 0) return { fields: {}, body: text };
  const fields: Record<string, string> = {};
  let key: string | null = null;
  let parts: string[] = [];
  const close = () => {
    if (key !== null) fields[key] = unquote(parts.join(" "));
    key = null;
    parts = [];
  };
  for (const line of lines.slice(1, end)) {
    const match = /^\s/.test(line) ? null : fieldLine.exec(line);
    if (match?.[1]) {
      close();
      key = match[1].toLowerCase();
      const value = match[2] ?? "";
      parts = /^[>|][+-]?$/.test(value.trim()) ? [] : [value];
      continue;
    }
    if (key !== null && line.trim()) parts.push(line.trim());
  }
  close();
  return { fields, body: lines.slice(end + 1).join("\n") };
}

export function firstLine(body: string) {
  for (const line of body.split("\n")) {
    const text = line.replace(/^#+\s*/, "").trim();
    if (text) return text;
  }
  return "";
}
