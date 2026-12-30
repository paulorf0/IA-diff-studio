import { useEffect, useState } from "react";
import type { SessionInfo, SessionStatus } from "@studio/server/protocol";
import type { IconName } from "./Icon.tsx";

export type SessionGroup = { title: string; sessions: SessionInfo[] };
export type Order = "recent" | "repo";

const DAY_MS = 24 * 60 * 60 * 1000;

export const statusLabels: Record<SessionStatus, { icon: IconName; label: string }> = {
  approval: { icon: "shield", label: "Aprovação pendente" },
  answered: { icon: "dot", label: "Resposta nova" },
  working: { icon: "clock", label: "Trabalhando" },
  idle: { icon: "pause", label: "Parada" },
};

export const needsYou = ({ status, archived }: SessionInfo) => !archived && (status === "approval" || status === "answered");
export const isWorking = ({ status, archived }: SessionInfo) => !archived && status === "working";
export const isStopped = ({ status, archived }: SessionInfo) => !archived && status === "idle";

export const resumeCommand = (id: string) => `claude --resume ${id}`;

export const countSessions = (count: number) => (count === 1 ? "1 sessão" : `${count} sessões`);

/** Para comparar textos sem diferenciar acentos nem maiúsculas. */
export const normalize = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Atualiza os horários relativos, como "há 2 min". */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function startOfDay(time: number, daysBefore = 0): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysBefore).getTime();
}

const daysSinceMonday = (time: number) => (new Date(time).getDay() + 6) % 7;

export function describeTime(time: number, now: number): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  if (time >= startOfDay(now)) return new Date(time).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (time >= startOfDay(now, 1)) return "ontem";
  if (time >= startOfDay(now, daysSinceMonday(now))) {
    return new Date(time).toLocaleDateString("pt-BR", { weekday: "long" }).replace("-feira", "");
  }
  const sameYear = new Date(time).getFullYear() === new Date(now).getFullYear();
  return new Date(time).toLocaleDateString("pt-BR", sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "numeric", year: "2-digit" })
    .replace(" de ", " ");
}

function describePeriod(time: number, now: number): string {
  const monday = startOfDay(now, daysSinceMonday(now));
  if (time >= startOfDay(now)) return "Hoje";
  if (time >= startOfDay(now, 1)) return "Ontem";
  if (time >= monday) return "Esta semana";
  // Meio dia de folga, por causa do horário de verão.
  return time >= startOfDay(monday - 6.5 * DAY_MS) ? "Semana passada" : "Mais antigas";
}

/** Recebe as sessões da mais recente para a mais antiga. */
export function groupSessions(sessions: SessionInfo[], order: Order, now: number): SessionGroup[] {
  const titleOf = (session: SessionInfo) => {
    if (order === "repo") return session.repo;
    if (needsYou(session)) return "Precisam de você";
    return isWorking(session) ? "Trabalhando" : describePeriod(session.updatedAt, now);
  };
  const groups = Map.groupBy(sessions, titleOf);
  const first = order === "recent" ? ["Precisam de você", "Trabalhando"].filter((title) => groups.has(title)) : [];
  const rest = [...groups.keys()].filter((title) => !first.includes(title));
  if (order === "repo") rest.sort((a, b) => a.localeCompare(b, "pt-BR", { numeric: true }));
  return [...first, ...rest].map((title) => ({ title, sessions: groups.get(title)! }));
}
