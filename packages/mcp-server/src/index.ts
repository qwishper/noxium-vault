#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { createServer } from './server.js';

const cfg = loadConfig();
const server = createServer(cfg);
await server.connect(new StdioServerTransport());
// stdout belongs to the MCP protocol: log to stderr only
console.error(`noxium-mcp ready · chain ${cfg.chainId} · vault ${cfg.vault ?? '(not set)'}`);
