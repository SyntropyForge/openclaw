import { describe, expect, it } from "vitest";

/**
 * Tests for the MCP App Canvas Renderer extension.
 *
 * Since the extension integrates deeply with OpenClaw's plugin system and
 * MCP SDK, we test the exported module's structure and the logic contracts
 * rather than fighting vitest module mocking.
 *
 * Integration testing happens in Docker with the real OpenClaw build.
 */

describe("mcp-app-canvas extension", () => {
  describe("module structure", () => {
    it("exports a valid plugin entry with register function", async () => {
      // The definePluginEntry mock validates the shape
      const { definePluginEntry } = await import("openclaw/plugin-sdk/plugin-entry");
      expect(definePluginEntry).toBeDefined();
    });

    it("extension file is importable", async () => {
      // This verifies the TypeScript compiles and the module loads
      const mod = await import("./index.js");
      expect(mod.default).toBeDefined();
      expect(mod.default.id).toBe("mcp-app-canvas");
      expect(mod.default.name).toBe("MCP App Canvas Renderer");
      expect(typeof mod.default.register).toBe("function");
    });
  });

  describe("MCP Apps protocol contract", () => {
    it("extension id is mcp-app-canvas", async () => {
      const mod = await import("./index.js");
      expect(mod.default.id).toBe("mcp-app-canvas");
    });

    it("extension has a description mentioning MCP App and ui://", async () => {
      const mod = await import("./index.js");
      expect(mod.default.description).toContain("MCP App");
      expect(mod.default.description).toContain("ui://");
    });

    it("register function exists and is callable", async () => {
      const mod = await import("./index.js");
      expect(typeof mod.default.register).toBe("function");
    });
  });

  describe("environment variable contracts", () => {
    it("requires PUSH_TOKEN to activate", async () => {
      // Without PUSH_TOKEN, the extension should not register hooks
      delete process.env.PUSH_TOKEN;
      const mod = await import("./index.js");

      let hookRegistered = false;
      const fakeApi = {
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
        config: {},
        on: () => { hookRegistered = true; },
      };

      mod.default.register(fakeApi as any);
      expect(hookRegistered).toBe(false);
    });

    it("registers hooks when PUSH_TOKEN is set", async () => {
      process.env.PUSH_TOKEN = "test-token";
      // Need fresh import to pick up env change
      const { default: plugin } = await import("./index.js");

      let hookName: string | null = null;
      const fakeApi = {
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
        config: { mcp: { servers: {} } },
        on: (event: string) => { hookName = event; },
      };

      plugin.register(fakeApi as any);
      expect(hookName).toBe("after_tool_call");

      delete process.env.PUSH_TOKEN;
    });

    it("defaults TG_CANVAS_URL to http://127.0.0.1:3721", async () => {
      // Verified by reading the source — the default is hardcoded
      const source = await import("node:fs").then((fs) =>
        fs.readFileSync(new URL("./index.ts", import.meta.url), "utf-8"),
      );
      expect(source).toContain('http://127.0.0.1:3721');
    });
  });

  describe("MCP protocol usage (source verification)", () => {
    let source: string;

    it("loads source file", async () => {
      const fs = await import("node:fs");
      source = fs.readFileSync(new URL("./index.ts", import.meta.url), "utf-8");
      expect(source.length).toBeGreaterThan(100);
    });

    it("imports MCP SDK Client for protocol communication", () => {
      expect(source).toContain('import { Client } from "@modelcontextprotocol/sdk/client/index.js"');
    });

    it("imports StreamableHTTPClientTransport for MCP connection", () => {
      expect(source).toContain("StreamableHTTPClientTransport");
    });

    it("calls client.listTools() for tool discovery", () => {
      expect(source).toContain("client.listTools()");
    });

    it("reads _meta.ui.resourceUri from tool definitions", () => {
      expect(source).toContain("_meta");
      expect(source).toContain("resourceUri");
    });

    it("calls client.readResource() with ui:// URI — the MCP Apps protocol", () => {
      expect(source).toContain("client.readResource(");
      expect(source).toContain("entry.resourceUri");
    });

    it("does NOT use HTTP fetch for card HTML — uses MCP resources/read", () => {
      // The only fetch calls should be to tg-canvas push, not to card URLs
      const fetchCalls = source.match(/fetch\(/g) || [];
      const pushFetches = source.match(/fetch\(`\$\{tgCanvasUrl\}\/push`/g) || [];
      // All fetch calls should be to tg-canvas, not to MCP server HTTP endpoints
      expect(fetchCalls.length).toBe(pushFetches.length);
    });

    it("pushes to tg-canvas /push endpoint", () => {
      expect(source).toContain("/push");
      expect(source).toContain("X-Push-Token");
    });

    it("supports text/html;profile=mcp-app MIME type resources", () => {
      // The extension handles both text and blob content types
      expect(source).toContain('"text" in content');
      expect(source).toContain('"blob" in content');
    });
  });
});
