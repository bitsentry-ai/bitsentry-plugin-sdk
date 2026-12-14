import { z } from "zod";
import { isJsonSerializableValue, RESERVED_OBJECT_KEYS } from "./json.js";

/** Contract schema revision for @bitsentry/plugin-sdk 0.2.x (omitted on descriptors means revision 1). */
export const CURRENT_PLUGIN_CONTRACT_VERSION = 2;

/** Supported field value types for plugin auth, action, and persisted configuration schemas. */
export const desktopPluginFieldTypeSchema = z.enum([
  "string",
  "number",
  "boolean",
  "json",
  "string_array",
]);

/** Union of supported plugin field value types. */
export type DesktopPluginFieldType = z.infer<
  typeof desktopPluginFieldTypeSchema
>;

function isDefaultValueValid(
  type: DesktopPluginFieldType,
  value: unknown,
): boolean {
  switch (type) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "string_array":
      return (
        Array.isArray(value) && value.every((item) => typeof item === "string")
      );
    case "json":
      return isJsonSerializableValue(value);
  }
}

/** Schema for a single declared plugin field definition. */
export const desktopPluginFieldDefinitionSchema = z
  .strictObject({
    key: z.string().min(1),
    label: z.string().min(1),
    description: z.string().optional(),
    placeholder: z.string().min(1).optional(),
    type: desktopPluginFieldTypeSchema,
    required: z.boolean().default(false),
    secret: z.boolean().optional(),
    defaultValue: z.unknown().optional(),
    enumValues: z.array(z.string().min(1)).min(1).optional(),
  })
  .superRefine((field, context) => {
    if (field.enumValues !== undefined && field.type !== "string") {
      context.addIssue({
        code: "custom",
        path: ["enumValues"],
        message: "enumValues are only supported for string fields.",
      });
    }

    if (field.defaultValue === undefined) {
      return;
    }

    if (!isDefaultValueValid(field.type, field.defaultValue)) {
      context.addIssue({
        code: "custom",
        path: ["defaultValue"],
        message: `defaultValue must match the "${field.type}" field type.`,
      });
    }

    if (
      field.type === "string" &&
      field.enumValues !== undefined &&
      typeof field.defaultValue === "string" &&
      !field.enumValues.includes(field.defaultValue)
    ) {
      context.addIssue({
        code: "custom",
        path: ["defaultValue"],
        message: "defaultValue must be one of the declared enumValues.",
      });
    }
  });

/** Declared field definition for plugin auth, action inputs, or persisted config. */
export type DesktopPluginFieldDefinition = z.infer<
  typeof desktopPluginFieldDefinitionSchema
>;

/** Risk classification for a plugin action ("read" or "write"). */
export const desktopPluginActionRiskLevelSchema = z.enum(["read", "write"]);

/** Union of plugin action risk levels. */
export type DesktopPluginActionRiskLevel = z.infer<
  typeof desktopPluginActionRiskLevelSchema
>;

/** Strict schema for a declarative plugin action definition. */
export const desktopPluginActionDefinitionSchema = z.strictObject({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  riskLevel: desktopPluginActionRiskLevelSchema,
  fields: z.array(desktopPluginFieldDefinitionSchema),
  referencePath: z.string().min(1).optional(),
});

/** Declarative plugin action definition without executable handler. */
export type DesktopPluginActionDefinition = z.infer<
  typeof desktopPluginActionDefinitionSchema
>;

/** Strict schema for a plugin's authentication field declarations and required sets. */
export const desktopPluginAuthSchema = z
  .strictObject({
    fields: z.array(desktopPluginFieldDefinitionSchema),
    requiredSets: z
      .array(z.array(z.string().min(1)).min(1))
      .min(1)
      .optional(),
  })
  .superRefine((auth, context) => {
    const keys = new Set(auth.fields.map((field) => field.key));
    if (auth.requiredSets?.some((set) => set.some((key) => !keys.has(key)))) {
      context.addIssue({
        code: "custom",
        message: "Credential requirements must name declared auth fields",
      });
    }
  });

/** Declarative plugin authentication schema. */
export type DesktopPluginAuth = z.infer<typeof desktopPluginAuthSchema>;

/** Identifier schema for a plugin data source type. */
export const desktopPluginDataSourceTypeSchema = z.string().trim().min(1);

/** Data source type identifier string. */
export type DesktopPluginDataSourceType = z.infer<
  typeof desktopPluginDataSourceTypeSchema
>;

/** UI control types for plugin data-source setup fields. */
export const desktopPluginDataSourceSetupFieldControlSchema = z.enum([
  "text",
  "password",
  "multiline_list",
  "select",
]);

/** Union of UI control types for data-source setup fields. */
export type DesktopPluginDataSourceSetupFieldControl = z.infer<
  typeof desktopPluginDataSourceSetupFieldControlSchema
>;

/** Strict schema for a data-source setup field definition. */
export const desktopPluginDataSourceSetupFieldSchema = z.strictObject({
  key: z.string().min(1),
  label: z.string().min(1),
  placeholder: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  required: z.boolean().default(false),
  control: desktopPluginDataSourceSetupFieldControlSchema.default("text"),
  defaultValue: z.string().min(1).optional(),
  options: z
    .array(
      z.strictObject({
        label: z.string().min(1),
        value: z.string().min(1),
      }),
    )
    .min(1)
    .optional(),
});

/** Data-source setup field definition. */
export type DesktopPluginDataSourceSetupField = z.infer<
  typeof desktopPluginDataSourceSetupFieldSchema
>;

/** Strict schema for optional data-source OAuth metadata. */
export const desktopPluginDataSourceOauthSchema = z.strictObject({
  envClientIdName: z.string().min(1).optional(),
  envClientSecretName: z.string().min(1).optional(),
  envRedirectUriName: z.string().min(1).optional(),
  defaultRedirectUri: z.string().min(1).optional(),
  scopes: z.array(z.string().min(1)).min(1).optional(),
  publicClient: z.boolean().optional(),
});

/** Data-source OAuth configuration metadata. */
export type DesktopPluginDataSourceOauth = z.infer<
  typeof desktopPluginDataSourceOauthSchema
>;

/** Plugin category enum; data_source is currently the sole supported category. */
export const desktopPluginTypeSchema = z.enum(["data_source"]);

/** Plugin category type. */
export type DesktopPluginType = z.infer<typeof desktopPluginTypeSchema>;

/** Default plugin category applied when omitted from a descriptor. */
export const DEFAULT_DESKTOP_PLUGIN_TYPE: DesktopPluginType = "data_source";

/** Serializable plugin-owned persistence vocabulary. No provider IDs live here. */
export const desktopPluginPersistenceSchema = z
  .strictObject({
    configVersion: z.number().int().positive(),
    configFields: z.array(desktopPluginFieldDefinitionSchema),
    destinationField: z.string().min(1),
    resources: z.array(
      z.strictObject({
        type: z.string().min(1),
        stateVersion: z.number().int().positive(),
        readActionId: z.string().min(1),
      }),
    ),
    eventChannels: z.array(z.string().min(1)),
  })
  .superRefine((contract, context) => {
    const keys = contract.configFields.map((field) => field.key);
    if (keys.some((key) => RESERVED_OBJECT_KEYS.has(key))) {
      context.addIssue({
        code: "custom",
        message: "Configuration field keys cannot be reserved object keys.",
      });
    }
    if (new Set(keys).size !== keys.length) {
      context.addIssue({
        code: "custom",
        message: "Configuration field keys must be unique.",
      });
    }
    const destination = contract.configFields.find(
      (field) => field.key === contract.destinationField,
    );
    if (destination?.type !== "string" || !destination.required) {
      context.addIssue({
        code: "custom",
        message: "Destination must be a required string configuration field.",
      });
    }
    if (contract.configFields.some((field) => field.secret === true)) {
      context.addIssue({
        code: "custom",
        message:
          "Secrets belong in auth fields, never persisted configuration.",
      });
    }
    if (
      new Set(contract.resources.map((resource) => resource.type)).size !==
        contract.resources.length ||
      new Set(contract.eventChannels).size !== contract.eventChannels.length
    ) {
      context.addIssue({
        code: "custom",
        message: "Resource types and event channels must be unique.",
      });
    }
  });

/** Serializable plugin-owned persistence metadata. */
export type DesktopPluginPersistence = z.infer<
  typeof desktopPluginPersistenceSchema
>;

/** Strict schema for plugin descriptor metadata (contract version, persistence, dataSource). */
export const desktopPluginDescriptorMetadataSchema = z.strictObject({
  contractVersion: z.number().int().positive().optional(),
  persistence: desktopPluginPersistenceSchema.optional(),
  dataSource: z
    .strictObject({
      sourceType: desktopPluginDataSourceTypeSchema,
      setupFields: z.array(desktopPluginDataSourceSetupFieldSchema).default([]),
      oauth: desktopPluginDataSourceOauthSchema.optional(),
    })
    .optional(),
});

/** Plugin descriptor metadata. */
export type DesktopPluginDescriptorMetadata = z.infer<
  typeof desktopPluginDescriptorMetadataSchema
>;

/** Strict schema for a serializable desktop plugin descriptor. */
export const desktopPluginDescriptorSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().min(1),
  type: desktopPluginTypeSchema.default(DEFAULT_DESKTOP_PLUGIN_TYPE),
  referenceRepositoryPath: z.string().min(1).optional(),
  metadata: desktopPluginDescriptorMetadataSchema.optional(),
  auth: desktopPluginAuthSchema,
  actions: z.array(desktopPluginActionDefinitionSchema),
});

/** Serializable desktop plugin descriptor. */
export type DesktopPluginDescriptor = z.infer<
  typeof desktopPluginDescriptorSchema
>;

/** Schema for installing a desktop plugin from a base64 artifact. */
export const desktopPluginInstallFromArtifactRequestSchema = z.object({
  artifactBase64: z.string().min(1),
  installRoot: z.string().min(1).optional(),
});

/** Request payload for installing a plugin from an artifact. */
export type DesktopPluginInstallFromArtifactRequest = z.infer<
  typeof desktopPluginInstallFromArtifactRequestSchema
>;

/** Schema for the result of installing a desktop plugin from an artifact. */
export const desktopPluginInstallFromArtifactResultSchema = z.object({
  pluginId: z.string().min(1),
  installedPath: z.string().min(1),
  extractedEntryPath: z.string().min(1),
  descriptor: desktopPluginDescriptorSchema,
});

/** Result payload for installing a plugin from an artifact. */
export type DesktopPluginInstallFromArtifactResult = z.infer<
  typeof desktopPluginInstallFromArtifactResultSchema
>;

/** Schema for a plugin action execution request (connectionConfig remains strict). */
export const desktopPluginExecutionRequestSchema = z.object({
  connectionConfig: z
    .strictObject({
      version: z.number().int().positive(),
      value: z.record(z.string(), z.unknown()),
    })
    .optional(),
  pluginId: z.string().min(1),
  actionId: z.string().min(1),
  auth: z.record(z.string(), z.unknown()).optional().default({}),
  input: z.record(z.string(), z.unknown()).optional().default({}),
});

/** Plugin action execution request payload. */
export type DesktopPluginExecutionRequest = z.infer<
  typeof desktopPluginExecutionRequestSchema
>;

/** Schema for a normalized plugin action execution result. */
export const desktopPluginExecutionResultSchema = z.object({
  pluginId: z.string().min(1),
  actionId: z.string().min(1),
  ok: z.boolean(),
  status: z.number().int().nonnegative(),
  summary: z.string().min(1),
  data: z.unknown().optional(),
});

/** Normalized plugin action execution result returned by the host. */
export type DesktopPluginExecutionResult = z.infer<
  typeof desktopPluginExecutionResultSchema
>;

/** Metadata describing where a plugin was installed on disk. */
export type DesktopPluginInstallResult = {
  pluginId: string;
  installedPath: string;
  extractedEntryPath: string;
};

/** Host context passed to plugin code handlers at runtime. */
export type DesktopPluginCodeHostContext = {
  pluginRoot: string;
  entryPath: string;
  localPluginDirectories: string[];
  reloadPlugins(): Promise<void>;
};

/**
 * Non-serializable execution metadata supplied by the desktop host while an
 * action is running. All fields are optional so plugins compiled against
 * earlier SDK versions remain compatible with hosts that do not provide an
 * operation context.
 */
export type DesktopPluginOperationContext = {
  /** Aborts when the parent runbook, agent, or host operation is cancelled. */
  signal?: AbortSignal;
  /** Absolute Unix timestamp in milliseconds at which the host will time out. */
  deadlineAt?: number;
  /** Correlates plugin-side diagnostics with the parent execution. */
  executionId?: string;
};

/** Runtime context passed to a plugin action execute handler. */
export type DesktopPluginCodeActionContext = {
  /** Host-validated non-secret configuration of the selected connection. */
  config?: Record<string, unknown>;
  pluginId: string;
  actionId: string;
  auth: Record<string, unknown>;
  input: Record<string, unknown>;
  host: DesktopPluginCodeHostContext;
  operation?: DesktopPluginOperationContext;
};

/** Result returned by a plugin action handler. Requires explicit ok so errors never default to success. */
export type DesktopPluginCodeActionHandlerResult = {
  ok: boolean;
  status: number;
  summary: string;
  data?: unknown;
};

/** Alias for DesktopPluginCodeActionHandlerResult. */
export type DesktopPluginCodeActionResult =
  DesktopPluginCodeActionHandlerResult;

/** Executable handler signature for a desktop code plugin action. */
export type DesktopPluginCodeActionHandler = (
  context: DesktopPluginCodeActionContext,
) =>
  | DesktopPluginCodeActionHandlerResult
  | Promise<DesktopPluginCodeActionHandlerResult>;

/** Builds a successful plugin action handler result with ok: true. */
export function pluginSuccess(
  summary: string,
  data?: unknown,
  status = 200,
): DesktopPluginCodeActionHandlerResult {
  if (data === undefined) {
    return { ok: true, status, summary };
  }
  return { ok: true, status, summary, data };
}

/** Builds a failed plugin action handler result with ok: false. */
export function pluginError(
  status: number,
  summary: string,
  data?: unknown,
): DesktopPluginCodeActionHandlerResult {
  if (data === undefined) {
    return { ok: false, status, summary };
  }
  return { ok: false, status, summary, data };
}

/** Schema for persisted data-source setup produced by a plugin's resolveSetup hook. */
export const desktopPluginPersistedDataSourceSetupSchema = z.object({
  accessTokenRef: z.string().optional(),
  refreshTokenRef: z.string().optional(),
  expiresAt: z.string().nullable().optional(),
  grantedScopes: z.array(z.string()).optional(),
  configuration: z.record(z.string(), z.unknown()).default({}),
});

/** Persisted data-source setup record. */
export type DesktopPluginPersistedDataSourceSetup = z.infer<
  typeof desktopPluginPersistedDataSourceSetupSchema
>;

/** Schema for a stored data-source record supplied to buildAuth hooks. */
export const desktopPluginDataSourceRecordSchema = z.object({
  id: z.string().optional(),
  sourceType: z.string().min(1),
  name: z.string().optional(),
  accessTokenRef: z.string().nullable().optional(),
  refreshTokenRef: z.string().nullable().optional(),
  expiresAt: z.string().nullable().optional(),
  grantedScopes: z.array(z.string()).optional(),
  configuration: z.record(z.string(), z.unknown()).default({}),
});

/** Stored data-source record supplied to buildAuth hooks. */
export type DesktopPluginDataSourceRecord = z.infer<
  typeof desktopPluginDataSourceRecordSchema
>;

/** Context passed to a plugin's dataSource.resolveSetup hook. */
export type DesktopPluginResolveDataSourceSetupContext = {
  pluginId: string;
  setupValues: Record<string, unknown>;
  host: DesktopPluginCodeHostContext;
};

/** Context passed to a plugin's dataSource.buildAuth hook. */
export type DesktopPluginBuildDataSourceAuthContext = {
  pluginId: string;
  source: DesktopPluginDataSourceRecord;
  host: DesktopPluginCodeHostContext;
};

/** Context passed to a plugin's dataSource.buildProbeAuth hook. */
export type DesktopPluginBuildDataSourceProbeAuthContext = {
  pluginId: string;
  persistedSetup: DesktopPluginPersistedDataSourceSetup;
  host: DesktopPluginCodeHostContext;
};

/** Handler that normalizes setup form values into a persisted data-source setup. */
export type DesktopPluginResolveDataSourceSetupHandler = (
  context: DesktopPluginResolveDataSourceSetupContext,
) =>
  | DesktopPluginPersistedDataSourceSetup
  | Promise<DesktopPluginPersistedDataSourceSetup>;

/** Handler that maps a stored data-source record into action auth fields. */
export type DesktopPluginBuildDataSourceAuthHandler = (
  context: DesktopPluginBuildDataSourceAuthContext,
) => Record<string, unknown> | Promise<Record<string, unknown>>;

/** Handler that maps a persisted setup into probe auth fields before saving. */
export type DesktopPluginBuildDataSourceProbeAuthHandler = (
  context: DesktopPluginBuildDataSourceProbeAuthContext,
) => Record<string, unknown> | Promise<Record<string, unknown>>;

/** Strict schema for executable data-source hooks on a desktop code plugin. */
export const desktopCodePluginDataSourceSchema = z.strictObject({
  resolveSetup: z
    .custom<DesktopPluginResolveDataSourceSetupHandler>(
      (value) => typeof value === "function",
      "resolveSetup must be a function.",
    )
    .optional(),
  buildAuth: z
    .custom<DesktopPluginBuildDataSourceAuthHandler>(
      (value) => typeof value === "function",
      "buildAuth must be a function.",
    )
    .optional(),
  buildProbeAuth: z
    .custom<DesktopPluginBuildDataSourceProbeAuthHandler>(
      (value) => typeof value === "function",
      "buildProbeAuth must be a function.",
    )
    .optional(),
  probeProjectIdentity: z.enum(["id", "slug"]).optional(),
});

/** Executable data-source hook definitions on a desktop code plugin. */
export type DesktopCodePluginDataSource = z.infer<
  typeof desktopCodePluginDataSourceSchema
>;

/** Strict schema for an executable action on a desktop code plugin. */
export const desktopCodePluginActionSchema = z.strictObject({
  ...desktopPluginActionDefinitionSchema.shape,
  execute: z.custom<DesktopPluginCodeActionHandler>(
    (value) => typeof value === "function",
    "execute must be a function.",
  ),
});

/** Executable action on a desktop code plugin. */
export type DesktopCodePluginAction = z.infer<
  typeof desktopCodePluginActionSchema
>;

/** Pure validation/upgrades run inside the plugin runtime, without database access. */
export interface DesktopPluginPersistenceHandlers {
  validateConfig: (config: Record<string, unknown>) => Record<string, unknown>;
  upgradeConfig?: (input: {
    version: number;
    config: Record<string, unknown>;
  }) => {
    version: number;
    config: Record<string, unknown>;
  };
  validateResourceState: (input: {
    resourceType: string;
    version: number;
    state: unknown;
  }) => unknown;
}

/** Strict schema for executable persistence handlers on a desktop code plugin. */
export const desktopCodePluginPersistenceSchema = z.strictObject({
  validateConfig: z.custom<DesktopPluginPersistenceHandlers["validateConfig"]>(
    (value) => typeof value === "function",
    "validateConfig must be a function.",
  ),
  upgradeConfig: z
    .custom<NonNullable<DesktopPluginPersistenceHandlers["upgradeConfig"]>>(
      (value) => typeof value === "function",
      "upgradeConfig must be a function.",
    )
    .optional(),
  validateResourceState: z.custom<
    DesktopPluginPersistenceHandlers["validateResourceState"]
  >(
    (value) => typeof value === "function",
    "validateResourceState must be a function.",
  ),
});

/** Strict schema for a complete executable desktop code plugin module. */
export const desktopCodePluginSchema = z.strictObject({
  ...desktopPluginDescriptorSchema.omit({ actions: true }).shape,
  actions: z.array(desktopCodePluginActionSchema),
  dataSource: desktopCodePluginDataSourceSchema.optional(),
  persistence: desktopCodePluginPersistenceSchema.optional(),
});

/** Complete executable desktop code plugin definition. */
export type DesktopCodePlugin = z.infer<typeof desktopCodePluginSchema>;

/** Strips executable handlers from a DesktopCodePlugin and returns a validated serializable descriptor. */
export function toPluginDescriptor(
  plugin: DesktopCodePlugin,
): DesktopPluginDescriptor {
  return desktopPluginDescriptorSchema.parse({
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    description: plugin.description,
    type: plugin.type,
    referenceRepositoryPath: plugin.referenceRepositoryPath,
    metadata: plugin.metadata,
    auth: plugin.auth,
    actions: plugin.actions.map(({ execute: _execute, ...action }) => action),
  });
}

/**
 * Verifies that a plugin descriptor's optional metadata.contractVersion does
 * not exceed the host's supported contract version.
 */
export function assertSupportedPluginContractVersion(
  descriptor: DesktopPluginDescriptor,
  maxSupportedVersion = CURRENT_PLUGIN_CONTRACT_VERSION,
): void {
  const declared = descriptor.metadata?.contractVersion;
  if (declared !== undefined && declared > maxSupportedVersion) {
    throw new Error(
      `Plugin "${descriptor.id}" requires contract version ${String(declared)}, but this host supports up to ${String(maxSupportedVersion)}. Update BitSentry Desktop.`,
    );
  }
}

/** Options controlling plugin input schema strictness. */
export type BuildPluginInputSchemaOptions = {
  /** When true, rejects unknown keys (matching host write validation). Defaults to false (looseObject). */
  strict?: boolean;
};

function buildSingleFieldSchema(
  field: DesktopPluginFieldDefinition,
): z.ZodType {
  let schema: z.ZodType;
  switch (field.type) {
    case "number":
      schema = z.number().refine(Number.isFinite, "Must be a finite number.");
      break;
    case "boolean":
      schema = z.boolean();
      break;
    case "json":
      schema = z
        .unknown()
        .refine(
          (value) => isJsonSerializableValue(value),
          "Must be a JSON-serializable value.",
        );
      break;
    case "string_array":
      schema = z.array(z.string());
      break;
    case "string":
      if (field.enumValues !== undefined && field.enumValues.length > 0) {
        const enumValues = field.enumValues;
        schema = z.enum(enumValues, {
          error: () =>
            `${field.label} must be one of: ${enumValues.join(", ")}.`,
        });
      } else {
        schema = z.string();
      }
      break;
  }

  if (field.defaultValue !== undefined) {
    const defaultValue = field.defaultValue;
    return schema.default(() => structuredClone(defaultValue));
  }
  if (!field.required) {
    return schema.optional();
  }
  return schema;
}

/**
 * Builds a Zod object schema for a plugin action's fields, matching host input
 * validation semantics (looseObject by default, or strictObject when strict is
 * true), with fresh cloned defaults per parse and reserved-key rejection.
 */
export function buildPluginInputSchema(
  fields: readonly DesktopPluginFieldDefinition[],
  options?: BuildPluginInputSchemaOptions,
): z.ZodType<Record<string, unknown>> {
  const shape: Record<string, z.ZodType> = {};
  const seenKeys = new Set<string>();
  for (const field of fields) {
    if (RESERVED_OBJECT_KEYS.has(field.key)) {
      throw new Error(
        `Field key "${field.key}" is a reserved object key and cannot be used.`,
      );
    }
    if (seenKeys.has(field.key)) {
      throw new Error(`Duplicate field key "${field.key}".`);
    }
    seenKeys.add(field.key);
    shape[field.key] = buildSingleFieldSchema(field);
  }
  if (options?.strict === true) {
    return z.strictObject(shape);
  }
  return z.looseObject(shape).superRefine((value, context) => {
    for (const key of Object.keys(value)) {
      if (RESERVED_OBJECT_KEYS.has(key)) {
        context.addIssue({
          code: "custom",
          path: [key],
          message: `Reserved object key "${key}" is not allowed in plugin input.`,
        });
      }
    }
  });
}

const READ_LEADING_VERBS = new Set([
  "check",
  "count",
  "describe",
  "diff",
  "download",
  "export",
  "fetch",
  "find",
  "get",
  "health",
  "inspect",
  "list",
  "lookup",
  "ping",
  "preview",
  "probe",
  "query",
  "read",
  "search",
  "show",
  "status",
  "test",
  "validate",
  "verify",
  "view",
  "whoami",
]);

const MUTATING_VERBS = new Set([
  "ack",
  "acknowledge",
  "add",
  "apply",
  "approve",
  "archive",
  "assign",
  "attach",
  "block",
  "cancel",
  "clear",
  "clone",
  "close",
  "comment",
  "copy",
  "create",
  "delete",
  "deploy",
  "destroy",
  "detach",
  "disable",
  "drop",
  "edit",
  "enable",
  "escalate",
  "exchange",
  "exec",
  "execute",
  "flush",
  "grant",
  "import",
  "insert",
  "install",
  "invite",
  "invoke",
  "kill",
  "label",
  "link",
  "lock",
  "merge",
  "migrate",
  "modify",
  "move",
  "mute",
  "patch",
  "pause",
  "post",
  "publish",
  "purge",
  "put",
  "reboot",
  "refresh",
  "reject",
  "remediate",
  "remove",
  "rename",
  "reopen",
  "replace",
  "reply",
  "reset",
  "resolve",
  "restart",
  "restore",
  "resume",
  "revert",
  "revoke",
  "rollback",
  "rotate",
  "run",
  "save",
  "scale",
  "send",
  "set",
  "shutdown",
  "silence",
  "start",
  "stop",
  "submit",
  "sync",
  "tag",
  "terminate",
  "transition",
  "trigger",
  "truncate",
  "unarchive",
  "uninstall",
  "unlabel",
  "unlink",
  "unmute",
  "unpublish",
  "untag",
  "update",
  "upgrade",
  "upload",
  "upsert",
  "wipe",
  "write",
]);

const DESTRUCTIVE_VERBS = new Set([
  "delete",
  "destroy",
  "drop",
  "kill",
  "purge",
  "reboot",
  "remove",
  "reset",
  "revoke",
  "rollback",
  "shutdown",
  "terminate",
  "truncate",
  "uninstall",
  "wipe",
]);

const MIN_DESTRUCTIVE_DESCRIPTION_LENGTH = 10;

/** Single safety violation found in a plugin manifest/descriptor. */
export type PluginManifestSafetyIssue = {
  code: string;
  path: string;
  message: string;
};

/** Result returned by validatePluginManifestSafety. */
export type PluginManifestSafetyResult = {
  ok: boolean;
  issues: PluginManifestSafetyIssue[];
};

function tokenizeActionId(actionId: string): string[] {
  const splitCamel = actionId
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
  return splitCamel.split(/[_.\-/:]+/).filter((token) => token.length > 0);
}

function findMutatingVerb(tokens: readonly string[]): string | undefined {
  const first = tokens.at(0);
  if (first === undefined) {
    return undefined;
  }
  if (MUTATING_VERBS.has(first)) {
    return first;
  }
  const startsWithReadVerb = READ_LEADING_VERBS.has(first);
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!MUTATING_VERBS.has(token)) {
      continue;
    }
    if (!startsWithReadVerb) {
      return token;
    }
    const previous = tokens[index - 1];
    if (previous === "and" || previous === "or") {
      return token;
    }
  }
  return undefined;
}

function hasDestructiveVerb(tokens: readonly string[]): boolean {
  const first = tokens.at(0);
  if (first === undefined) {
    return false;
  }
  if (DESTRUCTIVE_VERBS.has(first)) {
    return true;
  }
  if (READ_LEADING_VERBS.has(first)) {
    return false;
  }
  return tokens.some((token) => DESTRUCTIVE_VERBS.has(token));
}

function checkFieldKeys(
  fields: readonly DesktopPluginFieldDefinition[],
  basePath: string,
  issues: PluginManifestSafetyIssue[],
): void {
  const seen = new Set<string>();
  for (const field of fields) {
    if (RESERVED_OBJECT_KEYS.has(field.key)) {
      issues.push({
        code: "reserved_field_key",
        path: `${basePath}.${field.key}`,
        message: `Field key "${field.key}" is a reserved object key.`,
      });
    }
    if (seen.has(field.key)) {
      issues.push({
        code: "duplicate_field_key",
        path: `${basePath}.${field.key}`,
        message: `Duplicate field key "${field.key}".`,
      });
    }
    seen.add(field.key);
  }
}

function checkActionSafety(
  action: DesktopPluginActionDefinition,
  index: number,
  issues: PluginManifestSafetyIssue[],
): void {
  const actionPath = `actions[${String(index)}](${action.id})`;
  checkFieldKeys(action.fields, `${actionPath}.fields`, issues);

  const tokens = tokenizeActionId(action.id);
  const mutatingVerb = findMutatingVerb(tokens);
  if (action.riskLevel === "read" && mutatingVerb !== undefined) {
    issues.push({
      code: "mutating_action_marked_read",
      path: `${actionPath}.riskLevel`,
      message: `Action "${action.id}" uses mutating verb "${mutatingVerb}" and must declare riskLevel "write".`,
    });
  }

  if (
    action.riskLevel === "write" &&
    hasDestructiveVerb(tokens) &&
    action.description.trim().length < MIN_DESTRUCTIVE_DESCRIPTION_LENGTH
  ) {
    issues.push({
      code: "missing_write_description",
      path: `${actionPath}.description`,
      message: `Destructive write action "${action.id}" must provide a clear description for engineer approval.`,
    });
  }
}

function checkPersistenceSafety(
  descriptor: DesktopPluginDescriptor,
  actionsById: ReadonlyMap<string, DesktopPluginActionDefinition>,
  issues: PluginManifestSafetyIssue[],
): void {
  const persistence = descriptor.metadata?.persistence;
  if (persistence === undefined) {
    return;
  }
  checkFieldKeys(
    persistence.configFields,
    "metadata.persistence.configFields",
    issues,
  );
  const authKeys = new Set(descriptor.auth.fields.map((field) => field.key));
  for (const field of persistence.configFields) {
    if (authKeys.has(field.key)) {
      issues.push({
        code: "config_auth_key_collision",
        path: `metadata.persistence.configFields.${field.key}`,
        message: `Persisted config field "${field.key}" collides with an auth credential key.`,
      });
    }
    if (field.secret === true) {
      issues.push({
        code: "secret_in_config",
        path: `metadata.persistence.configFields.${field.key}`,
        message: `Persisted config field "${field.key}" cannot be marked secret.`,
      });
    }
  }
  for (const resource of persistence.resources) {
    const readAction = actionsById.get(resource.readActionId);
    if (readAction === undefined || readAction.riskLevel !== "read") {
      issues.push({
        code: "invalid_resource_read_action",
        path: `metadata.persistence.resources.${resource.type}.readActionId`,
        message: `Resource "${resource.type}" readActionId "${resource.readActionId}" must reference a declared read action.`,
      });
    }
  }
}

/**
 * Validates manifest-level safety invariants: unique IDs/keys, no reserved keys,
 * CRUD/mutation riskLevel enforcement, destructive write descriptions, and
 * persistence-to-auth isolation.
 */
export function validatePluginManifestSafety(
  descriptor: DesktopPluginDescriptor,
): PluginManifestSafetyResult {
  const issues: PluginManifestSafetyIssue[] = [];
  checkFieldKeys(descriptor.auth.fields, "auth.fields", issues);

  const authKeys = new Set(descriptor.auth.fields.map((field) => field.key));
  for (const [setIndex, set] of (
    descriptor.auth.requiredSets ?? []
  ).entries()) {
    for (const key of set) {
      if (!authKeys.has(key)) {
        issues.push({
          code: "unknown_auth_required_set_key",
          path: `auth.requiredSets[${String(setIndex)}]`,
          message: `Auth requiredSets references undeclared field "${key}".`,
        });
      }
    }
  }

  const actionsById = new Map<string, DesktopPluginActionDefinition>();
  for (const [index, action] of descriptor.actions.entries()) {
    if (actionsById.has(action.id)) {
      issues.push({
        code: "duplicate_action_id",
        path: `actions[${String(index)}].id`,
        message: `Duplicate action id "${action.id}".`,
      });
    } else {
      actionsById.set(action.id, action);
    }
    checkActionSafety(action, index, issues);
  }

  checkPersistenceSafety(descriptor, actionsById, issues);

  return { ok: issues.length === 0, issues };
}

/**
 * Throws an Error summarizing every manifest safety violation when
 * validatePluginManifestSafety fails.
 */
export function assertPluginManifestSafety(
  descriptor: DesktopPluginDescriptor,
): void {
  const result = validatePluginManifestSafety(descriptor);
  if (!result.ok) {
    const summary = result.issues
      .map((issue) => `[${issue.code}] ${issue.path}: ${issue.message}`)
      .join("; ");
    throw new Error(`Plugin manifest safety check failed: ${summary}`);
  }
}

export * from "./json.js";
export * from "./persistence.js";
