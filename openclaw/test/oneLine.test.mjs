import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { flatLine, oneLine } from "../src/lib/oneLine.mjs";

describe("flatLine", () => {
  it("turns breaks of any kind into spaces", () => {
    assert.equal(flatLine("a\nb\r\nc\u0085d e f\tg"), "a b c d e f g");
  });

  it("drops invisible format characters", () => {
    assert.equal(flatLine("ab‮c​d﻿"), "abcd");
  });

  it("collapses spaces and trims the ends", () => {
    assert.equal(flatLine("  a    b  "), "a b");
    assert.equal(flatLine(null), "");
  });

  it("keeps any length", () => {
    assert.equal(flatLine("y".repeat(200)), "y".repeat(200));
  });
});

describe("oneLine", () => {
  it("cuts at 80 characters", () => {
    assert.equal(oneLine("y".repeat(200)), `${"y".repeat(80)}…`);
    assert.equal(oneLine("y".repeat(80)), "y".repeat(80));
    assert.equal(oneLine("a\nb"), "a b");
    assert.equal(oneLine(undefined), "");
  });
});
