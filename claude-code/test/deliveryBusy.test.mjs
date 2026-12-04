import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BUSY_DELIVERY_MAX_MS,
  BUSY_WORKING_MAX_MS,
} from "../src/constants/onepm.mjs";
import { deliveryBusyMs } from "../src/lib/deliveryBusy.mjs";

describe("deliveryBusyMs", () => {
  it("keeps an assignment or a mention busy until the final reply", () => {
    assert.equal(deliveryBusyMs("assignment"), BUSY_WORKING_MAX_MS);
    assert.equal(deliveryBusyMs("mention"), BUSY_WORKING_MAX_MS);
  });

  it("marks a comment only briefly", () => {
    assert.equal(deliveryBusyMs("comment"), BUSY_DELIVERY_MAX_MS);
  });

  it("shows no mark for a trigger notice", () => {
    assert.equal(deliveryBusyMs("status"), null);
    assert.equal(deliveryBusyMs("pull_request"), null);
  });
});
