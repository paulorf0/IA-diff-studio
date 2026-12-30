import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { WS_PROTOCOL } from "./protocol.ts";

const hosts = (port: number) => [`127.0.0.1:${port}`, `localhost:${port}`];

/** Recusa nomes de outros sites que apontem para esta máquina (DNS rebinding). */
export function isLocalHost(host: string | undefined, port: number): boolean {
  return host !== undefined && hosts(port).includes(host);
}

export function isAuthorizedSocket(request: IncomingMessage, port: number, token: string): boolean {
  const { host, origin } = request.headers;
  if (!isLocalHost(host, port)) return false;
  if (!hosts(port).some((item) => origin === `http://${item}`)) return false;
  const protocols = (request.headers["sec-websocket-protocol"] ?? "").split(",").map((item) => item.trim());
  const received = Buffer.from(protocols[1] ?? "");
  const expected = Buffer.from(token);
  return protocols[0] === WS_PROTOCOL && received.length === expected.length && timingSafeEqual(received, expected);
}
