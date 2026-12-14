import { describe, expect, it } from "vitest";
import {
  createJsonResponse,
  createStubFetch,
  createTestActionContext,
  createTestOperationContext,
  createTextResponse,
} from "./testing.js";

describe("@bitsentry/plugin-sdk/testing", () => {
  it("builds operation and action test contexts with sensible defaults", () => {
    const operation = createTestOperationContext({ timeoutMs: 5_000 });
    expect(operation.executionId).toBe("test-execution-1");
    expect(operation.deadlineAt).toBeGreaterThan(Date.now());

    const context = createTestActionContext({
      pluginId: "sentry",
      actionId: "list_issues",
      input: { limit: 10 },
    });
    expect(context.pluginId).toBe("sentry");
    expect(context.actionId).toBe("list_issues");
    expect(context.input).toEqual({ limit: 10 });
    expect(context.host.pluginRoot).toBe("/tmp/test-plugin");
  });

  it("creates JSON and text responses and records calls in createStubFetch", async () => {
    const jsonRes = createJsonResponse({ count: 3 }, 201);
    expect(jsonRes.status).toBe(201);
    expect(await jsonRes.json()).toEqual({ count: 3 });

    const textRes = createTextResponse("pong", 200);
    expect(await textRes.text()).toBe("pong");

    const stub = createStubFetch([{ status: 200, json: { ok: true } }]);
    const response = await stub("https://api.example.com/ping", {
      method: "POST",
      body: '{"ping":true}',
    });
    expect(response.status).toBe(200);
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.method).toBe("POST");
    expect(stub.calls[0]?.body).toBe('{"ping":true}');
  });

  it("honors AbortSignal during stubbed delays", async () => {
    const stub = createStubFetch([{ delayMs: 5_000, json: { late: true } }]);
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort(new DOMException("aborted", "AbortError"));
    }, 15);

    await expect(
      stub("https://api.example.com/slow", { signal: controller.signal }),
    ).rejects.toThrow("aborted");
  });
});
