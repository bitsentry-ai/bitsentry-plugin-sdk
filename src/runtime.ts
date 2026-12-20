import type {
  DesktopPluginBuildDataSourceAuthContext,
  DesktopPluginBuildDataSourceProbeAuthContext,
  DesktopPluginCodeActionHandlerResult,
  DesktopPluginFieldDefinition,
  DesktopPluginFieldType,
} from "./index.js";
export { RESERVED_OBJECT_KEYS } from "./json.js";

/** Contract schema revision for @bitsentry/plugin-sdk 0.2.x and 0.3.x (omitted on descriptors means revision 1). */
export const CURRENT_PLUGIN_CONTRACT_VERSION = 2;

function actionResult(
  ok: boolean,
  status: number,
  summary: string,
  data: unknown,
): DesktopPluginCodeActionHandlerResult {
  if (data === undefined) {
    return { ok, status, summary };
  }
  return { ok, status, summary, data };
}

/** Builds a successful plugin action handler result with ok: true. */
export function pluginSuccess(
  summary: string,
  data?: unknown,
  status = 200,
): DesktopPluginCodeActionHandlerResult {
  return actionResult(true, status, summary, data);
}

/** Builds a failed plugin action handler result with ok: false. */
export function pluginError(
  status: number,
  summary: string,
  data?: unknown,
): DesktopPluginCodeActionHandlerResult {
  return actionResult(false, status, summary, data);
}

/** Optional properties for pluginField beyond key and label. */
export type PluginFieldOptions = {
  type?: DesktopPluginFieldType;
  required?: boolean;
  description?: string;
  placeholder?: string;
  secret?: boolean;
  defaultValue?: unknown;
  enumValues?: string[];
};

/** Builds a DesktopPluginFieldDefinition with defaults type: "string" and required: false. */
export function pluginField(
  key: string,
  label: string,
  options?: PluginFieldOptions,
): DesktopPluginFieldDefinition {
  const field: DesktopPluginFieldDefinition = {
    key,
    label,
    type: options?.type ?? "string",
    required: options?.required ?? false,
  };
  if (options?.description !== undefined) {
    field.description = options.description;
  }
  if (options?.placeholder !== undefined) {
    field.placeholder = options.placeholder;
  }
  if (options?.secret !== undefined) {
    field.secret = options.secret;
  }
  if (options?.defaultValue !== undefined) {
    field.defaultValue = options.defaultValue;
  }
  if (options?.enumValues !== undefined) {
    field.enumValues = options.enumValues;
  }
  return field;
}

/** Pair of dataSource.buildAuth and dataSource.buildProbeAuth hooks built from one shared mapper. */
export type DataSourceAuthBuilders = {
  buildAuth: (
    context: DesktopPluginBuildDataSourceAuthContext,
  ) => Record<string, unknown>;
  buildProbeAuth: (
    context: DesktopPluginBuildDataSourceProbeAuthContext,
  ) => Record<string, unknown>;
};

/**
 * Builds both dataSource.buildAuth and dataSource.buildProbeAuth handlers from a
 * single function mapping (accessTokenRef, configuration) into action auth fields.
 */
export function createDataSourceAuthBuilders(
  buildFromParts: (
    accessTokenRef: unknown,
    configuration: unknown,
  ) => Record<string, unknown>,
): DataSourceAuthBuilders {
  return {
    buildAuth: (context) =>
      buildFromParts(
        context.source.accessTokenRef,
        context.source.configuration,
      ),
    buildProbeAuth: (context) =>
      buildFromParts(
        context.persistedSetup.accessTokenRef,
        context.persistedSetup.configuration,
      ),
  };
}
