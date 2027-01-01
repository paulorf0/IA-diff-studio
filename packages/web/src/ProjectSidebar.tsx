import { useId, useState } from "react";
import type { Diff } from "@studio/plugin-api";
import type { AppState } from "@studio/server/protocol";
import { groupFiles } from "./groups.ts";
import { Icon } from "./Icon.tsx";
import { normalize } from "./sessions.ts";

type Project = AppState["repo"]["projects"][number];

type Props = {
  repo: AppState["repo"];
  diff: Diff | undefined;
  selected: string | null;
  offline: boolean;
  onSelect: (project: string | null) => void;
  onBranch: (project: string) => void;
};

export function ProjectBranch({ project, offline, onBranch }: {
  project: Project;
  offline: boolean;
  onBranch: (project: string) => void;
}) {
  if (project.branch === null) return null;
  return (
    <button
      className="button project-branch" title={project.branch} aria-haspopup="dialog" disabled={offline}
      aria-label={`Trocar branch de ${project.path}, atual ${project.branch}`} onClick={() => onBranch(project.path)}
    >
      <Icon name="branch" size={14} /><span>{project.branch}</span><Icon name="down" size={12} />
    </button>
  );
}

export function ProjectSidebar({ repo, diff, selected, offline, onSelect, onBranch }: Props) {
  const [open, setOpen] = useState(true);
  const [query, setQuery] = useState("");
  const contentId = useId();
  const toggleLabel = open ? "Recolher projetos" : "Expandir projetos";
  const wanted = normalize(query.trim());
  const groups = groupFiles(repo, diff?.files ?? []);
  const counts = new Map(groups.map(({ key, files }) => [key, files.length]));
  const found = repo.projects.filter(({ path }) => normalize(path).includes(wanted));

  const statusOf = ({ path, branch, error }: Project) => {
    if (error !== null) return "Erro ao ler o Git";
    if (branch === null) return "Sem Git";
    if (!diff) return null;
    const count = counts.get(path) ?? 0;
    if (diff.target === "staged") return count === 0 ? "Nada no stage" : `${count} no stage`;
    if (diff.target === "unstaged") return count === 0 ? "Nada fora do stage" : `${count} fora do stage`;
    if (count === 0) return "Sem alterações";
    return count === 1 ? "1 arquivo alterado" : `${count} arquivos alterados`;
  };

  return (
    <aside className="project-sidebar" data-open={open} aria-label="Projetos da pasta">
      <div className="project-sidebar-heading">
        {open && <h2 title={repo.root}>Projetos</h2>}
        <button
          className="icon-button project-sidebar-toggle" aria-label={toggleLabel} title={toggleLabel}
          aria-expanded={open} aria-controls={contentId} onClick={() => setOpen((value) => !value)}
        >
          <Icon name={open ? "left" : "right"} />
        </button>
      </div>
      <div className="project-sidebar-body" id={contentId} hidden={!open}>
        <input
          type="search" className="tree-filter" aria-label="Buscar projeto" placeholder="Buscar projeto…"
          value={query} onChange={(event) => setQuery(event.target.value)}
        />
        <button className="project-overview" aria-current={selected === null} onClick={() => onSelect(null)}>
          <Icon name="folder" />Visão geral
        </button>
        <ul className="project-list">
          {found.map((project) => (
            <li key={project.path} className="project-row">
              <button className="project-select" aria-current={selected === project.path} title={project.path} onClick={() => onSelect(project.path)}>
                <b>{project.path}</b><small>{statusOf(project)}</small>
              </button>
              <ProjectBranch project={project} offline={offline} onBranch={onBranch} />
            </li>
          ))}
          {found.length === 0 && <li className="nothing">Nenhum projeto encontrado.</li>}
        </ul>
      </div>
    </aside>
  );
}
