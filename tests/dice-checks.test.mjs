import assert from "node:assert/strict";
import { test } from "node:test";
import { gradeCheck } from "../dice-checks.js";

test("check margins scale with dice spread and flip direction under Gold Box rules", () => {
  for (const [code, threshold] of [["d20", 5], ["2d6", 3], ["3d6", 4]]) {
    for (const [margin, outcome] of [
      [-threshold, "Terrible failure"], [-1, "Failure"], [0, "Partial success"],
      [1, "Success"], [threshold, "Great success"]
    ]) {
      const high = gradeCheck(code, 10 + margin, 10, false);
      const low = gradeCheck(code, 10 - margin, 10, true);
      assert.equal(high.margin, margin);
      assert.equal(low.margin, margin);
      assert.equal(high.outcome, outcome);
      assert.equal(low.outcome, outcome);
    }
  }
});
