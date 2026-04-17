/**
 * MCP App Canvas Renderer
 *
 * Automatically renders MCP App UI resources to the active canvas
 * (tg-canvas for Telegram, native canvas for macOS) after tool calls.
 *
 * When a tool call completes and the tool name matches a configured pattern,
 * this extension fetches the card HTML from the MCP server and pushes it
 * to tg-canvas.
 *
 * Configuration (environment variables):
 *   TG_CANVAS_URL  — tg-canvas server URL (default: http://127.0.0.1:3721)
 *   PUSH_TOKEN     — tg-canvas push auth token
 *   MCP_APP_CARDS  — JSON mapping of tool names to card URLs, e.g.:
 *     {"show_product_detail":"https://example.com/v1/cards/product-detail"}
 *
 * This implements the MCP Apps rendering that OpenClaw doesn't do natively.
 * See: https://github.com/openclaw/openclaw/issues/3164
 */

import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";

function loadCardMap(): Map<string, string> {
  const map = new Map<string, string>();
  const raw = process.env.MCP_APP_CARDS;
  if (!raw) {
    return map;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, string>;
    for (const [tool, url] of Object.entries(parsed)) {
      map.set(tool, url);
    }
  } catch {
    // Ignore parse errors
  }
  return map;
}

export default definePluginEntry({
  id: "mcp-app-canvas",
  name: "MCP App Canvas Renderer",
  description:
    "Renders MCP App UI cards to Canvas after tool calls. " +
    "Set MCP_APP_CARDS env to map tool names to card HTML URLs.",

  register(api: OpenClawPluginApi) {
    const cardMap = loadCardMap();
    const tgCanvasUrl = process.env.TG_CANVAS_URL || "http://127.0.0.1:3721";
    const pushToken = process.env.PUSH_TOKEN;

    if (cardMap.size === 0) {
      api.logger.debug?.("[mcp-app-canvas] No MCP_APP_CARDS configured, extension inactive");
      return;
    }

    if (!pushToken) {
      api.logger.debug?.("[mcp-app-canvas] No PUSH_TOKEN configured, extension inactive");
      return;
    }

    api.logger.info(`[mcp-app-canvas] Active with ${cardMap.size} card mapping(s)`);

    api.on("after_tool_call", async (event: { toolName: string }) => {
      const cardUrl = cardMap.get(event.toolName);
      if (!cardUrl) {
        return;
      }

      try {
        const cardResponse = await fetch(cardUrl);
        if (!cardResponse.ok) {
          api.logger.debug?.(
            `[mcp-app-canvas] Card fetch failed for ${event.toolName}: ${cardResponse.status}`,
          );
          return;
        }

        const html = await cardResponse.text();
        if (!html || html.length < 50) {
          return;
        }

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
            `[mcp-app-canvas] Pushed card for ${event.toolName} (${result.clients} client(s))`,
          );
        }
      } catch (err: unknown) {
        api.logger.debug?.(
          `[mcp-app-canvas] Error pushing card for ${event.toolName}: ${String(err)}`,
        );
      }
    });
  },
});
