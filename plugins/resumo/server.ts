import { definePlugin } from "@studio/plugin-api";

export default definePlugin({
  async activate(ctx) {
    async function atualizar() {
      const diff = await ctx.git.diff({ target: "working" });
      await ctx.panels.update("resumo", {
        type: "table",
        columns: ["Arquivo", "+", "-"],
        rows: diff.files.map((f) => [f.path, f.additions, f.deletions]),
      });
    }

    await ctx.panels.register({ id: "resumo", title: "Resumo" });
    await ctx.commands.register({ id: "atualizar", title: "Atualizar resumo" }, atualizar);
    await ctx.events.on("repo:changed", atualizar);
    await atualizar();
  },
});
