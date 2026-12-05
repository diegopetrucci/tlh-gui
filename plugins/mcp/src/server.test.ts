import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import plugin from "./server.js";

async function load() {
  const host = createFakePluginHost({
    pluginId: "bb--mcp",
    loopbackBaseUrl: "http://127.0.0.1:4000",
  });
  await plugin(host.bb);
  return { host };
}

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
});

function mcpRequest(headers: Record<string, string>): RequestInit {
  return {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: INITIALIZE,
  };
}

describe("MCP route", () => {
  it("answers a local caller and a gate caller holding an OAuth token for bb", async () => {
    const { host } = await load();
    const accepted: Record<string, string>[] = [
      {},
      { "x-bb-gate-auth": "oauth", "x-bb-gate-oauth-scope": "bb" },
    ];
    for (const headers of accepted) {
      const response = await host.harness.fetchHttp(
        "POST",
        "/mcp",
        mcpRequest(headers),
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('"name":"bb"');
    }
  });

  it("refuses web pages and gate callers that are not OAuth clients before any MCP handling", async () => {
    const { host } = await load();
    const refused: Record<string, string>[] = [
      { origin: "https://evil.example" },
      { "x-bb-gate-auth": "session" },
      { "x-bb-gate-auth": "machine" },
      { "x-bb-gate-auth": "oauth", "x-bb-gate-oauth-scope": "openid" },
    ];
    for (const headers of refused) {
      const response = await host.harness.fetchHttp(
        "POST",
        "/mcp",
        mcpRequest(headers),
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: "forbidden" });
    }
  });
});

describe("bb mcp", () => {
  it("prints only the local address", async () => {
    const { host } = await load();
    expect(
      JSON.parse((await host.harness.runCli(["status", "--json"])).stdout),
    ).toEqual({
      localUrl: "http://127.0.0.1:4000/api/v1/plugins/bb--mcp/http/mcp",
    });
  });
});
