import type { Logger } from "../src/publish/http.js";

/** A logger that says nothing. */
export const noop: Logger = { info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger;
