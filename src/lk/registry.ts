import type { OperationDef } from './registry-types.js';
import { operations } from './registry.generated.js';

export { operations };
export type { OperationDef } from './registry-types.js';

const byId = new Map<string, OperationDef>(operations.map((o) => [o.operationId, o]));

export function getOperation(operationId: string): OperationDef | undefined {
  return byId.get(operationId);
}

export function requireOperation(operationId: string): OperationDef {
  const op = byId.get(operationId);
  if (!op) throw new Error(`Unknown LegendKeeper operation: ${operationId}`);
  return op;
}
