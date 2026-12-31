/**
 * The body of the `## <version>` section of a changelog, without its heading, trimmed.
 * Null when the version has no section or the section is empty.
 */
export function notesForVersion(markdown: string, version: string): string | null {
  const lines = markdown.split(/\r?\n/);
  const heading = /^##\s+v?(\S+)\s*$/;
  const start = lines.findIndex((line) => heading.exec(line)?.[1] === version);
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n").trim() || null;
}

/**
 * GitHub release notes (markdown) as short plain text for a native dialog: headings become lines
 * ending in ":", bullets become "• ", link/emphasis/code markup is dropped, and GitHub's generated
 * " by @user in https://…/pull/N" tails become " (#N)". The "Full Changelog" line is removed.
 * Cut to `maxLines` lines (with "…" when cut). Empty string when nothing is left.
 */
export function notesToPlainText(markdown: unknown, maxLines = 14): string {
  if (typeof markdown !== "string") return "";
  const out: string[] = [];
  for (const raw of markdown.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || /^\*\*Full Changelog\*\*/i.test(line)) continue;
    line = line
      .replace(/\s+by @[\w-]+ in https:\/\/github\.com\/\S+\/pull\/(\d+)\s*$/, " (#$1)")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1");
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      out.push(`${heading[1]}:`);
      continue;
    }
    // Continuation of a wrapped bullet: join it to the line above.
    if (/^\s+\S/.test(raw) && out.at(-1)?.startsWith("• ")) {
      out[out.length - 1] += ` ${line}`;
      continue;
    }
    const bullet = /^[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      // Version bumps say nothing to the person updating.
      if (/^chore: release\b/i.test(bullet[1])) continue;
      out.push(`• ${bullet[1]}`);
      continue;
    }
    out.push(line);
  }
  if (out.length > maxLines) return [...out.slice(0, maxLines), "…"].join("\n");
  return out.join("\n");
}
