// What a request says of its body, read from its headers without opening it.

export const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function declaresBody(headers: Headers): boolean {
  return Number(headers.get("content-length") ?? 0) > 0 || headers.has("transfer-encoding");
}

export const mediaType = (contentType: string) => contentType.split(";")[0]!.trim().toLowerCase();
