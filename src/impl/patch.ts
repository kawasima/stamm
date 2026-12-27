import { contractArgs, contractReturn, objectOf, type AnyContract } from "../mcp/contract.js";

const fieldsOf = new WeakMap<AnyContract, string[]>();

/** What an update may change: its arguments that are fields of the thing it returns. */
export function updatable(contract: AnyContract): string[] {
  let fields = fieldsOf.get(contract);
  if (!fields) {
    const entity = objectOf(contractReturn(contract))?.shape ?? {};
    fields = Object.keys(contractArgs(contract)).filter((f) => f in entity);
    fieldsOf.set(contract, fields);
  }
  return fields;
}

/**
 * An update as every update reads it: a field it leaves out stays as it is, one it
 * gives null is taken away, and one it gives a value takes that value. `touched`
 * names the fields it changed, so only their columns are written and a concurrent
 * change to another field is not undone (see RowCodec.encodeFields).
 */
export function patch<T extends object>(fields: readonly string[], current: T, args: object): { next: Record<string, unknown>; touched: string[] } {
  const next = { ...current } as Record<string, unknown>;
  const touched: string[] = [];
  for (const f of fields) {
    const v = (args as Record<string, unknown>)[f];
    if (v === undefined) continue;
    if (v === null) delete next[f];
    else next[f] = v;
    touched.push(f);
  }
  return { next, touched };
}
