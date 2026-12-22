import { describe, expect, it } from "vitest";
import {
  assertPluginManifestSafety,
  assertSupportedPluginContractVersion,
  buildPluginInputSchema,
  CURRENT_PLUGIN_CONTRACT_VERSION,
  type DesktopPluginCodeActionHandler,
  type DesktopPluginCodeActionResult,
  desktopCodePluginSchema,
  desktopPluginDescriptorSchema,
  desktopPluginFieldDefinitionSchema,
  isJsonSerializableValue,
  pluginError,
  pluginSuccess,
  toPluginDescriptor,
  validateJsonValue,
  validatePluginManifestSafety,
} from "./index.js";

describe("@bitsentry/plugin-sdk contracts", () => {
  it("validates a desktop plugin descriptor and defaults type to data_source", () => {
    const descriptor = desktopPluginDescriptorSchema.parse({
      id: "example",
      name: "Example",
      version: "0.2.0",
      description: "Example plugin.",
      metadata: {
        contractVersion: CURRENT_PLUGIN_CONTRACT_VERSION,
      },
      auth: {
        fields: [],
      },
      actions: [
        {
          id: "ping",
          title: "Ping",
          description: "Return a test response.",
          riskLevel: "read",
          fields: [],
        },
      ],
    });

    expect(descriptor.type).toBe("data_source");
    expect(descriptor.metadata?.contractVersion).toBe(
      CURRENT_PLUGIN_CONTRACT_VERSION,
    );
  });

  it("keeps legacy descriptors without contractVersion valid", () => {
    const descriptor = desktopPluginDescriptorSchema.parse({
      id: "legacy",
      name: "Legacy",
      version: "0.1.0",
      description: "Legacy descriptor.",
      auth: { fields: [] },
      actions: [],
    });

    expect(descriptor.metadata).toBeUndefined();
  });

  it("rejects unknown or misspelled keys on strict descriptor and plugin schemas", () => {
    expect(() =>
      desktopPluginDescriptorSchema.parse({
        id: "example",
        name: "Example",
        version: "0.2.0",
        description: "Example plugin.",
        typoField: true,
        auth: { fields: [] },
        actions: [],
      }),
    ).toThrow();

    expect(() =>
      desktopPluginDescriptorSchema.parse({
        id: "example",
        name: "Example",
        version: "0.2.0",
        description: "Example plugin.",
        metadata: { contractVersoin: 2 },
        auth: { fields: [] },
        actions: [],
      }),
    ).toThrow();

    expect(() =>
      desktopPluginFieldDefinitionSchema.parse({
        key: "limit",
        label: "Limit",
        type: "number",
        requried: true,
      }),
    ).toThrow();
  });

  it("validates a code plugin action handler and strips handlers with toPluginDescriptor", () => {
    const plugin = desktopCodePluginSchema.parse({
      id: "example",
      name: "Example",
      version: "0.2.0",
      description: "Example plugin.",
      auth: {
        fields: [],
      },
      actions: [
        {
          id: "ping",
          title: "Ping",
          description: "Return a test response.",
          riskLevel: "read",
          fields: [],
          execute: () => pluginSuccess("Plugin executed successfully."),
        },
      ],
    });

    const descriptor = toPluginDescriptor(plugin);
    expect(descriptor.actions[0]?.id).toBe("ping");
    expect(descriptor.actions[0]).not.toHaveProperty("execute");
  });

  it("builds explicit ok results via pluginSuccess and pluginError", () => {
    const okResult: DesktopPluginCodeActionResult = pluginSuccess(
      "Created item",
      { id: "1" },
      201,
    );
    expect(okResult).toEqual({
      ok: true,
      status: 201,
      summary: "Created item",
      data: { id: "1" },
    });

    const okNoData = pluginSuccess("Done");
    expect(okNoData).toEqual({ ok: true, status: 200, summary: "Done" });
    expect(okNoData).not.toHaveProperty("data");

    const errResult = pluginError(404, "Not found", { id: "missing" });
    expect(errResult).toEqual({
      ok: false,
      status: 404,
      summary: "Not found",
      data: { id: "missing" },
    });

    const errNoData = pluginError(502, "Bad gateway");
    expect(errNoData).toEqual({
      ok: false,
      status: 502,
      summary: "Bad gateway",
    });
    expect(errNoData).not.toHaveProperty("data");
  });

  it("keeps operation and config metadata optional on action contexts", () => {
    const handler: DesktopPluginCodeActionHandler = (context) => {
      const aborted = context.operation?.signal?.aborted === true;
      if (aborted) {
        return pluginError(499, context.operation?.executionId ?? "cancelled");
      }
      return pluginSuccess(
        context.operation?.executionId ?? "no execution context",
        { hasConfig: context.config !== undefined },
      );
    };

    expect(
      handler({
        pluginId: "example",
        actionId: "ping",
        auth: {},
        input: {},
        host: {
          pluginRoot: "/tmp/example",
          entryPath: "/tmp/example/plugin.js",
          localPluginDirectories: [],
          reloadPlugins: () => Promise.resolve(),
        },
      }),
    ).toEqual({
      ok: true,
      status: 200,
      summary: "no execution context",
      data: { hasConfig: false },
    });
  });

  it("validates JSON serializability with cycle and prototype safety", () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(isJsonSerializableValue(cyclic)).toBe(false);
    expect(validateJsonValue(cyclic).ok).toBe(false);

    const shared = { ok: true };
    expect(isJsonSerializableValue({ left: shared, right: shared })).toBe(true);

    const polluted: Record<string, unknown> = {};
    Object.defineProperty(polluted, "__proto__", {
      value: { admin: true },
      enumerable: true,
    });
    expect(isJsonSerializableValue(polluted)).toBe(false);
    expect(isJsonSerializableValue({ constructor: "x" })).toBe(false);
    expect(isJsonSerializableValue(new Date())).toBe(false);
    expect(isJsonSerializableValue(Number.NaN)).toBe(false);
    expect(isJsonSerializableValue(Number.POSITIVE_INFINITY)).toBe(false);
    expect(
      isJsonSerializableValue(
        { token: "secret" },
        { forbiddenKeys: new Set(["token"]) },
      ),
    ).toBe(false);

    const nullProtoParent = { toJSON: () => ({ evil: 1 }) };
    Object.setPrototypeOf(nullProtoParent, null);
    const forgedNullProto: unknown = Object.create(nullProtoParent);
    expect(isJsonSerializableValue(forgedNullProto)).toBe(false);

    const mutatingGetter: Record<string, unknown> = {
      get a() {
        delete mutatingGetter.b;
        return 1;
      },
      b: 2,
    };
    Object.defineProperty(mutatingGetter, "__proto__", {
      value: { admin: true },
      enumerable: true,
    });
    expect(validateJsonValue(mutatingGetter)).toEqual({
      ok: false,
      reason: 'Reserved object key "__proto__" is not allowed.',
    });

    const sparse: unknown[] = [];
    sparse[1] = 1;
    expect(isJsonSerializableValue(sparse)).toBe(false);

    const growing: unknown[] = [];
    Object.defineProperty(growing, 0, {
      get() {
        growing.push(Number.NaN);
        return 1;
      },
      enumerable: true,
    });
    expect(isJsonSerializableValue(growing)).toBe(false);

    const shrinking: unknown[] = [0, 1];
    Object.defineProperty(shrinking, 0, {
      get() {
        shrinking.length = 1;
        return 1;
      },
      enumerable: true,
    });
    expect(isJsonSerializableValue(shrinking)).toBe(true);

    expect(validateJsonValue({ a: 1 }, { maxDepth: Number.NaN }).ok).toBe(
      false,
    );

    let dag: unknown = { leaf: 1 };
    for (let level = 0; level < 30; level += 1) {
      dag = [dag, dag];
    }
    expect(isJsonSerializableValue(dag)).toBe(true);
  });

  it("checks supported contractVersion and clones mutable input schema defaults per parse", () => {
    const futureDescriptor = desktopPluginDescriptorSchema.parse({
      id: "future",
      name: "Future",
      version: "1.0.0",
      description: "Future plugin.",
      metadata: { contractVersion: CURRENT_PLUGIN_CONTRACT_VERSION + 1 },
      auth: { fields: [] },
      actions: [],
    });
    expect(() => {
      assertSupportedPluginContractVersion(futureDescriptor);
    }).toThrow("Update BitSentry Desktop");

    const schema = buildPluginInputSchema([
      desktopPluginFieldDefinitionSchema.parse({
        key: "cfg",
        label: "Config",
        type: "json",
        defaultValue: { items: [] },
      }),
    ]);
    const first = schema.parse({});
    const cfg = first.cfg;
    if (
      typeof cfg === "object" &&
      cfg !== null &&
      "items" in cfg &&
      Array.isArray(cfg.items)
    ) {
      cfg.items.push("mutated");
    }
    expect(schema.parse({})).toEqual({ cfg: { items: [] } });
    expect(() => schema.parse({ constructor: { x: 1 } })).toThrow(
      "is not allowed in plugin input.",
    );
  });

  it("builds input schemas matching host loose and strict semantics", () => {
    const fields = [
      desktopPluginFieldDefinitionSchema.parse({
        key: "state",
        label: "State",
        type: "string",
        enumValues: ["open", "closed"],
        defaultValue: "open",
      }),
      desktopPluginFieldDefinitionSchema.parse({
        key: "limit",
        label: "Limit",
        type: "number",
        required: true,
      }),
      desktopPluginFieldDefinitionSchema.parse({
        key: "tags",
        label: "Tags",
        type: "string_array",
      }),
      desktopPluginFieldDefinitionSchema.parse({
        key: "payload",
        label: "Payload",
        type: "json",
      }),
    ];

    const loose = buildPluginInputSchema(fields);
    expect(loose.parse({ limit: 10, extra: "kept" })).toEqual({
      state: "open",
      limit: 10,
      extra: "kept",
    });

    const strict = buildPluginInputSchema(fields, { strict: true });
    expect(() => strict.parse({ limit: 10, extra: "rejected" })).toThrow();
    expect(() => strict.parse({ limit: 10, state: "invalid" })).toThrow(
      "State must be one of: open, closed.",
    );
    expect(() => strict.parse({ limit: 10, payload: new Date() })).toThrow();
  });

  it("enforces manifest safety invariants for CRUD mutations and destructive actions", () => {
    const safeDescriptor = desktopPluginDescriptorSchema.parse({
      id: "safe",
      name: "Safe",
      version: "0.2.0",
      description: "Safe plugin.",
      auth: {
        fields: [
          { key: "token", label: "Token", type: "string", secret: true },
        ],
      },
      actions: [
        {
          id: "list_deleted_items",
          title: "List deleted items",
          description: "List archived or deleted items.",
          riskLevel: "read",
          fields: [],
        },
        {
          id: "delete_item",
          title: "Delete item",
          description: "Permanently delete the specified item by ID.",
          riskLevel: "write",
          fields: [{ key: "id", label: "ID", type: "string", required: true }],
        },
      ],
    });

    expect(validatePluginManifestSafety(safeDescriptor)).toEqual({
      ok: true,
      issues: [],
    });
    expect(() => {
      assertPluginManifestSafety(safeDescriptor);
    }).not.toThrow();

    const unsafeDescriptor = desktopPluginDescriptorSchema.parse({
      id: "unsafe",
      name: "Unsafe",
      version: "0.2.0",
      description: "Unsafe plugin.",
      auth: {
        fields: [
          { key: "token", label: "Token", type: "string", secret: true },
          { key: "token", label: "Dup", type: "string", secret: true },
        ],
      },
      actions: [
        {
          id: "create_issue",
          title: "Create issue",
          description: "Create a new issue.",
          riskLevel: "read",
          fields: [],
        },
        {
          id: "delete_issue",
          title: "Delete",
          description: "Delete.",
          riskLevel: "write",
          fields: [],
        },
        {
          id: "bulkDelete",
          title: "Bulk delete",
          description: "Delete many records at once.",
          riskLevel: "read",
          fields: [],
        },
        {
          id: "getOrCreate",
          title: "Get or create",
          description: "Look up or create a record.",
          riskLevel: "read",
          fields: [],
        },
        {
          id: "documents.delete",
          title: "Delete document",
          description: "Delete a document by identifier.",
          riskLevel: "read",
          fields: [],
        },
        {
          id: "reboot_host",
          title: "Reboot host",
          description: "Reboot.",
          riskLevel: "read",
          fields: [],
        },
      ],
    });

    const result = validatePluginManifestSafety(unsafeDescriptor);
    expect(result.ok).toBe(false);
    const codes = result.issues.map((issue) => issue.code);
    expect(codes).toContain("duplicate_field_key");
    expect(codes).toContain("mutating_action_marked_read");
    expect(codes).toContain("missing_write_description");
    const flaggedReadIds = result.issues
      .filter((issue) => issue.code === "mutating_action_marked_read")
      .map((issue) => issue.path);
    expect(flaggedReadIds.some((p) => p.includes("bulkDelete"))).toBe(true);
    expect(flaggedReadIds.some((p) => p.includes("getOrCreate"))).toBe(true);
    expect(flaggedReadIds.some((p) => p.includes("documents.delete"))).toBe(
      true,
    );
    expect(flaggedReadIds.some((p) => p.includes("reboot_host"))).toBe(true);
    expect(() => {
      assertPluginManifestSafety(unsafeDescriptor);
    }).toThrow("Plugin manifest safety check failed");
  });
});
