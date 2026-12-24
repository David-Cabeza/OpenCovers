import { ApiError } from "./client.js";

export type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

function fieldsSuffix(fields: string[] | undefined): string {
  return fields && fields.length > 0 ? ` (fields: ${fields.join(", ")})` : "";
}

function retrySuffix(retryable: boolean | undefined): string {
  if (retryable === undefined) return "";
  return retryable ? " (retryable)" : " (not retryable)";
}

function nextStep(code: string): string {
  return code === "reservation_changed"
    ? "\nNext: this call wrote nothing. Read the reservation again with reservation.get. If it already shows your change, stop. Otherwise send the change with the new version only if it still makes sense."
    : "";
}

export function fail(err: unknown): ToolResult {
  const message =
    err instanceof ApiError
      ? `API error ${err.status}: ${err.code}${retrySuffix(err.retryable)}${fieldsSuffix(err.fields)}${nextStep(err.code)}`
      : err instanceof Error
        ? err.message
        : String(err);
  return { isError: true, content: [{ type: "text", text: message }] };
}
