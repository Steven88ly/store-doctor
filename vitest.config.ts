import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Mirror tsconfig's "@/*" path alias so route handlers can be tested directly.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
});
