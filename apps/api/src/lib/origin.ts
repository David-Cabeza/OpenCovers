import { CHANNELS, type EventChannel, type Origin } from "../db/stored-types";
export { CHANNELS, type EventChannel, type Origin };

/** The header the MCP server sends. Only an API key's request may use it, so it is a label the key holder sets, not proof. */
export const CHANNEL_HEADER = "x-opencovers-channel";

export const WIDGET: Origin = { channel: "widget", actor: null };

export function keyOrigin(keyId: string, header: string | undefined): Origin {
  return { channel: header === "mcp" ? "mcp" : "api", actor: keyId };
}

/** Whether an API key made the request, over HTTP or MCP: a booking from outside the restaurant (C108). */
export function isKeyOrigin(origin: Origin | null | undefined): boolean {
  return origin?.channel === "api" || origin?.channel === "mcp";
}

export function sessionOrigin(userId: string): Origin {
  return { channel: "staff", actor: userId };
}

/** The columns of an event row. No origin (a retention sweep, a pre-existing row) leaves both null: unknown. */
export function originColumns(origin: Origin | null | undefined): { channel: string | null; actor: string | null } {
  return { channel: origin?.channel ?? null, actor: origin?.actor ?? null };
}
