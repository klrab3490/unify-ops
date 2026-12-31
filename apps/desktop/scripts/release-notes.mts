// Prints CHANGELOG.md's section for a version, for the GitHub release body.
// Usage: node scripts/release-notes.mts <version>   (exits 1 when the version has no notes)
import { readFileSync } from "node:fs";
import { notesForVersion } from "../src/notes.ts";

const version = process.argv[2]?.replace(/^v/, "");
if (!version) {
  console.error("Usage: release-notes.mts <version>");
  process.exit(2);
}
const changelog = readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
const notes = notesForVersion(changelog, version);
if (!notes) {
  console.error(`CHANGELOG.md has no "## ${version}" section. Add release notes before tagging.`);
  process.exit(1);
}
process.stdout.write(`${notes}\n`);
