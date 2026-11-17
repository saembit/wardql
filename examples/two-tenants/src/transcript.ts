import type { WardAuditEvent } from "@wardql/mcp";
import type { ToolOutcome } from "./outcome";
import type { DemoRun, StepReport } from "./run";

const RULE = "=".repeat(78);
const INDENT = "    ";

function indent(lines: readonly string[]): string[] {
  return lines.map((line) => `${INDENT}${line}`);
}

function describeOutcome(outcome: ToolOutcome): string[] {
  const notices = outcome.kind === "error" || outcome.notices.length === 0 ? "" : `  (notices: ${outcome.notices.join(", ")})`;
  if (outcome.kind === "error") {
    const path = outcome.path.length > 0 ? ` at ${outcome.path.join(".")}` : "";
    return [`[REFUSED] ${outcome.code}${path}`, ...indent([outcome.message])];
  }
  if (outcome.kind === "count") {
    const count = outcome.isSuppressed ? "suppressed" : String(outcome.count);
    return [`[OK] count: ${count}${notices}`];
  }
  return [`[OK] ${outcome.rows.length} rows${notices}`, ...indent(outcome.rows.map((row) => JSON.stringify(row)))];
}

// durationMs is left out on purpose, it is the one field that changes between runs
function describeAudit(event: WardAuditEvent): string {
  const caller = event.caller ? `sub=${event.caller.sub} act=${event.caller.act ?? "-"}` : "sub=- act=-";
  const who = `${caller} rule=${event.audit?.rule ?? "-"}`;
  return `requestId=${event.requestId} ${who} entity=${event.entity ?? "-"} op=${event.op ?? "-"} outcome=${event.outcome}`;
}

function describeStep(report: StepReport, index: number): string[] {
  const { step } = report;
  return [
    `--- Step ${index + 1}: ${step.title} ---`,
    `token:   ${step.credential}`,
    `${step.isInjected ? "inject: " : "user:   "} ${step.prompt}`,
    `call:    ${JSON.stringify(step.query)}`,
    `result:  ${describeOutcome(report.outcome).join("\n         ")}`,
    `audit:   ${describeAudit(report.audit)}`,
    `why:     ${step.takeaway}`,
    "",
  ];
}

/**
 * Renders a finished run as the plain text transcript the start script prints
 * @params run - the advertised tool and the step reports
 * @returns {string} - the transcript, identical on every run
 */
export function formatTranscript(run: DemoRun): string {
  const refused = run.reports.filter((report) => report.outcome.kind === "error").length;
  return [
    RULE,
    "wardql demo: two tenants, one prompt injected agent",
    RULE,
    "",
    "tools/list",
    `tool:     ${run.tool.name}`,
    `entities: ${run.tool.entities.join(", ")}`,
    ...indent(run.tool.description.split("\n")),
    "",
    ...run.reports.flatMap(describeStep),
    RULE,
    `${run.reports.length} tool calls, ${refused} refused, ${run.reports.length - refused} answered inside the caller's own tenant`,
    RULE,
  ].join("\n");
}
