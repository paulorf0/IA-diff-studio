import { useState, type FormEvent } from "react";
import { shortHash } from "../history.ts";

type Scope = "history" | "commit";

type Props = {
  scope: Scope;
  /** Commit escolhido. */
  hash: string | undefined;
  filtered: boolean;
  offline: boolean;
  onScope: (scope: Scope) => void;
  /** Com `fresh`, a pergunta começa outra sessão. */
  onAsk: (question: string, fresh: boolean) => Promise<unknown>;
};

export function HistoryAsk({ scope, hash, filtered, offline, onScope, onAsk }: Props) {
  const [question, setQuestion] = useState("");
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (question.trim() === "" || busy || offline) return;
    setBusy(true);
    setError(null);
    onAsk(question, fresh)
      .then(() => setQuestion(""), (reason: Error) => setError(reason.message))
      .finally(() => setBusy(false));
  };

  return (
    <form className="history-ask" aria-label="Perguntar ao Claude" onSubmit={submit}>
      {error && <p className="message error" role="alert">{error}</p>}
      <div>
        <div className="segmented" role="group" aria-label="Sobre o que perguntar">
          <button type="button" aria-pressed={scope === "history"} onClick={() => onScope("history")}>{filtered ? "Histórico filtrado" : "Todo o histórico"}</button>
          <button type="button" aria-pressed={scope === "commit"} disabled={!hash} onClick={() => onScope("commit")}>Commit {hash && shortHash(hash)}</button>
        </div>
        <span className="space" />
        <label title="Sem marcar, a pergunta vai para a sessão aberta"><input type="checkbox" checked={fresh} onChange={(event) => setFresh(event.target.checked)} />Em uma nova sessão</label>
      </div>
      <div>
        <input
          aria-label="Pergunta para o Claude" value={question} disabled={offline || busy}
          placeholder={scope === "commit" ? "Pergunte ao Claude sobre este commit" : "Peça ao Claude para achar algo nos commits"}
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button className="button primary" disabled={offline || busy || question.trim() === ""}>{busy ? "Enviando…" : "Perguntar"}</button>
      </div>
    </form>
  );
}
