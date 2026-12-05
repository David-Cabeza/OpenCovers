/** Leaves this page for `url` and starts the app again, dropping everything it holds in memory. */
export const loadPage = (url: string): void => window.location.replace(url);
