import { query, type Options, type Query } from "@anthropic-ai/claude-agent-sdk";

/** Abre o Claude Code sem enviar mensagem nem consumir uso. */
export async function withIdleClaude<T>(options: Options, run: (session: Query) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  const noPrompt = async function* (): AsyncGenerator<never> {
    await new Promise((resolve) => abort.signal.addEventListener("abort", resolve, { once: true }));
  };
  const session = query({ prompt: noPrompt(), options: { ...options, abortController: abort } });
  try {
    return await run(session);
  } finally {
    session.close();
    abort.abort();
  }
}
