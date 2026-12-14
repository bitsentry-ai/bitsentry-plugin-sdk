import { describe, expect, it } from "vitest";
import {
  createDataSourceAuthBuilders,
  CURRENT_PLUGIN_CONTRACT_VERSION,
  pluginError,
  pluginField,
  pluginSuccess,
  RESERVED_OBJECT_KEYS,
} from "./runtime.js";

describe("@bitsentry/plugin-sdk/runtime", () => {
  it("builds success and error handler results with explicit ok", () => {
    expect(CURRENT_PLUGIN_CONTRACT_VERSION).toBe(2);
    expect(RESERVED_OBJECT_KEYS.has("__proto__")).toBe(true);
    expect(pluginSuccess("ok")).toEqual({
      ok: true,
      status: 200,
      summary: "ok",
    });
    expect(pluginSuccess("created", { id: 1 }, 201)).toEqual({
      ok: true,
      status: 201,
      summary: "created",
      data: { id: 1 },
    });
    expect(pluginError(404, "missing")).toEqual({
      ok: false,
      status: 404,
      summary: "missing",
    });
    expect(pluginError(400, "bad", { field: "id" })).toEqual({
      ok: false,
      status: 400,
      summary: "bad",
      data: { field: "id" },
    });
  });

  it("builds plugin field definitions with defaults and optional attributes", () => {
    expect(pluginField("orgSlug", "Organization")).toEqual({
      key: "orgSlug",
      label: "Organization",
      type: "string",
      required: false,
    });
    expect(
      pluginField("limit", "Limit", {
        type: "number",
        required: true,
        description: "Max items",
        placeholder: "50",
        defaultValue: 50,
      }),
    ).toEqual({
      key: "limit",
      label: "Limit",
      type: "number",
      required: true,
      description: "Max items",
      placeholder: "50",
      defaultValue: 50,
    });
    expect(
      pluginField("mode", "Mode", {
        secret: false,
        enumValues: ["a", "b"],
      }),
    ).toEqual({
      key: "mode",
      label: "Mode",
      type: "string",
      required: false,
      secret: false,
      enumValues: ["a", "b"],
    });
  });

  it("creates buildAuth and buildProbeAuth from one shared mapper", () => {
    const builders = createDataSourceAuthBuilders((tokenRef, config) => ({
      token: tokenRef,
      config,
    }));
    const host = {
      pluginRoot: "/tmp",
      entryPath: "/tmp/index.js",
      localPluginDirectories: [],
      reloadPlugins: () => Promise.resolve(),
    };
    expect(
      builders.buildAuth({
        pluginId: "demo",
        host,
        source: {
          sourceType: "demo",
          accessTokenRef: "tok-1",
          configuration: { org: "acme" },
        },
      }),
    ).toEqual({ token: "tok-1", config: { org: "acme" } });
    expect(
      builders.buildProbeAuth({
        pluginId: "demo",
        host,
        persistedSetup: {
          accessTokenRef: "tok-2",
          configuration: { org: "beta" },
        },
      }),
    ).toEqual({ token: "tok-2", config: { org: "beta" } });
  });
});
