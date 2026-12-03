import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    env: {
      // Existing app tests must not call the intranet plugin manifest.
      MUSE_NETEASE_PLUGIN: "0",
      // Repl defaults on for non-assistant scenarios; server suites use the
      // flat tool surface unless they opt in.
      MUSE_DISABLE_REPL: "1",
    },
  },
});
