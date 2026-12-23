const blocked: string[] = [];

export function drainBlockedSends(): string[] {
  return blocked.splice(0);
}

/** Adds the sends blocked in another process (test/harness/setup.ts). */
export function reportBlockedSends(urls: string[]): void {
  blocked.push(...urls);
}

export function blockResend(): void {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "resend.com" || url.hostname.endsWith(".resend.com")) {
      blocked.push(url.href);
      throw new Error(`blocked: a test tried to reach ${url.hostname}`);
    }
    return real(input, init);
  };
}
