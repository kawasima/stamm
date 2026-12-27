import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as B from "./index.js";
import { contractArgs, contractReturn, objectOf, type AnyContract } from "../mcp/contract.js";

const updates = Object.entries(B).filter(([name, c]) => name.startsWith("Update") && typeof (c as AnyContract).parameters === "function") as [string, AnyContract][];

describe("an update", () => {
  it("leaves what it is not told alone, and takes away what it is told null, for everything the thing may lack", () => {
    const missing: string[] = [];
    for (const [name, contract] of updates) {
      const entity = objectOf(contractReturn(contract));
      if (!entity) continue;
      for (const [field, arg] of Object.entries(contractArgs(contract))) {
        const own = entity.shape[field];
        // What it may lack is what comes out absent when left out; a field with a default never does.
        const lacks = own?.safeParse(undefined);
        if (!lacks?.success || lacks.data !== undefined) continue;
        if (!(arg as z.ZodTypeAny).isOptional() || !(arg as z.ZodTypeAny).safeParse(null).success) missing.push(`${name}.${field}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("is checked at all", () => {
    expect(updates.length).toBeGreaterThan(15);
  });
});
