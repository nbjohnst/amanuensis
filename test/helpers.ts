import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const projectRoot = resolve(import.meta.dirname, "../..");

export function fixture(name: string): unknown {
  return JSON.parse(readFileSync(resolve(projectRoot, "fixtures/acceptance", name), "utf8"));
}

export function historyFixture(name: string): unknown {
  return JSON.parse(readFileSync(resolve(projectRoot, "fixtures/seam-history", name), "utf8"));
}

export function tutorFixture(name: string): unknown {
  return JSON.parse(readFileSync(resolve(projectRoot, "fixtures/tutor", name), "utf8"));
}
