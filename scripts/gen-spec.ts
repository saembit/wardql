import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSpecSchemas } from "../packages/core/src/index";

const outputDir = join(import.meta.dirname, "../spec/schemas");
mkdirSync(outputDir, { recursive: true });

// Write one JSON Schema per protocol document
for (const [name, schema] of Object.entries(buildSpecSchemas())) {
  const path = join(outputDir, `${name}.schema.json`);
  writeFileSync(path, `${JSON.stringify(schema, null, 2)}\n`);
  process.stdout.write(`wrote ${path}\n`);
}
