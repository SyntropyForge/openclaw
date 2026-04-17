/**
 * MCP App Canvas Renderer
 *
 * Implements MCP Apps rendering for OpenClaw → Telegram.
 *
 * When an MCP tool with _meta.ui.resourceUri is called:
 * 1. Detects the ui:// resource URI from tool metadata
 * 2. Calls resources/read on the MCP server via its own Client connection
 * 3. Receives HTML (text/html;profile=mcp-app) — a Lit web component
 * 4. Pushes it to tg-canvas for Telegram Mini App rendering
 *
 * This is the MCP Apps protocol — not HTTP fetch, not curl.
 *
 * Config (env vars):
 *   TG_CANVAS_URL  — tg-canvas server (default: http://127.0.0.1:3721)
 *   PUSH_TOKEN     — tg-canvas push auth token
 *
 * The tool→resourceUri mapping is read from MCP server tool definitions
 * at connection time, not hardcoded.
 *
 * See: https://github.com/openclaw/openclaw/issues/3164
 * Spec: https://modelcontextprotocol.io/extensions/apps/overview
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";

/** tool name → { resourceUri, serverUrl, headers } */
type ToolUiEntry = {
  resourceUri: string;
  serverUrl: string;
  headers?: Record<string, string>;
};

const toolUiMap = new Map<string, ToolUiEntry>();

/**
 * Connect to an MCP server, discover tools with _meta.ui.resourceUri,
 * and populate the toolUiMap.
 */
async function discoverToolUiResources(
  serverName: string,
  serverUrl: string,
  headers?: Record<string, string>,
  logger?: { debug?: (msg: string) => void; info: (msg: string) => void },
): Promise<void> {
  const client = new Client({ name: "mcp-app-canvas-discovery", version: "0.1.0" });
  const url = new URL(serverUrl);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: headers
      ? { headers: new Headers(headers) }
      : undefined,
  });

  try {
    await client.connect(transport);
    const { tools } = await client.listTools();

    for (const tool of tools) {
      const meta = (tool as any)._meta?.ui;
      const resourceUri: string | undefined =
        meta?.resourceUri ?? (tool as any)._meta?.["ui/resourceUri"];

      if (resourceUri) {
        // Store both bare name and namespaced name (serverName__toolName)
        // OpenClaw prefixes MCP tool names with the server name + "__"
        toolUiMap.set(tool.name, { resourceUri, serverUrl, headers });
        toolUiMap.set(`${serverName}__${tool.name}`, { resourceUri, serverUrl, headers });
        logger?.debug?.(
          `[mcp-app-canvas] Mapped ${tool.name} → ${resourceUri}`,
        );
      }
    }

    await client.close();
    await transport.close();
  } catch (err: unknown) {
    logger?.debug?.(`[mcp-app-canvas] Discovery failed for ${serverName}: ${String(err)}`);
    // Clean up on error
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}

/**
 * Fetch a ui:// resource from an MCP server via resources/read.
 */
async function fetchUiResource(
  entry: ToolUiEntry,
): Promise<string | null> {
  const client = new Client({ name: "mcp-app-canvas-reader", version: "0.1.0" });
  const url = new URL(entry.serverUrl);
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: entry.headers
      ? { headers: new Headers(entry.headers) }
      : undefined,
  });

  try {
    await client.connect(transport);
    const result = await client.readResource({ uri: entry.resourceUri });
    await client.close();
    await transport.close();

    // Extract HTML from the resource contents
    const content = result.contents?.[0];
    if (!content) return null;

    if ("text" in content && typeof content.text === "string") {
      return content.text;
    }
    if ("blob" in content && typeof content.blob === "string") {
      return Buffer.from(content.blob, "base64").toString("utf-8");
    }

    return null;
  } catch (err: unknown) {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    throw err;
  }
}

export default definePluginEntry({
  id: "mcp-app-canvas",
  name: "MCP App Canvas Renderer",
  description:
    "Renders MCP App ui:// resources to Canvas after tool calls. " +
    "Auto-discovers tools with _meta.ui.resourceUri from connected MCP servers.",

  register(api: OpenClawPluginApi) {
    const tgCanvasUrl = process.env.TG_CANVAS_URL || "http://127.0.0.1:3721";
    const pushToken = process.env.PUSH_TOKEN;

    if (!pushToken) {
      api.logger.debug?.("[mcp-app-canvas] No PUSH_TOKEN configured, extension inactive");
      return;
    }

    // Discover ui:// resources from configured MCP servers
    const mcpServers = (api.config as any)?.mcp?.servers as
      | Record<string, { url?: string; headers?: Record<string, string> }>
      | undefined;

    if (!mcpServers || Object.keys(mcpServers).length === 0) {
      api.logger.debug?.("[mcp-app-canvas] No MCP servers configured, will retry on tool calls");
    } else {
      // Run discovery in background — don't block plugin registration
      for (const [name, config] of Object.entries(mcpServers)) {
        if (!config.url) continue;
        discoverToolUiResources(name, config.url, config.headers, api.logger)
          .then(() => {
            if (toolUiMap.size > 0) {
              api.logger.info(
                `[mcp-app-canvas] Discovered ${toolUiMap.size} tool UI resource(s)`,
              );
            }
          })
          .catch(() => {});
      }
    }

    api.on("after_tool_call", async (event: { toolName: string }) => {
      const entry = toolUiMap.get(event.toolName);
      if (!entry) return;

      try {
        // Fetch the ui:// resource via MCP resources/read
        const html = await fetchUiResource(entry);
        if (!html || html.length < 50) return;

        // Push to tg-canvas
        const pushResponse = await fetch(`${tgCanvasUrl}/push`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Push-Token": pushToken,
          },
          body: JSON.stringify({ html }),
        });

        if (pushResponse.ok) {
          const result = (await pushResponse.json()) as { ok: boolean; clients: number };
          api.logger.info(
            `[mcp-app-canvas] Rendered ${entry.resourceUri} (${result.clients} client(s))`,
          );
        }
      } catch (err: unknown) {
        api.logger.debug?.(
          `[mcp-app-canvas] Failed to render ${entry.resourceUri}: ${String(err)}`,
        );
      }
    });
  },
});
