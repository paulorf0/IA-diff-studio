import type { DiffFile } from "@studio/plugin-api";
import type { Connection } from "../connection.ts";
import { shortHash } from "../history.ts";
import { Icon } from "../Icon.tsx";
import { useLoaded } from "../useLoaded.ts";
import DiffEditor from "./DiffEditor.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { omittedLabels } from "./FileContent.tsx";
import { Counts } from "./FileList.tsx";

type Props = {
  project: string | null;
  hash: string;
  path: string;
  /** Todos os arquivos do commit, para passar de um para o outro. */
  files: DiffFile[];
  connection: Connection;
  onOpen: (path: string) => void;
  onClose: () => void;
};

/** O que um commit mudou em um arquivo. */
export default function CommitFile({ project, hash, path, files, connection, onOpen, onClose }: Props) {
  const loaded = useLoaded(`${hash}:${path}`, 0, () => connection.request("history.file", { project, hash, path }));
  const index = files.findIndex((file) => file.path === path);
  const file = files[index];
  const previous = files[index - 1];
  const next = files[index + 1];
  const split = path.lastIndexOf("/") + 1;

  const renderContent = () => {
    if (!loaded) return <p className="empty">Carregando…</p>;
    if ("error" in loaded) return <EmptyState icon="warning" title="Não foi possível abrir o arquivo" text={loaded.error} />;
    const { original, modified, omitted } = loaded.value;
    if (omitted) {
      const [icon, title, text] = omittedLabels[omitted];
      return <EmptyState icon={icon} title={title} text={text} />;
    }
    return (
      <>
        <div className="versions"><span>Antes: commit anterior</span><span>Depois: {shortHash(hash)}</span></div>
        <DiffEditor path={path} original={original ?? ""} modified={modified ?? ""} />
      </>
    );
  };

  return (
    <div className="file">
      <div className="file-bar">
        <button className="button" onClick={onClose}><Icon name="left" />Histórico</button>
        <p className="path-name">{path.slice(0, split)}<b>{path.slice(split)}</b></p>
        <span className="space" />
        {file && <Counts additions={file.additions} deletions={file.deletions} />}
        <button className="icon-button" aria-label="Arquivo anterior" title="Arquivo anterior" disabled={!previous} onClick={() => previous && onOpen(previous.path)}><Icon name="up" /></button>
        <button className="icon-button" aria-label="Próximo arquivo" title="Próximo arquivo" disabled={!next} onClick={() => next && onOpen(next.path)}><Icon name="down" /></button>
      </div>
      {renderContent()}
    </div>
  );
}
