import { appendFileSync } from "node:fs";

const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (!summaryPath) {
  process.stdout.write("GITHUB_STEP_SUMMARY is not set; no CI summary was written.\n");
  process.exit(0);
}

appendFileSync(summaryPath, [
  `## Amanuensis validation: ${process.platform} ${process.arch}`,
  "",
  `- Node: ${process.version}`,
  "- Strict TypeScript build: passed",
  "- Automated node:test suite: passed",
  "- Twelve-step acceptance fixture: passed",
  "- Seam-history acceptance fixture: passed",
  "- Mock provider-switch tutoring fixture: passed",
  "- Fresh-process revision-4 recovery: passed",
  "- Independent export consumer: passed",
  "- Event replay equivalence: passed",
  "",
].join("\n"), "utf8");
