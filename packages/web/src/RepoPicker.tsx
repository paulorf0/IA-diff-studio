import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Results } from "@studio/server/protocol";
import type { Connection } from "./connection.ts";
import { CreateGit } from "./CreateGit.tsx";
import { Icon } from "./Icon.tsx";
import { forgetRecent, readRecents } from "./recents.ts";
import { normalize } from "./sessions.ts";

type FolderList = Results["folders.list"];

const PATH_LIKE = /^([a-z]:)?[\\/]/i;

/** O Windows copia caminhos entre aspas. */
const cleanPath = (text: string) => text.trim().replace(/^"(.*)"$/, "$1");

type Props = { currentRoot: string; connection: Connection; onClose: () => void };

/** Fecha sozinho depois da troca, porque a tela inteira é refeita para o outro repositório. */
export function RepoPicker({ currentRoot, connection, onClose }: Props) {
  const [list, setList] = useState<FolderList | null>(null);
  const [recents, setRecents] = useState(readRecents);
  const [query, setQuery] = useState("");
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Pasta sem git esperando a confirmação para criar um. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const lastRequest = useRef(0);

  useEffect(() => {
    dialog.current!.showModal();
    input.current!.focus();
  }, []);

  /** Sem `path`, lista a pasta onde está o repositório aberto. */
  const browse = useCallback(async (path?: string | null) => {
    const request = ++lastRequest.current;
    try {
      const result = await connection.request("folders.list", path === undefined ? {} : { path });
      if (request !== lastRequest.current) return null;
      setList(result);
      setError(null);
      setConfirming(null);
      return result;
    } catch (reason) {
      if (request === lastRequest.current) setError((reason as Error).message);
      return null;
    }
  }, [connection]);
  useEffect(() => void browse(), [browse]);

  const enter = async (path: string | null) => {
    if (!await browse(path)) return;
    setQuery("");
    input.current?.focus();
  };
  const open = async (path: string, create = false) => {
    if (path === currentRoot) return onClose();
    setOpening(path);
    setError(null);
    if (!create) setConfirming(null);
    try {
      const { needsGit } = await connection.request("repo.open", { path, create });
      if (!needsGit) return onClose();
      setConfirming(path);
    } catch (reason) {
      setError((reason as Error).message);
    }
    setOpening(null);
  };

  const typedPath = PATH_LIKE.test(cleanPath(query)) ? cleanPath(query) : null;
  const goToTyped = async (path: string) => {
    const result = await browse(path);
    if (result?.repoRoot && result.repoRoot === result.trail.at(-1)?.path) await open(result.repoRoot);
    else if (result) setQuery("");
  };

  const matches = ({ name }: { name: string }) => typedPath !== null || normalize(name).includes(normalize(query.trim()));
  const folders = list?.folders.filter(matches) ?? [];
  const otherRecents = recents.filter((repo) => repo.path !== currentRoot && matches(repo));
  const here = list?.trail.at(-1);
  const insideOther = list?.repoRoot && list.repoRoot !== here?.path ? list.repoRoot : null;

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.target !== input.current || query.trim() === "") return;
    event.preventDefault();
    dialog.current!.querySelector<HTMLButtonElement>("[data-row]:not(:disabled)")?.click();
  };

  return (
    <dialog
      ref={dialog}
      className="picker"
      aria-label="Abrir outra pasta"
      onClose={onClose}
      onKeyDown={onKeyDown}
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="picker-body">
        <div className="picker-bar">
          <h2>Abrir outra pasta</h2>
          <button className="icon-button" aria-label="Fechar" title="Fechar" onClick={onClose}><Icon name="close" /></button>
        </div>
        <input
          ref={input}
          aria-label="Filtrar pastas ou colar um caminho"
          placeholder="Filtrar pastas ou colar um caminho"
          spellCheck={false}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {error && <p className="message error" role="alert">{error}</p>}

        <div className="picker-list">
          {typedPath && (
            <button data-row className="picker-row" disabled={opening !== null} onClick={() => void goToTyped(typedPath)}>
              <Icon name="right" /><span>Ir para <b>{typedPath}</b></span>
            </button>
          )}
          {otherRecents.length > 0 && !typedPath && (
            <section aria-label="Recentes">
              <h3>Recentes</h3>
              {otherRecents.map((repo) => (
                <div key={repo.path} className="picker-item">
                  <button data-row className="picker-row" disabled={opening !== null} title={repo.path} onClick={() => void open(repo.path)}>
                    <Icon name="branch" /><b>{repo.name}</b>
                    <small>{opening === repo.path ? "Abrindo…" : repo.path}</small>
                  </button>
                  <button className="icon-button" aria-label={`Tirar ${repo.name} dos recentes`} title="Tirar dos recentes" onClick={() => setRecents(forgetRecent(repo.path))}>
                    <Icon name="close" />
                  </button>
                </div>
              ))}
            </section>
          )}
          {list && (
            <section aria-label="Pastas">
              <div className="trail">
                <nav aria-label="Pasta atual">
                  {list.trail.map(({ name, path }) => (
                    <button key={path ?? ""} aria-current={path === here?.path} onClick={() => void enter(path)}>{name}</button>
                  ))}
                </nav>
                <button className="link" onClick={() => void enter(list.home)}>Pasta pessoal</button>
              </div>
              {folders.map(({ name, path, isRepo }) => (
                <div key={path} className="picker-item">
                  <button data-row className="picker-row" disabled={opening !== null} onClick={() => void (isRepo ? open(path) : enter(path))}>
                    <Icon name={isRepo ? "branch" : "folder"} />
                    {isRepo ? <b>{name}</b> : <span>{name}</span>}
                    {isRepo && <small>{path === currentRoot ? "Aberto agora" : opening === path ? "Abrindo…" : "Repositório git"}</small>}
                    {!isRepo && <Icon name="right" />}
                  </button>
                  {!isRepo && (
                    <button className="button" aria-label={`Abrir ${name}`} disabled={opening !== null} onClick={() => void open(path)}>
                      {opening === path ? "Abrindo…" : "Abrir"}
                    </button>
                  )}
                  {isRepo && (
                    <button className="icon-button" aria-label={`Ver pastas dentro de ${name}`} title="Ver pastas dentro" onClick={() => void enter(path)}>
                      <Icon name="right" />
                    </button>
                  )}
                </div>
              ))}
              {folders.length === 0 && <p className="empty">{query ? "Nenhuma pasta com esse nome aqui." : "Nenhuma pasta aqui dentro."}</p>}
            </section>
          )}
        </div>

        {here?.path && (
          <footer className="picker-footer">
            {confirming ? (
              <CreateGit
                name={confirming.split(/[\\/]/).at(-1)!}
                confirmLabel="Criar git e abrir"
                busy={opening !== null}
                onConfirm={() => void open(confirming, true)}
                onCancel={() => setConfirming(null)}
              />
            ) : (
              <>
                <p>{insideOther ? <>Faz parte do repositório <b>{insideOther}</b></> : <>Pasta: <b>{here.name}</b></>}</p>
                <button className="button primary" disabled={opening !== null} onClick={() => void open(list!.repoRoot ?? here.path!)}>
                  {insideOther ? "Abrir o repositório" : "Abrir esta pasta"}
                </button>
              </>
            )}
          </footer>
        )}
      </div>
    </dialog>
  );
}
