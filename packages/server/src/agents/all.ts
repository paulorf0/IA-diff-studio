import type { Agent } from "./agent.ts";
import { createClaudeAgent } from "./claude/claude.ts";
import { createCodexAgent } from "./codex/codex.ts";

/** As IAs que o app oferece. A primeira é a que abre no começo. */
export const createAgents = (): Agent[] => [
  createClaudeAgent({ apiKey: process.env.ANTHROPIC_API_KEY }),
  createCodexAgent({ apiKey: process.env.OPENAI_API_KEY }),
];
