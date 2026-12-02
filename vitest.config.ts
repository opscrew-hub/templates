import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["schema/src/**/*.test.ts", "scripts/**/*.test.ts", "templates/**/*.test.ts"],
  },
});
