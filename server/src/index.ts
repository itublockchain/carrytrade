import { loadConfig } from "./config.ts";
import { start } from "./server.ts";

try {
  const running = await start(loadConfig());
  const shutdown = () => {
    void running.stop().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (error) {
  console.error(`Could not start: ${(error as Error).message}`);
  process.exit(1);
}
