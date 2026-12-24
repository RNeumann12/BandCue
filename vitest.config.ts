import { configDefaults, defineConfig } from "vitest/config";

// Starts several real helper processes. Next to them, another test's wait can be
// held up by 20-60 ms, which the Songsterr downbeat tests rightly count as late.
const PROCESS_TESTS = ["src/adapters/musescore-windows-run.test.ts"];

export default defineConfig({
  test: {
    // A higher groupOrder starts only once the lower one is done.
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "src/**/*.test.ts",
            "extension/**/*.test.ts",
            "web/**/*.test.ts"
          ],
          exclude: [...configDefaults.exclude, ...PROCESS_TESTS],
          sequence: { groupOrder: 0 }
        }
      },
      {
        test: {
          name: "processes",
          include: PROCESS_TESTS,
          sequence: { groupOrder: 1 }
        }
      }
    ]
  }
});
