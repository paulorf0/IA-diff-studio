import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** O Monaco embute uma cópia própria do DOMPurify; troca pela do projeto, que recebe correções. */
const sharedDomPurify: Plugin = {
  name: "shared-dompurify",
  enforce: "pre",
  resolveId(source, importer) {
    if (source.endsWith("/dompurify/dompurify.js") && importer?.includes("monaco-editor")) {
      return this.resolve("dompurify", undefined, { skipSelf: true });
    }
    return null;
  },
};

export default defineConfig({
  plugins: [sharedDomPurify, react()],
  build: { chunkSizeWarningLimit: 5000 },
});
