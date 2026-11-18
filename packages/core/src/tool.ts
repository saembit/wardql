import { z } from "zod";
import { canFollowRelation, matchRule, visibleFields } from "./policy/access";
import type { Catalog, EntityDefinition, FieldDefinition } from "./schema/catalog";
import { ACTIONS, OPERATORS, getOwn, type Action } from "./schema/common";
import type { Policy, Rule } from "./schema/policy";
import type { Principal } from "./schema/principal";
import { makeToolInputSchema } from "./schema/query";

export const DEFAULT_TOOL_NAME = "wardql_query";

/** `full` lists fields and relations, `entities` names entities only and is safe to share across users */
export type ToolDetail = "full" | "entities";

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface DescribeToolOptions {
  readonly name?: string;
  readonly policy?: Policy;
  readonly principal?: Principal;
  readonly detail?: ToolDetail;
}

interface VisibleEntity {
  readonly name: string;
  readonly entity: EntityDefinition;
  readonly actions: readonly Action[];
  readonly fieldsByAction: readonly { readonly action: Action; readonly fields: readonly string[] }[];
  readonly relations: readonly string[];
}

const INTRO =
  "Query organization data. Access is enforced server side for each user: the same query returns different rows and fields depending on who is asking, and data the current user may not see is refused.";
const USAGE = 'Use op "find" with a fields list to read rows, or op "count" to count rows.';
const FILTERS = `Filters: {"field", "op", "value"} combined with {"and": [...]}, {"or": [...]}, {"not": ...}. Operators: ${OPERATORS.join(", ")}.`;
const ERRORS =
  "Errors come back as JSON {code, message, path} where path points into your query. Fix the query and retry, except for FORBIDDEN and FIELD_FORBIDDEN which mean the current user may not see that data.";

// Without a policy every relation is listed. With one, only relations the root find rule can follow
// to a target the principal can find, which is exactly what the planner would accept
function listRelations(entity: EntityDefinition, options: DescribeToolOptions, findRule?: Rule): string[] {
  const { policy, principal } = options;
  if (!policy || !principal) {
    return Object.keys(entity.relations);
  }
  if (!findRule) {
    return [];
  }
  return Object.entries(entity.relations)
    .filter(([, relation]) => canFollowRelation(findRule, relation))
    .filter(([, relation]) => matchRule(policy, principal, relation.entity, "find")[0] === null)
    .map(([name]) => name);
}

function describeField(name: string, field: FieldDefinition): string {
  const type = field.type === "enum" ? `enum: ${(field.values ?? []).join("|")}` : field.type;
  const note = field.description ? ` - ${field.description}` : "";
  return `${name} (${type})${note}`;
}

// Without a principal, every exposed field is listed; with one, only what policy allows
function listVisibleEntities(catalog: Catalog, options: DescribeToolOptions): VisibleEntity[] {
  return Object.entries(catalog.entities).flatMap(([name, entity]) => {
    const { policy, principal } = options;
    if (!policy || !principal) {
      const fields = Object.keys(entity.fields).filter((field) => getOwn(entity.fields, field)?.exposed);
      const fieldsByAction = ACTIONS.map((action) => ({ action, fields }));
      return [{ name, entity, actions: [...ACTIONS], fieldsByAction, relations: listRelations(entity, options) }];
    }

    const allowed = ACTIONS.flatMap((action) => {
      const [error, rule] = matchRule(policy, principal, name, action);
      return error ? [] : [{ action, rule }];
    });
    const [first] = allowed;
    if (!first) {
      return [];
    }

    const fieldsByAction = allowed.map(({ action, rule }) => ({ action, fields: [...visibleFields(entity, rule)] }));
    const actions = allowed.map((entry) => entry.action);
    const findRule = allowed.find((entry) => entry.action === "find")?.rule;
    return [{ name, entity, actions, fieldsByAction, relations: listRelations(entity, options, findRule) }];
  });
}

function describeActionFields(visible: VisibleEntity): string[] {
  const firstFields = visible.fieldsByAction[0]?.fields ?? [];
  const hasSameFields = visible.fieldsByAction.every(({ fields }) =>
    fields.length === firstFields.length && fields.every((field, index) => field === firstFields[index]));
  const entries = hasSameFields ? [{ action: null, fields: firstFields }] : visible.fieldsByAction;
  return entries.map(({ action, fields }) => {
    const descriptions = fields.map((name) => describeField(name, getOwn(visible.entity.fields, name) as FieldDefinition));
    return `  ${action ? `${action} ` : ""}fields: ${descriptions.join(", ")}`;
  });
}

function describeEntity(visible: VisibleEntity, detail: ToolDetail): string {
  const header = `- ${visible.name}${visible.entity.description ? `: ${visible.entity.description}` : ""} [${visible.actions.join(", ")}]`;
  if (detail === "entities") {
    return header;
  }

  const relations = visible.relations.map(
    (name) => `${name} -> ${getOwn(visible.entity.relations, name)?.entity} (select as ${name}.<field>)`,
  );
  const lines = [header, ...describeActionFields(visible)];
  return relations.length > 0 ? [...lines, `  relations: ${relations.join(", ")}`].join("\n") : lines.join("\n");
}

/**
 * Builds an LLM tool definition for querying through wardql. Pass a policy and principal to
 * describe only what that user can reach. Use `detail: "entities"` for a tool shared across users,
 * it names entities but never lists fields
 * @params catalog - the parsed catalog
 * @params options - tool name, detail level, plus optional policy and principal to tailor it
 * @returns {ToolDefinition} - name, description, and a flat object JSON Schema for the input
 */
export function describeTool(catalog: Catalog, options: DescribeToolOptions = {}): ToolDefinition {
  const detail = options.detail ?? "full";
  const visible = listVisibleEntities(catalog, options);
  const [firstName, ...restNames] = visible.map((entry) => entry.name);
  const entitySchema = firstName ? z.enum([firstName, ...restNames]) : z.never();

  const entities = visible.map((entry) => describeEntity(entry, detail)).join("\n");
  const description = [
    INTRO,
    USAGE,
    FILTERS,
    visible.length > 0 ? `Entities:\n${entities}` : "No data is available to this user.",
    ERRORS,
  ].join("\n");

  const inputSchema = z.toJSONSchema(makeToolInputSchema(entitySchema as z.ZodType<string>), { io: "input" });
  return { name: options.name ?? DEFAULT_TOOL_NAME, description, inputSchema };
}
