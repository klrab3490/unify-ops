import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { notesForVersion, notesToPlainText } from "./notes.ts";

const changelog = `# Changelog

Intro.

## 1.2.0

### New

- **Download** a statement as a PDF or a CSV file, split by
  month.

## 1.1.0

- Older.
`;

test("notesForVersion returns only that version's section", () => {
  assert.equal(notesForVersion(changelog, "1.2.0"), "### New\n\n- **Download** a statement as a PDF or a CSV file, split by\n  month.");
  assert.equal(notesForVersion(changelog, "1.1.0"), "- Older.");
  assert.equal(notesForVersion(changelog, "9.9.9"), null);
  assert.equal(notesForVersion("## 2.0.0\n\n## 1.0.0\n- x", "2.0.0"), null);
});

test("notesToPlainText makes dialog text from changelog notes", () => {
  assert.equal(notesToPlainText(notesForVersion(changelog, "1.2.0")), "New:\n• Download a statement as a PDF or a CSV file, split by month.");
});

test("notesToPlainText tidies GitHub's generated notes", () => {
  const md = [
    "## What's Changed",
    "* feat: VAT on the Summary by @klrab3490 in https://github.com/klrab3490/unify-ops/pull/39",
    "* chore: release 0.1.4 by @klrab3490 in https://github.com/klrab3490/unify-ops/pull/40",
    "",
    "**Full Changelog**: https://github.com/klrab3490/unify-ops/compare/v0.1.3...v0.1.4",
  ].join("\n");
  assert.equal(notesToPlainText(md), "What's Changed:\n• feat: VAT on the Summary (#39)");
  assert.equal(notesToPlainText(undefined), "");
  assert.equal(notesToPlainText(Array.from({ length: 20 }, (_, i) => `- ${i}`).join("\n"), 3), "• 0\n• 1\n• 2\n…");
});

test("every released version has notes in CHANGELOG.md", () => {
  const md = readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  for (const v of ["0.1.0", "0.1.1", "0.1.2", "0.1.3", "0.1.4", pkg.version]) assert.ok(notesForVersion(md, v), `no notes for ${v}`);
});
