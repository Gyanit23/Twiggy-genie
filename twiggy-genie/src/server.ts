import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const app = createApp(config);
await app.listen();
console.log(`Twiggy Genie:  http://localhost:${config.port}`);
console.log(`MCP endpoint:  http://localhost:${config.port}/mcp`);
console.log(`Agent mode:    ${config.llm.apiKey ? `LLM (${config.llm.model})` : "offline rules (set LLM_API_KEY to use a model)"}`);

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => void app.close().then(() => process.exit(0)));
