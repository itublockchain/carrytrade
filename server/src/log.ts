// One line per event, with the module that wrote it. Nothing here ever prints a key.

function stamp(): string {
  return new Date().toISOString();
}

export interface Logger {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

function format(detail: unknown): string {
  if (detail === undefined) return "";
  if (detail instanceof Error) return ` ${detail.message.split("\n")[0]}`;
  return ` ${JSON.stringify(detail, (_key, value) => (typeof value === "bigint" ? value.toString() : value))}`;
}

export function logger(scope: string, quiet = false): Logger {
  return {
    info: (message, detail) => {
      if (!quiet) console.log(`${stamp()} [${scope}] ${message}${format(detail)}`);
    },
    warn: (message, detail) => console.warn(`${stamp()} [${scope}] ${message}${format(detail)}`),
    error: (message, detail) => console.error(`${stamp()} [${scope}] ${message}${format(detail)}`),
  };
}
