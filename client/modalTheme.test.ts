import assert from "node:assert/strict";
import test from "node:test";
import { withAlpha } from "./modalTheme";

test("withAlpha converts #rgb, #rrggbb, and #rrggbbaa hex colors", () => {
  assert.equal(withAlpha("#0f8", 0.25), "rgba(0, 255, 136, 0.25)");
  assert.equal(withAlpha("#1e293b", 0.12), "rgba(30, 41, 59, 0.12)");
  assert.equal(withAlpha("#1e293bff", 0.5), "rgba(30, 41, 59, 0.5)");
});

test("withAlpha converts rgb() and rgba() strings and clamps alpha", () => {
  assert.equal(withAlpha("rgb(16, 185, 129)", 0.34), "rgba(16, 185, 129, 0.34)");
  assert.equal(
    withAlpha("rgba(16, 185, 129, 0.9)", 0.13),
    "rgba(16, 185, 129, 0.13)",
  );
  assert.equal(withAlpha("#ffffff", -0.2), "rgba(255, 255, 255, 0)");
  assert.equal(withAlpha("#ffffff", 1.8), "rgba(255, 255, 255, 1)");
});

test("withAlpha falls back to original string for unsupported formats", () => {
  assert.equal(withAlpha("var(--accent)", 0.2), "var(--accent)");
  assert.equal(withAlpha("transparent", 0.2), "transparent");
});
