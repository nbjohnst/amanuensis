import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import {
  captureLedgerSchema,
  commandV2Schema,
  eventV2Schema,
  historyExportSchema,
} from "../dist/src/history-schema.js";

const root = resolve(import.meta.dirname, "..");
const check = process.argv.includes("--check");
const schemas = [
  ["command.v2.schema.json", "Amanuensis command v2", commandV2Schema],
  ["event.v2.schema.json", "Amanuensis event v2", eventV2Schema],
  ["capture-ledger.v1.schema.json", "Amanuensis capture ledger v1", captureLedgerSchema],
  ["export.v2.schema.json", "Amanuensis export v2", historyExportSchema],
];

for (const [filename, title, schema] of schemas) {
  const generated = z.toJSONSchema(schema, { target: "draft-2020-12" });
  const value = {
    ...generated,
    $id: `https://amanuensis.local/schemas/${filename}`,
    title,
  };
  const content = `${JSON.stringify(value, null, 2)}\n`;
  const path = resolve(root, "schemas", filename);
  if (check) {
    assert.ok(existsSync(path), `Missing generated schema: ${filename}`);
    const checkedOut = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
    assert.equal(checkedOut, content, `${filename} is not synchronized with its Zod contract.`);
  } else {
    writeFileSync(path, content, "utf8");
  }
}

process.stdout.write(`${check ? "Verified" : "Generated"} ${schemas.length} history schema files.\n`);
