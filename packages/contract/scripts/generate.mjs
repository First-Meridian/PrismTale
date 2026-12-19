// Single source of truth for generating src/schema.d.ts.
// Both `generate` and `check` call this, so the two can never disagree on format.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import openapiTS, { astToString } from "openapi-typescript";

const dir = path.resolve(import.meta.dirname, "..");
const target = path.join(dir, "src/schema.d.ts");

export async function generate() {
  const ast = await openapiTS(new URL("file://" + path.join(dir, "openapi.json")));
  return astToString(ast).replace(/\r\n/g, "\n");
}

const mode = process.argv[2] ?? "write";
const invokedDirectly = (process.argv[1] ?? "").replace(/\\/g, "/").endsWith("/generate.mjs");

if (invokedDirectly) {
  const text = await generate();
  if (mode === "--check") {
    const current = readFileSync(target, "utf8").replace(/\r\n/g, "\n");
    if (current.trim() !== text.trim()) {
      console.error("[contract] schema.d.ts 过期：跑 `node scripts/generate.mjs`");
      process.exit(1);
    }
    process.exit(0);
  }
  writeFileSync(target, text, "utf8");
  console.log("[contract] wrote src/schema.d.ts (%d bytes)", Buffer.byteLength(text));
}
