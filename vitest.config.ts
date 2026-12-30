import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  test: {
    environment: "node",
    // Its own default is http://localhost:3000, where a dev server can be running.
    environmentOptions: { happyDOM: { url: "http://tests.invalid" } },
    setupFiles: ["./tests/network-guard.ts"],
    exclude: [
      "**/node_modules/**",
      "**/.next/**",
      "**/.next-verify/**",
      "**/dist/**",
      "**/.kilo/**",
      "**/.worktrees/**",
      "**/.claude/worktrees/**",
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname),
    },
  },
});
