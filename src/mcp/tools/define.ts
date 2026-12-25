import type * as z from 'zod';
import type { McpToolProvider } from '../server.js';

/**
 * Types a tool with its own input schema and widens it to the registry's `McpToolProvider`. The `access` tag is
 * required here (it is optional on the shared type, because chunk 4's stub and test tools predate it).
 */
export function defineTool<S extends z.ZodObject>(
  tool: Omit<McpToolProvider<S>, 'settingsByAction'> & {
    readonly access: 'read' | 'write';
    readonly settingsByAction?: ToolSettingsByAction<S>;
  },
): McpToolProvider {
  return tool;
}

type SettingName<S extends z.ZodObject> = Extract<keyof z.output<S>, string>;

/**
 * TOOL-1: which settings each action of a tool takes (see `SettingsByAction`, src/mcp/tool-settings.ts), with the
 * settings' names checked against the tool's schema. Every action of the key's enum is named (by test).
 */
export interface ToolSettingsByAction<S extends z.ZodObject> {
  readonly key: SettingName<S>;
  readonly default?: string;
  readonly takes: Readonly<Record<string, readonly SettingName<S>[]>>;
}

export const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;
