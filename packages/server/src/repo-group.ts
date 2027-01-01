import { randomUUID } from "node:crypto";
import path from "node:path";
import type { DiffFile } from "@studio/plugin-api";
import { mapLimited } from "./concurrency.ts";
import { folderNames, isRepo, isTooBroad } from "./folders.ts";
import { GitRepo, type Project, type Repo } from "./git.ts";

const MAX_PARALLEL = 8;

type ProjectDiscard = { project: string; id: string };

type Found = { path: string; hasGit: boolean };

/** Procura repositórios na pasta e um nível abaixo; as pastas sem nenhum entram como projetos sem git. */
async function findProjects(root: string): Promise<Found[]> {
  const listPlain = !isTooBroad(root);
  const names = (await folderNames(root)).filter((name) => name !== "node_modules");
  const found = await mapLimited(names, MAX_PARALLEL, async (name): Promise<Found[]> => {
    const dir = path.join(root, name);
    if (await isRepo(dir)) return [{ path: name, hasGit: true }];
    const children = await folderNames(dir).catch(() => []);
    const repos = await mapLimited(children, MAX_PARALLEL, async (child) => (await isRepo(path.join(dir, child)) ? [child] : []));
    const inside = repos.flat().map((child) => ({ path: `${name}/${child}`, hasGit: true }));
    return inside.length > 0 || !listPlain ? inside : [{ path: name, hasGit: false }];
  });
  return found.flat().sort((a, b) => a.path.localeCompare(b.path, "pt-BR", { numeric: true }));
}

/** Junta os repositórios de uma pasta em um diff só, com a pasta de cada um no caminho. `null` se não houver nenhum. */
async function openGroup(root: string): Promise<Repo | null> {
  const opened = new Map<string, GitRepo>();
  const openProject = async (project: string) => {
    const repo = opened.get(project) ?? await GitRepo.open(path.join(root, project));
    opened.set(project, repo);
    return repo;
  };
  const gitProjects = async () => (await findProjects(root)).filter(({ hasGit }) => hasGit).map((project) => project.path);
  const projectOf = (projects: string[], filePath: string) => {
    const project = projects.find((item) => filePath.startsWith(`${item}/`));
    if (!project) throw new Error(`"${filePath}" não está em um projeto com git`);
    return project;
  };
  const locate = async (filePath: string) => {
    const project = projectOf(await gitProjects(), filePath);
    return { repo: await openProject(project), path: filePath.slice(project.length + 1) };
  };

  /** Os caminhos de cada projeto, sem a pasta dele. */
  const byProject = async (paths: string[]) => {
    const projects = await gitProjects();
    const grouped = Map.groupBy(paths, (filePath) => projectOf(projects, filePath));
    return new Map([...grouped].map(([project, files]) => [project, files.map((filePath) => filePath.slice(project.length + 1))]));
  };
  /** Uma recusa pode ter mexido em vários projetos, cada um com o seu id. */
  const discards = new Map<string, ProjectDiscard[]>();
  const keep = (done: ProjectDiscard[]) => {
    const id = randomUUID();
    discards.set(id, done);
    return id;
  };
  const undoAll = async (done: ProjectDiscard[]) => {
    // Se um falhar, os que faltam continuam na lista para outra tentativa.
    for (let next = done[0]; next; next = done[0]) {
      await (await openProject(next.project)).undoDiscard(next.id);
      done.shift();
    }
  };

  if ((await gitProjects()).length === 0) return null;
  return {
    root,
    locateFile: locate,
    async info() {
      const projects = await mapLimited(await findProjects(root), MAX_PARALLEL, async (project): Promise<Project> => {
        if (!project.hasGit) return { path: project.path, branch: null, error: null };
        try {
          const { branch } = await (await openProject(project.path)).info();
          return { path: project.path, branch, error: null };
        } catch (error) {
          return { path: project.path, branch: null, error: (error as Error).message };
        }
      });
      return { root, name: path.basename(root) || root, branch: null, projects };
    },
    async projectRoot(project) {
      if (project === null || !(await gitProjects()).includes(project)) throw new Error("escolha um projeto com git para ver o histórico");
      return (await openProject(project)).root;
    },
    async diff({ target }) {
      // Um repositório com problema não esconde os outros; o erro dele aparece em `info`.
      const files = await mapLimited(await gitProjects(), MAX_PARALLEL, async (project): Promise<DiffFile[]> => {
        const diff = await openProject(project).then((repo) => repo.diff({ target })).catch(() => null);
        return diff?.files.map((file) => ({
          ...file,
          path: `${project}/${file.path}`,
          oldPath: file.oldPath === null ? null : `${project}/${file.oldPath}`,
        })) ?? [];
      });
      return { target, files: files.flat() };
    },
    async file({ target, path: filePath }) {
      const { repo, path: inner } = await locate(filePath);
      return repo.file({ target, path: inner });
    },
    async files() {
      const files = await mapLimited(await gitProjects(), MAX_PARALLEL, async (project) => {
        const paths = await openProject(project).then((repo) => repo.files()).catch(() => []);
        return paths.map((filePath) => `${project}/${filePath}`);
      });
      return files.flat();
    },
    async read(filePath) {
      const { repo, path: inner } = await locate(filePath);
      return repo.read(inner);
    },
    async discard({ target, paths }) {
      const done: ProjectDiscard[] = [];
      for (const [project, files] of await byProject(paths)) {
        try {
          done.unshift({ project, id: await (await openProject(project)).discard({ target, paths: files }) });
        } catch (error) {
          await undoAll(done);
          throw error;
        }
      }
      return keep(done);
    },
    async discardChange({ target, path: filePath, change }) {
      const project = projectOf(await gitProjects(), filePath);
      return keep([{ project, id: await (await openProject(project)).discardChange({ target, path: filePath.slice(project.length + 1), change }) }]);
    },
    async undoDiscard(id) {
      const done = discards.get(id);
      if (!done) throw new Error("esta recusa não pode mais ser desfeita");
      await undoAll(done);
      discards.delete(id);
    },
    async signatures({ target, paths }) {
      const signatures = await mapLimited([...await byProject(paths)], MAX_PARALLEL, async ([project, files]) => {
        const found = await (await openProject(project)).signatures({ target, paths: files });
        return Object.entries(found).map(([filePath, signature]) => [`${project}/${filePath}`, signature]);
      });
      return Object.fromEntries(signatures.flat()) as Record<string, string>;
    },
    async commit({ project, paths, ...options }) {
      if (project === null || !(await gitProjects()).includes(project)) throw new Error("escolha um projeto com git para comitar");
      await (await openProject(project)).commit({
        project: null, paths: paths && ((await byProject(paths)).get(project) ?? []), ...options,
      });
    },
    async fingerprint() {
      const projects = await findProjects(root);
      const parts = await mapLimited(projects, MAX_PARALLEL, async (project) => {
        if (!project.hasGit) return project.path;
        const state = await openProject(project.path).then((repo) => repo.fingerprint()).catch((error: Error) => error.message);
        return `${project.path}\n${state}`;
      });
      return parts.join("\n\n");
    },
  };
}

/** Abre o repositório da pasta ou, se ela não estiver em um, os que existem dentro dela. `null` se não houver git. */
export async function openFolder(dir: string): Promise<Repo | null> {
  return await GitRepo.find(dir) ?? openGroup(path.resolve(dir));
}

export type FolderStatus = { type: "ready"; name: string; branch: string | null } | { type: "blocked"; reason: string };

/** Diz se a pasta pode ser aberta e em que branch ela está agora. */
export async function describeFolder(dir: string): Promise<FolderStatus> {
  try {
    const repo = await openFolder(dir);
    if (!repo) return { type: "blocked", reason: `a pasta "${dir}" não tem git` };
    const { name, branch } = await repo.info();
    return { type: "ready", name, branch };
  } catch (error) {
    return { type: "blocked", reason: (error as Error).message };
  }
}
