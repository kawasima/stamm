import { sql, type Kysely } from "kysely";
import {
  CustomFieldDefinition,
  type CustomFieldDefinition as CustomFieldDefinitionT,
  type CustomFieldValue,
  DateString,
  UrlString,
} from "../../schema/index.js";
import type { Behaviors } from "../../mcp/behaviors.js";
import type { Ctx } from "../ctx.js";
import { ConflictError, NotFoundError, ValidationError } from "../errors.js";
import { makeCodec } from "../db/codec.js";
import { arrayPage } from "../listing.js";
import { FIELD_ISSUE_TYPES, FIELD_PROJECTS, readLists, writeList } from "../id-lists.js";
import { inTransaction } from "../tx.js";
import { patch, updatable } from "../patch.js";
import * as B from "../../behavior/index.js";
import { assertCanReadProject, assertGlobalAdmin, canReadProject, isGlobalAdmin } from "../permissions.js";

const codecOpts = {
  json: ["possibleValues", "constraints"],
  bool: ["isRequired", "isFilter", "isSearchable"],
};
const defCodec = makeCodec(CustomFieldDefinition, codecOpts);
const TABLE = "custom_field_definitions";

/** A scope list (projectIds / issueTypeIds) matches when empty/absent (= all) or it contains the id. */
const inScope = (ids: string[] | undefined, id: string): boolean => !ids || ids.length === 0 || ids.includes(id);

/** Definitions with where they apply, all or one. */
const loadDefs = async (db: Kysely<any>, id?: string): Promise<CustomFieldDefinitionT[]> => {
  let q = db.selectFrom(TABLE).selectAll();
  if (id !== undefined) q = q.where("id", "=", id);
  const rows = (await q.execute()) as { id: string }[];
  const ids = rows.map((r) => r.id);
  const projects = await readLists(db, FIELD_PROJECTS, ids);
  const types = await readLists(db, FIELD_ISSUE_TYPES, ids);
  return rows.map((r) => defCodec.decode({
    ...r,
    scope: { ...(projects.has(r.id) ? { projectIds: projects.get(r.id) } : {}), ...(types.has(r.id) ? { issueTypeIds: types.get(r.id) } : {}) },
  }));
};

const rowOf = (def: CustomFieldDefinitionT): Record<string, unknown> => {
  const { scope: _scope, ...row } = defCodec.encode(def);
  return row;
};

const writeScope = async (ctx: Ctx, db: Kysely<any>, def: CustomFieldDefinitionT): Promise<void> => {
  await writeList(ctx, db, FIELD_PROJECTS, def.id, def.scope.projectIds);
  await writeList(ctx, db, FIELD_ISSUE_TYPES, def.id, def.scope.issueTypeIds);
};

/** An issue holds this user or version as a field value. Values are JSON, so no key guards them. */
export async function assertNotHeldAsValue(db: Ctx["db"], fieldType: "user" | "version", id: string): Promise<void> {
  const { rows } = await sql`
    select 1 from issues i, json_each(i.custom_fields) f
    join custom_field_definitions d on d.id = json_extract(f.value, '$.fieldId') and d.field_type = ${fieldType}
    where json_extract(f.value, '$.value') = ${id} limit 1`.execute(db);
  if (rows.length > 0) throw new ConflictError("It is in use as a custom field value and cannot be deleted");
}

/** Is any issue holding a value for this field? (values live in issues.custom_fields JSON). */
const fieldInUse = async (db: Kysely<any>, fieldId: string): Promise<boolean> => {
  const rows = await db.selectFrom("issues").select("custom_fields").where("custom_fields", "like", `%${fieldId}%`).execute();
  for (const r of rows as { custom_fields: string }[]) {
    const arr = JSON.parse(r.custom_fields ?? "[]") as CustomFieldValue[];
    if (arr.some((v) => v.fieldId === fieldId)) return true;
  }
  return false;
};

const fail = (def: CustomFieldDefinitionT, msg: string): never => {
  throw new ValidationError(`Custom field "${def.name}": ${msg}`);
};

/** Validate one value against its definition's type and constraints. */
async function validateValue(ctx: Ctx, def: CustomFieldDefinitionT, value: CustomFieldValue["value"], projectId: string): Promise<void> {
  const db = ctx.db as unknown as Kysely<any>;
  const c = def.constraints;
  const checkStr = (s: string) => {
    if (c.minLength !== undefined && s.length < c.minLength) fail(def, `shorter than minLength ${c.minLength}`);
    if (c.maxLength !== undefined && s.length > c.maxLength) fail(def, `longer than maxLength ${c.maxLength}`);
    if (c.regexp !== undefined) {
      // The pattern is admin-supplied and length-capped (schema/custom-field.ts).
      // A malformed pattern is a definition error, not a 500 — surface it as a
      // validation failure instead of letting `new RegExp` throw unhandled.
      let re: RegExp;
      try {
        re = new RegExp(c.regexp);
      } catch {
        fail(def, `has an invalid constraint pattern`);
        return;
      }
      if (!re.test(s)) fail(def, `does not match ${c.regexp}`);
    }
  };
  const checkNum = (n: number) => {
    if (c.minValue !== undefined && n < c.minValue) fail(def, `less than minValue ${c.minValue}`);
    if (c.maxValue !== undefined && n > c.maxValue) fail(def, `greater than maxValue ${c.maxValue}`);
  };
  switch (def.fieldType) {
    case "string":
    case "text":
      if (typeof value !== "string") fail(def, "expected a string");
      checkStr(value as string);
      break;
    case "url":
      if (typeof value !== "string" || !UrlString.safeParse(value).success) fail(def, "expected a URL");
      checkStr(value as string);
      break;
    case "date":
      if (typeof value !== "string" || !DateString.safeParse(value).success) fail(def, "expected a date (YYYY-MM-DD)");
      break;
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) fail(def, "expected an integer");
      checkNum(value as number);
      break;
    case "float":
      if (typeof value !== "number") fail(def, "expected a number");
      checkNum(value as number);
      break;
    case "boolean":
      if (typeof value !== "boolean") fail(def, "expected a boolean");
      break;
    case "list":
      if (typeof value !== "string") fail(def, "expected a single choice");
      if (!(def.possibleValues ?? []).includes(value as string)) fail(def, `"${value}" is not an allowed value`);
      break;
    case "multi_list":
      if (!Array.isArray(value) || value.some((x) => typeof x !== "string")) fail(def, "expected a list of choices");
      for (const x of value as string[]) if (!(def.possibleValues ?? []).includes(x)) fail(def, `"${x}" is not an allowed value`);
      break;
    case "user": {
      if (typeof value !== "string") fail(def, "expected a user id");
      const u = await db.selectFrom("users").select("id").where("id", "=", value as string).executeTakeFirst();
      if (!u) fail(def, `no such user: ${value}`);
      break;
    }
    case "version": {
      if (typeof value !== "string") fail(def, "expected a version (milestone) id");
      const m = await db.selectFrom("milestones").select("id").where("id", "=", value as string).where("project_id", "=", projectId).executeTakeFirst();
      if (!m) fail(def, `no such version: ${value}`);
      break;
    }
  }
}

/**
 * Schema-on-Write validation for an issue's custom field values (ADR-0003).
 * Each value must reference a defined field in scope for the issue's project /
 * type, conform to that field's type and constraints, and every required
 * in-scope field must be present. Throws ValidationError on the first violation.
 */
export async function validateCustomFields(
  ctx: Ctx,
  args: { projectId: string; issueTypeId: string; values: CustomFieldValue[] | undefined },
): Promise<void> {
  const values = args.values ?? [];
  const db = ctx.db as unknown as Kysely<any>;
  const defs = await loadDefs(db);
  const scoped = defs.filter((d) => inScope(d.scope.projectIds, args.projectId) && inScope(d.scope.issueTypeIds, args.issueTypeId));
  const scopedById = new Map(scoped.map((d) => [d.id, d]));
  const allById = new Map(defs.map((d) => [d.id, d]));

  const seen = new Set<string>();
  for (const v of values) {
    if (seen.has(v.fieldId)) throw new ValidationError(`Duplicate custom field value: ${v.fieldId}`);
    seen.add(v.fieldId);
    const def = scopedById.get(v.fieldId);
    if (!def) {
      const known = allById.get(v.fieldId);
      throw new ValidationError(
        known
          ? `Custom field ${known.id} is not in scope for this project / issue type`
          : `Unknown custom field: ${v.fieldId}`,
      );
    }
    await validateValue(ctx, def, v.value, args.projectId);
  }
  // What is required asks the person writing an issue for it. The sync writes what another
  // tracker holds, which knows nothing of the field: requiring it would stop every run.
  if (ctx.sync) return;
  for (const d of scoped) {
    if (d.isRequired && !seen.has(d.id)) throw new ValidationError(`Custom field "${d.name}" is required`);
  }
}

/** Of `values`, those an issue of the project (and type, if given) could hold now. */
export async function applicableValues(ctx: Ctx, projectId: string, issueTypeId: string | undefined, values: CustomFieldValue[]): Promise<CustomFieldValue[]> {
  const defs = new Map((await loadDefs(ctx.db as unknown as Kysely<any>)).map((d) => [d.id, d]));
  const out: CustomFieldValue[] = [];
  for (const v of values) {
    const def = defs.get(v.fieldId);
    if (!def || !inScope(def.scope.projectIds, projectId) || (issueTypeId !== undefined && !inScope(def.scope.issueTypeIds, issueTypeId))) continue;
    if (await validateValue(ctx, def, v.value, projectId).then(() => true, (e) => { if (e instanceof ValidationError) return false; throw e; })) out.push(v);
  }
  return out;
}

/**
 * A definition says what its values mean, so it may not change into one that stored
 * values contradict. Making a field required is not a contradiction: it asks for a
 * value the next time fields are written.
 */
async function assertValuesFit(ctx: Ctx, def: CustomFieldDefinitionT): Promise<void> {
  const db = ctx.db as unknown as Kysely<any>;
  const rows = await db.selectFrom("issues").select(["project_id", "issue_type_id", "custom_fields"]).where("custom_fields", "like", `%${def.id}%`).execute();
  let unfit = 0;
  for (const r of rows as { project_id: string; issue_type_id: string; custom_fields: string }[]) {
    const held = (JSON.parse(r.custom_fields) as CustomFieldValue[]).find((v) => v.fieldId === def.id);
    if (!held) continue;
    const applies = inScope(def.scope.projectIds, r.project_id) && inScope(def.scope.issueTypeIds, r.issue_type_id);
    const valid = applies && (await validateValue(ctx, def, held.value, r.project_id).then(() => true, (e) => { if (e instanceof ValidationError) return false; throw e; }));
    if (!valid) unfit++;
  }
  if (unfit > 0) throw new ConflictError(`${unfit} issues hold a value that this change would make invalid; clear those first`);
}

type CustomFieldMethods =
  | "createCustomFieldDefinition" | "getCustomFieldDefinition" | "updateCustomFieldDefinition"
  | "deleteCustomFieldDefinition" | "listCustomFieldDefinitions";

export function customFieldBehaviors(ctx: Ctx): Pick<Behaviors, CustomFieldMethods> {
  const db = ctx.db as unknown as Kysely<any>;

  /**
   * A definition as `actorId` may see it, or undefined. One that applies to every
   * project is workspace vocabulary. One limited to certain projects is visible
   * to whoever can read one of them, and names only those: the rest of the list
   * would disclose projects the actor can't see.
   */
  const viewer = async (actorId: string) => {
    const admin = await isGlobalAdmin(ctx, actorId);
    const readable = new Map<string, boolean>();
    return async (def: CustomFieldDefinitionT): Promise<CustomFieldDefinitionT | undefined> => {
      const ids = def.scope.projectIds;
      if (admin || !ids || ids.length === 0) return def;
      const shown: string[] = [];
      for (const id of ids) {
        let ok = readable.get(id);
        if (ok === undefined) readable.set(id, (ok = await canReadProject(ctx, id, actorId)));
        if (ok) shown.push(id);
      }
      return shown.length > 0 ? { ...def, scope: { ...def.scope, projectIds: shown } } : undefined;
    };
  };

  return {
    createCustomFieldDefinition: async (args) => {
      await assertGlobalAdmin(ctx, args.actorId);
      const { actorId: _a, ...fields } = args;
      const def = CustomFieldDefinition.parse({ id: ctx.genId(), ...fields });
      await inTransaction(db, async (trx) => {
        await trx.insertInto(TABLE).values(rowOf(def)).execute();
        await writeScope(ctx, trx, def);
      });
      return def;
    },

    getCustomFieldDefinition: async ({ actorId, fieldId }) => {
      const [found] = await loadDefs(db, fieldId);
      const def = found && (await (await viewer(actorId))(found));
      if (!def) throw new NotFoundError("CustomFieldDefinition", fieldId);
      return def;
    },

    updateCustomFieldDefinition: async (args) => {
      await assertGlobalAdmin(ctx, args.actorId);
      const [current] = await loadDefs(db, args.fieldId);
      if (!current) throw new NotFoundError("CustomFieldDefinition", args.fieldId);
      const { next, touched } = patch(updatable(B.UpdateCustomFieldDefinition), current, args);
      const merged = CustomFieldDefinition.parse(next);
      // The scope lives in tables of its own.
      const columns = touched.filter((f) => f !== "scope");
      await inTransaction(db, async (trx) => {
        await assertValuesFit({ ...ctx, db: trx }, merged);
        if (columns.length) await trx.updateTable(TABLE).set(defCodec.encodeFields(merged, columns)).where("id", "=", args.fieldId).execute();
        if (touched.includes("scope")) await writeScope(ctx, trx, merged);
      });
      return merged;
    },

    deleteCustomFieldDefinition: async ({ actorId, fieldId }) => {
      await assertGlobalAdmin(ctx, actorId);
      const row = await db.selectFrom(TABLE).select("id").where("id", "=", fieldId).executeTakeFirst();
      if (!row) throw new NotFoundError("CustomFieldDefinition", fieldId);
      // A definition is constitutive of its values (ADR-0003): deleting one in use
      // would void the type/meaning of values still on issues, so guard it.
      await inTransaction(db, async (trx) => {
        if (await fieldInUse(trx, fieldId)) {
          throw new ConflictError(`Custom field ${fieldId} is in use; clear its values from issues before deleting`);
        }
        await trx.deleteFrom(TABLE).where("id", "=", fieldId).execute();
      });
    },

    listCustomFieldDefinitions: async (args) => {
      if (args.projectId) await assertCanReadProject(ctx, args.projectId, args.actorId);
      const see = await viewer(args.actorId);
      const seen = await Promise.all((await loadDefs(db)).map(see));
      let defs = seen.filter((d) => d !== undefined);
      if (args.fieldType) defs = defs.filter((d) => d.fieldType === args.fieldType);
      if (typeof args.projectId === "string") defs = defs.filter((d) => inScope(d.scope.projectIds, args.projectId as string));
      if (typeof args.issueTypeId === "string") defs = defs.filter((d) => inScope(d.scope.issueTypeIds, args.issueTypeId as string));
      return arrayPage(defs, "custom fields", (d) => [d.sortOrder, d.id], args.pagination);
    },
  };
}
