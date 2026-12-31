import type { HostingService } from "@studio/server/protocol";

export const serviceLabels: Record<HostingService, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  azure: "Azure DevOps",
  gitea: "Gitea ou Forgejo",
};

const inPath = (branch: string) => branch.split("/").map(encodeURIComponent).join("/");

/** Página que cria o merge de `source` em `target`, já preenchida; quem abre só confirma. */
export function mergeLink(service: HostingService, url: string, source: string, target: string): string {
  const query = (params: Record<string, string>) => new URLSearchParams(params).toString();
  switch (service) {
    case "github": return `${url}/compare/${inPath(target)}...${inPath(source)}?quick_pull=1`;
    case "gitea": return `${url}/compare/${inPath(target)}...${inPath(source)}`;
    case "gitlab": return `${url}/-/merge_requests/new?${query({ "merge_request[source_branch]": source, "merge_request[target_branch]": target })}`;
    case "bitbucket": return `${url}/pull-requests/new?${query({ source, dest: target })}`;
    case "azure": return `${url}/pullrequestcreate?${query({ sourceRef: source, targetRef: target })}`;
  }
}
