import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("Wirtschaft-only backup rotation, receipts, capacity and alarm boundaries", () => {
  execFileSync(
    "python3",
    [
      "-m",
      "unittest",
      "discover",
      "-s",
      "deployment",
      "-p",
      "test_backup_*.py",
      "-v",
    ],
    {
      stdio: "pipe",
    },
  );
});
