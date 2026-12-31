export type HostingService = "github" | "gitlab" | "bitbucket" | "azure" | "gitea";

/** O site do repositório. */
export type Hosting = {
  /** Página do repositório, sem usuário nem senha. */
  url: string;
  host: string;
  /** `null` em um servidor próprio cujo nome não diz qual é. */
  service: HostingService | null;
};

function serviceOf(host: string): HostingService | null {
  if (host.includes("github")) return "github";
  if (host.includes("gitlab")) return "gitlab";
  if (host === "bitbucket.org") return "bitbucket";
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com")) return "azure";
  if (host === "codeberg.org" || /gitea|forgejo/.test(host)) return "gitea";
  return null;
}

/** Endereços só de SSH dos serviços que também o oferecem na porta 443. */
const sshHosts: Record<string, string> = {
  "ssh.github.com": "github.com",
  "altssh.gitlab.com": "gitlab.com",
  "altssh.bitbucket.org": "bitbucket.org",
};

function parse(remote: string): { origin: string; host: string; path: string } | null {
  if (/^https?:\/\//i.test(remote)) {
    const { protocol, host, hostname, pathname } = new URL(remote);
    return { origin: `${protocol}//${host}`, host: hostname, path: pathname };
  }
  // Duas letras ou mais antes de ":", para não confundir com uma unidade do Windows.
  const [, sshHost, sshPath] = /^(?:ssh|git):\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(remote)
    ?? /^(?:[^/@:\\]+@)?([^/:\\]{2,}):(?!\/\/)(.+)$/.exec(remote) ?? [];
  if (!sshHost || !sshPath) return null;
  const host = sshHosts[sshHost.toLowerCase()] ?? sshHost.toLowerCase();
  return { origin: `https://${host}`, host, path: sshPath };
}

/** Descobre o site pelo endereço do remoto, em HTTPS ou SSH. `null` se ele for uma pasta. */
export function parseHosting(remote: string): Hosting | null {
  const found = parse(remote.trim());
  if (!found) return null;
  const path = found.path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  const [, organization, project, repository] = /^v3\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(path) ?? [];
  if (repository && /^(ssh\.dev\.azure\.com|vs-ssh\.visualstudio\.com)$/.test(found.host)) {
    return { url: `https://dev.azure.com/${organization}/${project}/_git/${repository}`, host: "dev.azure.com", service: "azure" };
  }
  return { url: `${found.origin}/${path}`, host: found.host, service: serviceOf(found.host) };
}
