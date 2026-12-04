/** Client-safe logging - never prints raw Error objects (CWE-209). */

export function devWarn(message: string, ...details: unknown[]): void {
  if (process.env.NODE_ENV !== "production") {
    if (details.length) console.warn(message, ...details);
    else console.warn(message);
  }
}

export function devError(message: string, ...details: unknown[]): void {
  if (process.env.NODE_ENV !== "production") {
    if (details.length) console.error(message, ...details);
    else console.error(message);
  }
}
