import { definePlugin, type DiffTarget } from "@studio/plugin-api";

const targets: { target: DiffTarget; title: string }[] = [
  { target: "working", title: "Tudo" },
  { target: "staged", title: "Staged" },
  { target: "unstaged", title: "Unstaged" },
];

export default definePlugin({
  async activate(ctx) {
    let target: DiffTarget = "working";

    async function atualizar() {
      const diff = await ctx.git.diff({ target });
      await ctx.panels.update("mudancas", { type: "diff", diff });
    }

    await ctx.panels.register({ id: "mudancas", title: "Mudanças" });
    for (const option of targets) {
      await ctx.commands.register({ id: option.target, title: option.title }, () => {
        target = option.target;
        return atualizar();
      });
    }
    await ctx.events.on("repo:changed", atualizar);
    await atualizar();
  },
});
