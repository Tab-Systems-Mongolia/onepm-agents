import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const expected = JSON.parse(
  readFileSync(new URL("./protocol-schemas.json", import.meta.url), "utf8"),
);

test("Codex still generates the app-server schemas used by the bridge", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "onepm-codex-protocol-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  execFileSync("codex", ["app-server", "generate-json-schema", "--out", dir]);
  for (const [file, digest] of Object.entries(expected)) {
    const schema = readFileSync(join(dir, file), "utf8");
    assert.equal(
      createHash("sha256")
        .update(JSON.stringify(JSON.parse(schema)))
        .digest("hex"),
      digest,
      file,
    );
  }
});
