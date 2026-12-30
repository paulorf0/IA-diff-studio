import tseslint from "typescript-eslint";

const only = (files, allowed, message) => ({
  files,
  rules: {
    "no-restricted-imports": ["error", {
      patterns: [{
        group: ["@studio/*", "@studio-plugin/*", "**/packages/**", ...allowed.map((name) => `!${name}`)],
        message,
      }],
    }],
  },
});

export default tseslint.config(
  { ignores: ["**/dist/"] },
  ...tseslint.configs.recommended,
  only(["plugins/**"], ["@studio/plugin-api"], "Plugins só podem importar @studio/plugin-api."),
  only(["packages/plugin-api/src/**"], [], "A API de plugins não depende de nenhum pacote."),
  only(["packages/server/src/**"], ["@studio/plugin-api", "@studio/core"], "O servidor só depende de core e plugin-api."),
  only(["packages/core/src/**"], ["@studio/plugin-api"], "O núcleo só depende de @studio/plugin-api."),
);
