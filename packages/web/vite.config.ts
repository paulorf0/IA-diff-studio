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

/** O pacote de idioma pt-br do Monaco vem vazio; traduz só o texto que fica sempre visível. */
const translateMonaco: Plugin = {
  name: "translate-monaco",
  transform(code, id) {
    if (!id.includes("hideUnchangedRegionsFeature")) return null;
    return { code: code.replaceAll("{0} hidden lines'", "{0} linhas sem mudança'").replace("'Show {0}", "'Mostrar {0}"), map: null };
  },
};

export default defineConfig({
  plugins: [sharedDomPurify, translateMonaco, react()],
  build: { chunkSizeWarningLimit: 5000 },
});
