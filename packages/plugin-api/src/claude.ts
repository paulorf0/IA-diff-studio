/** Exige a permissão "claude:ask". Cada pergunta consome o limite do plano ou da API. */
export interface ClaudeApi {
  /** Pergunta isolada: sem histórico, sem ferramentas e sem acesso aos arquivos. */
  ask(options: { prompt: string }): Promise<string>;
}
