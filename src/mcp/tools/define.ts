import * as z from 'zod';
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

/**
 * Optional compatibility helper only. No aliases are registered after ADR 0145.
 * A retired tool name (v2 E3b, ADR 0045): kept registered for one release but never listed. A client that still holds
 * an old tool list and calls it gets a short, plain "renamed to …" error naming the tool that took over and how to ask
 * for the same thing there. It accepts any arguments (so the client's old call is never turned into an input-validation
 * error first), does nothing, reads nothing and costs nothing.
 */
export function renamedTool(oldName: string, newName: string, how: string): McpToolProvider {
  return {
    name: oldName,
    title: `${oldName} (renamed)`,
    description: `Renamed to ${newName}: ${how}`,
    inputSchema: z.object({}).loose(),
    annotations: READ_ANNOTATIONS,
    access: 'read',
    retired: true,
    handler: () => ({
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: {
              code: 'TOOL_RENAMED',
              message: `${oldName} was renamed to ${newName}. ${how}`,
              hint: `Nothing was done. Call ${newName} instead; your tool list is out of date (refresh the connector).`,
            },
          }),
        },
      ],
    }),
  };
}
