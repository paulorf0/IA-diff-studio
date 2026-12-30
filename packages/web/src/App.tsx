import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import type { AppState } from "@studio/server/protocol";
import type { Connection } from "./connection.ts";
import { TableView } from "./views/TableView.tsx";
import { TextView } from "./views/TextView.tsx";

const DiffView = lazy(() => import("./views/DiffView.tsx"));

type Panel = AppState["panels"][number];

const pluginOf = (id: string) => id.split(".")[0];

function PanelContent({ panel, connection }: { panel: Panel; connection: Connection }) {
  const { view } = panel;
  if (!view) return <p className="empty">Carregando…</p>;
  switch (view.type) {
    case "text":
      return <TextView markdown={view.markdown} />;
    case "table":
      return <TableView columns={view.columns} rows={view.rows} />;
    case "diff":
      return (
        <Suspense fallback={<p className="empty">Carregando editor…</p>}>
          <DiffView diff={view.diff} revision={panel.revision} connection={connection} />
        </Suspense>
      );
  }
}

export function App({ connection }: { connection: Connection }) {
  const { status, app } = useSyncExternalStore(connection.subscribe, connection.getSnapshot);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!app) {
    return (
      <p className="empty">
        {status === "closed"
          ? "Sem conexão. Rode o programa de novo no terminal e abra o endereço que ele mostrar."
          : "Conectando…"}
      </p>
    );
  }

  const panels = [...app.panels].sort((a, b) => a.id.localeCompare(b.id));
  const panel = panels.find((item) => item.id === selected) ?? panels[0];
  const commands = app.commands.filter((command) => panel && pluginOf(command.id) === pluginOf(panel.id));
  const problems = app.plugins.filter((plugin) => plugin.error);

  const run = (id: string) => {
    setError(null);
    connection.request("command", { id, args: null }).catch((reason: Error) => setError(reason.message));
  };

  return (
    <div className="app">
      <header>
        <strong title={app.repo.root}>{app.repo.name}</strong>
        <span className="branch">{app.repo.branch}</span>
        <nav>
          {panels.map((item) => (
            <button key={item.id} aria-current={item.id === panel?.id} onClick={() => setSelected(item.id)}>
              {item.title}
            </button>
          ))}
        </nav>
        <div className="commands">
          {commands.map((command) => (
            <button key={command.id} onClick={() => run(command.id)}>{command.title}</button>
          ))}
        </div>
      </header>
      {status !== "open" && <p className="notice" role="alert">Conexão perdida. Tentando de novo…</p>}
      {error && <p className="notice" role="alert">{error}</p>}
      {problems.map((plugin) => (
        <p key={plugin.id} className="notice" role="alert">Plugin {plugin.name}: {plugin.error}</p>
      ))}
      <main>
        {panel ? <PanelContent key={panel.id} panel={panel} connection={connection} /> : <p className="empty">Nenhum painel.</p>}
      </main>
    </div>
  );
}
