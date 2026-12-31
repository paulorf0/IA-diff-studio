import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ChatItem, ChatState, InfoTab, Restored } from "@studio/server/protocol";
import { approvalSubject, showApproval } from "./ApprovalCard.tsx";
import { AgentInfoDialog, InfoButtons } from "./AgentInfoDialog.tsx";
import { AgentOptions } from "./AgentOptions.tsx";
import type { Connection } from "./connection.ts";
import { Icon } from "./Icon.tsx";
import { Resizer } from "./Resizer.tsx";
import { RewindDialog } from "./RewindDialog.tsx";
import { ToolCard, type LoadTool } from "./ToolCard.tsx";
import { TextView } from "./views/TextView.tsx";

const MESSAGE_ID = "mensagem";

/** Linha que `buildPrompt` põe antes de cada comentário, como `src/a.ts:3-5 (stage)`. */
const REFERENCE = /^\S+:\d+(-\d+)?( \((último commit|stage)\))?$/;

export const focusMessage = () => document.getElementById(MESSAGE_ID)?.focus();

function LoginNotice({ product, command }: { product: string; command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <section className="login" role="alert">
      <h3><Icon name="warning" />O {product} não está logado</h3>
      <p>Rode este comando no terminal e envie a mensagem de novo:</p>
      <code>{command}</code>
      <button className="button" onClick={() => void navigator.clipboard.writeText(command).then(() => setCopied(true), () => {})}>
        {copied ? "Copiado" : "Copiar comando"}
      </button>
    </section>
  );
}

const COLLAPSE_AT = 280;

function Thinking({ text }: { text: string }) {
  if (text.length <= COLLAPSE_AT) return <div className="thinking"><TextView markdown={text} breaks /></div>;
  return (
    <details className="thinking">
      <summary><span className="thinking-start">{text}</span><span className="thinking-toggle" /></summary>
      <TextView markdown={text} breaks />
    </details>
  );
}

export function ChatMessage({ item, loadTool }: { item: ChatItem; loadTool: LoadTool }) {
  switch (item.type) {
    case "user":
      return (
        <div className="message user">
          {item.text.split("\n").map((line, index) => (
            <div key={index}>{REFERENCE.test(line) ? <code>{line}</code> : line || "\u00a0"}</div>
          ))}
        </div>
      );
    case "assistant":
      return <TextView markdown={item.text} breaks />;
    case "tool":
      return <ToolCard item={item} load={loadTool} />;
    case "thinking":
      return <Thinking text={item.text} />;
    case "error":
      return <div className="message error" role="alert">{item.text}</div>;
    case "login":
      return <LoginNotice product={item.product} command={item.command} />;
  }
}

type Props = {
  chat: ChatState;
  title: string;
  draft: string;
  offline: boolean;
  connection: Connection;
  onDraft: (text: string) => void;
  /** Um fork foi aberto ou a conversa voltou; o texto da mensagem retirada pode ser editado e enviado de novo. */
  onRestored: (result: Restored) => void;
  onSwitch: () => void;
  onCreate: () => void;
  onClose: () => void;
};

export function Chat({ chat, title, draft, offline, connection, onDraft, onRestored, onSwitch, onCreate, onClose }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [rewinding, setRewinding] = useState<{ id: string; text: string } | null>(null);
  const [forking, setForking] = useState(false);
  const [infoTab, setInfoTab] = useState<InfoTab | null>(null);
  const [wide, setWide] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const approval = chat.approvals[0];
  const agent = chat.agent.name;

  useEffect(() => {
    atBottom.current = true;
    setError(null);
    setRewinding(null);
    setInfoTab(null);
  }, [chat.key]);
  useEffect(() => {
    if (atBottom.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [chat]);

  const call = (request: Promise<unknown>) => {
    setError(null);
    return request.then(() => true, (reason: Error) => (setError(reason.message), false));
  };
  const send = async () => {
    if (draft.trim() === "") return;
    const screen = chat.agent.screens.find((tab) => draft.trim() === `/${tab}`);
    if (screen) {
      setInfoTab(screen);
      onDraft("");
      return;
    }
    atBottom.current = true;
    if (await call(connection.request("chat.send", { text: draft }))) onDraft("");
  };
  const loadTool: LoadTool = (tool) => connection.request("sessions.tool", { session: chat.sessionId, tool });
  const fork = (message: string | null) => {
    setForking(true);
    void call(connection.request("sessions.fork", { session: chat.sessionId, message }).then(onRestored)).finally(() => setForking(false));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };

  return (
    <aside className={wide ? "chat wide" : "chat"} aria-label={`Conversa com o ${agent}`}>
      {!wide && <Resizer name="chat" label="Largura da conversa" edge="left" />}
      <div className="chat-bar">
        <button className="chat-title" title={`${title}\nClique para trocar de sessão`} aria-haspopup="dialog" onClick={onSwitch}>
          <b>{title}</b><Icon name="down" size={12} />
        </button>
        <button
          className="icon-button" aria-label="Criar fork da conversa"
          title={chat.running ? `Espere o ${agent} terminar para criar um fork` : "Criar fork: continuar em uma cópia da conversa"}
          disabled={offline || forking || chat.running || chat.items.length === 0} onClick={() => fork(null)}
        >
          <Icon name="branch" />
        </button>
        <button className="icon-button" aria-label="Nova sessão" title="Nova sessão" disabled={offline || chat.items.length === 0} onClick={onCreate}><Icon name="plus" /></button>
        <button
          className="icon-button" aria-label="Ampliar conversa" aria-pressed={wide} title={wide ? "Voltar ao tamanho normal" : "Ampliar conversa"}
          onClick={() => setWide(!wide)}
        >
          <Icon name={wide ? "shrink" : "expand"} />
        </button>
        <button className="icon-button" aria-label="Recolher conversa" title="Recolher conversa" onClick={onClose}><Icon name="right" /></button>
      </div>
      <InfoButtons agent={agent} onTab={setInfoTab} offline={offline} />
      <div
        className="messages"
        ref={list}
        onScroll={({ currentTarget: el }) => {
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        // Quem expande algo quer ler: a conversa para de descer sozinha até a pessoa voltar ao fim.
        onClick={({ target }) => {
          const details = (target as Element).closest("summary")?.parentElement as HTMLDetailsElement | undefined;
          if (details && !details.open) atBottom.current = false;
        }}
      >
        {chat.items.length === 0 && (
          <p className="empty">Peça uma mudança ao {agent} ou clique no número de uma linha do diff para comentar.</p>
        )}
        {chat.omitted > 0 && <p className="omitted">O começo da conversa não aparece aqui, mas o {agent} continua lembrando dele.</p>}
        {chat.items.map((item, index) => {
          if (item.type !== "user" || item.id === undefined) return <ChatMessage key={`${chat.key}:${index}`} item={item} loadTool={loadTool} />;
          const { id, text } = item;
          return (
            <div key={index} className="sent-message">
              <ChatMessage item={item} loadTool={loadTool} />
              <div className="message-actions">
                <button
                  className="icon-button" aria-label="Criar fork antes desta mensagem" title="Criar fork antes desta mensagem"
                  disabled={offline || forking} onClick={() => fork(id)}
                >
                  <Icon name="branch" size={14} />
                </button>
                <button
                  className="icon-button" aria-label="Voltar para antes desta mensagem"
                  title={chat.running ? `Pare o ${agent} para poder voltar` : "Voltar para antes desta mensagem"}
                  disabled={offline || chat.running} onClick={() => setRewinding({ id, text })}
                >
                  <Icon name="undo" size={14} />
                </button>
              </div>
            </div>
          );
        })}
        {approval && (
          <div className="waiting-note">
            <span>Aguardando você: <b>{approvalSubject(approval)}</b></span>
            <button className="button" onClick={showApproval}>Ver pedido</button>
          </div>
        )}
      </div>
      <div className="composer">
        {chat.queue.map((item, index) => <p key={index} className="queued" title={item}><small>Na fila</small> {item}</p>)}
        {error && <p className="message error" role="alert">{error}</p>}
        <textarea
          id={MESSAGE_ID}
          aria-label={`Mensagem para o ${agent}`}
          placeholder={offline ? "Sem conexão" : "Mensagem (Enter envia, Shift+Enter quebra a linha)"}
          rows={3}
          value={draft}
          disabled={offline}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <AgentOptions chat={chat} disabled={offline} onChange={(change) => void call(connection.request("chat.configure", change))} />
        <div className="actions">
          <small>
            {approval ? "Parado até você responder " : chat.running && "Trabalhando… "}
            {chat.costUsd > 0 && `API: ≈ US$ ${chat.costUsd.toFixed(2)}`}
          </small>
          {chat.running && (
            <button className="button" disabled={offline} onClick={() => void call(connection.request("chat.stop", {}))}><Icon name="pause" />Parar</button>
          )}
          <button className="button primary" disabled={offline} onClick={() => void send()}>Enviar</button>
        </div>
      </div>
      {infoTab && (
        <AgentInfoDialog connection={connection} offline={offline} chat={chat} tab={infoTab} onTab={setInfoTab} onClose={() => setInfoTab(null)} />
      )}
      {rewinding && (
        <RewindDialog
          connection={connection} agent={agent} session={chat.sessionId} message={rewinding} offline={offline}
          onClose={() => setRewinding(null)}
          onDone={(result) => {
            setRewinding(null);
            if (result.skipped > 0) setError(`${result.skipped === 1 ? "1 arquivo não pôde" : `${result.skipped} arquivos não puderam`} ser restaurado${result.skipped === 1 ? "" : "s"}.`);
            onRestored(result);
          }}
        />
      )}
    </aside>
  );
}
