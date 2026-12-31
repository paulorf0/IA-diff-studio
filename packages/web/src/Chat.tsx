import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ChatItem, ChatState } from "@studio/server/protocol";
import { approvalSubject, showApproval } from "./ApprovalCard.tsx";
import { ClaudeOptions } from "./ClaudeOptions.tsx";
import type { Connection } from "./connection.ts";
import { Icon } from "./Icon.tsx";
import { Resizer } from "./Resizer.tsx";
import { TextView } from "./views/TextView.tsx";

const MESSAGE_ID = "mensagem";
const LOGIN_COMMAND = "claude auth login";

/** Linha que `buildPrompt` põe antes de cada comentário, como `src/a.ts:3-5 (stage)`. */
const REFERENCE = /^\S+:\d+(-\d+)?( \((último commit|stage)\))?$/;

export const focusMessage = () => document.getElementById(MESSAGE_ID)?.focus();

function LoginNotice() {
  const [copied, setCopied] = useState(false);
  return (
    <section className="login" role="alert">
      <h3><Icon name="warning" />O Claude Code não está logado</h3>
      <p>Rode este comando no terminal e envie a mensagem de novo:</p>
      <code>{LOGIN_COMMAND}</code>
      <button className="button" onClick={() => void navigator.clipboard.writeText(LOGIN_COMMAND).then(() => setCopied(true), () => {})}>
        {copied ? "Copiado" : "Copiar comando"}
      </button>
    </section>
  );
}

export function ChatMessage({ item }: { item: ChatItem }) {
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
      return <TextView markdown={item.text} />;
    case "tool":
      return <div className="message tool" title={item.detail}><b>{item.name}</b> {item.detail}</div>;
    case "error":
      return <div className="message error" role="alert">{item.text}</div>;
    case "login":
      return <LoginNotice />;
  }
}

type Props = {
  chat: ChatState;
  title: string;
  draft: string;
  offline: boolean;
  connection: Connection;
  onDraft: (text: string) => void;
  onSwitch: () => void;
  onCreate: () => void;
  onClose: () => void;
};

export function Chat({ chat, title, draft, offline, connection, onDraft, onSwitch, onCreate, onClose }: Props) {
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const approval = chat.approvals[0];

  useEffect(() => {
    atBottom.current = true;
    setError(null);
  }, [chat.sessionId]);
  useEffect(() => {
    if (atBottom.current) list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [chat]);

  const call = (request: Promise<unknown>) => {
    setError(null);
    return request.then(() => true, (reason: Error) => (setError(reason.message), false));
  };
  const send = async () => {
    if (draft.trim() === "") return;
    atBottom.current = true;
    if (await call(connection.request("claude.send", { text: draft }))) onDraft("");
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  };

  return (
    <aside className="chat" aria-label="Conversa com o Claude">
      <Resizer name="chat" label="Largura da conversa" edge="left" />
      <div className="chat-bar">
        <button className="chat-title" title={`${title}\nClique para trocar de sessão`} aria-haspopup="dialog" onClick={onSwitch}>
          <b>{title}</b><Icon name="down" size={12} />
        </button>
        <button className="icon-button" aria-label="Nova sessão" title="Nova sessão" disabled={offline || chat.items.length === 0} onClick={onCreate}><Icon name="plus" /></button>
        <button className="icon-button" aria-label="Recolher conversa" title="Recolher conversa" onClick={onClose}><Icon name="right" /></button>
      </div>
      <div
        className="messages"
        ref={list}
        onScroll={({ currentTarget: el }) => {
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {chat.items.length === 0 && (
          <p className="empty">Peça uma mudança ao Claude ou clique no número de uma linha do diff para comentar.</p>
        )}
        {chat.omitted > 0 && <p className="omitted">O começo da conversa não aparece aqui, mas o Claude continua lembrando dele.</p>}
        {chat.items.map((item, index) => <ChatMessage key={index} item={item} />)}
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
          aria-label="Mensagem para o Claude"
          placeholder={offline ? "Sem conexão" : "Mensagem (Enter envia, Shift+Enter quebra a linha)"}
          rows={3}
          value={draft}
          disabled={offline}
          onChange={(event) => onDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <ClaudeOptions chat={chat} disabled={offline} onChange={(change) => void call(connection.request("claude.configure", change))} />
        <div className="actions">
          <small>
            {approval ? "Parado até você responder " : chat.running && "Trabalhando… "}
            {chat.costUsd > 0 && `API: ≈ US$ ${chat.costUsd.toFixed(2)}`}
          </small>
          {chat.running && (
            <button className="button" disabled={offline} onClick={() => void call(connection.request("claude.stop", {}))}><Icon name="pause" />Parar</button>
          )}
          <button className="button primary" disabled={offline} onClick={() => void send()}>Enviar</button>
        </div>
      </div>
    </aside>
  );
}
