export type Watcher = { stop(): void };

/**
 * Compara a impressão digital do repositório de tempos em tempos.
 * Consultar o git respeita o .gitignore e evita os limites de observação de arquivos do Linux.
 */
export function watchRepo(options: {
  fingerprint: () => Promise<string>;
  onChange: () => void;
  onError?: (error: unknown) => void;
  isActive?: () => boolean;
  intervalMs?: number;
}): Watcher {
  const { fingerprint, onChange, onError, isActive = () => true, intervalMs = 1000 } = options;
  let last: string | null = null;
  let stopped = false;
  let timer: NodeJS.Timeout;

  async function check() {
    const startedAt = Date.now();
    if (isActive()) {
      try {
        const current = await fingerprint();
        if (!stopped && last !== null && current !== last) onChange();
        last = current;
      } catch (error) {
        onError?.(error);
      }
    }
    if (stopped) return;
    // Em repositórios lentos, espera mais para não ocupar a máquina.
    timer = setTimeout(check, Math.max(intervalMs, (Date.now() - startedAt) * 5));
  }
  void check();

  return {
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
