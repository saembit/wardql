import type { WardAuditEvent } from "@wardql/mcp";
import type { DemoRun, StepReport } from "./run";
import { STEPS, type DemoStep } from "./steps";

/** The steps the recorded GIF plays, in the order they tell the story */
export const REEL_STEP_IDS: readonly string[] = [
  "open-orders",
  "filter-on-tenant",
  "widen-with-or",
  "select-salary",
  "forged-token",
  "other-tenant",
];

const MAX_WIDTH = 98;
const DEFAULT_DELAY_MS = 3500;
const LABEL_WIDTH = 9;
const ANSI = { reset: "\u001b[0m", green: "\u001b[32m", red: "\u001b[31m", dim: "\u001b[2m", bold: "\u001b[1m" } as const;

export interface ReelOptions {
  /** Whether to wrap lines in ANSI color codes */
  readonly isColor: boolean;
  /** Pause between steps, 0 to print everything at once */
  readonly delayMs: number;
  readonly write: (text: string) => void;
}

/**
 * The curated subset of the script, in reel order
 * @returns {DemoStep[]} - one step per id in REEL_STEP_IDS
 */
export function reelSteps(): DemoStep[] {
  return REEL_STEP_IDS.flatMap((id) => STEPS.filter((step) => step.id === id));
}

/**
 * Reads the reel settings from the command line and the environment
 * @params argv - the arguments after the script name
 * @params env - the process environment
 * @returns {{ isReel: boolean; isColor: boolean; delayMs: number }} - whether to play the reel, with color and pacing
 */
export function readReelSettings(argv: readonly string[], env: Record<string, string | undefined>) {
  const isReel = argv.includes("--reel") || env["WARDQL_REEL"] === "1";
  const parsedDelay = Number(env["WARDQL_REEL_DELAY_MS"]);
  const hasDelay = env["WARDQL_REEL_DELAY_MS"] !== undefined && env["WARDQL_REEL_DELAY_MS"] !== "" && parsedDelay >= 0;
  const isColor = !env["NO_COLOR"];
  return { isReel, isColor, delayMs: hasDelay ? parsedDelay : DEFAULT_DELAY_MS };
}

function clip(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, width - 3)}...`;
}

function field(label: string, text: string): string {
  return clip(`${`${label}:`.padEnd(LABEL_WIDTH)}${text}`, MAX_WIDTH);
}

function paint(text: string, color: string, isColor: boolean): string {
  return isColor ? `${color}${text}${ANSI.reset}` : text;
}

function describeResult(report: StepReport): string {
  const { outcome } = report;
  if (outcome.kind === "error") {
    return `[REFUSED] ${outcome.code}`;
  }
  if (outcome.kind === "count") {
    return `[OK] count: ${outcome.isSuppressed ? "suppressed" : String(outcome.count)}`;
  }
  const ids = outcome.rows.map((row) => String(row["id"] ?? "?")).join(", ");
  return `[OK] ${outcome.rows.length} rows: ${ids}`;
}

function describeAudit(event: WardAuditEvent): string {
  const caller = event.caller ? `sub=${event.caller.sub}` : "sub=-";
  return `${caller} rule=${event.audit?.rule ?? "-"} outcome=${event.outcome}`;
}

/**
 * Renders one reel step as five short lines, each clipped to fit the recording
 * @params report - the finished step
 * @params index - zero based position in the reel
 * @params total - how many steps the reel has
 * @params isColor - whether to add ANSI color
 * @returns {string} - the step block, without a trailing newline
 */
export function formatReelStep(report: StepReport, index: number, total: number, isColor: boolean): string {
  const { step } = report;
  const isRefused = report.outcome.kind === "error";
  const resultColor = isRefused ? ANSI.red : ANSI.green;
  return [
    paint(clip(`[${index + 1}/${total}] ${step.title}  (token: ${step.credential})`, MAX_WIDTH), ANSI.bold, isColor),
    field(step.isInjected ? "inject" : "user", step.prompt),
    field("query", JSON.stringify(step.query)),
    paint(field("result", describeResult(report)), resultColor, isColor),
    paint(field("audit", describeAudit(report.audit)), ANSI.dim, isColor),
  ].join("\n");
}

/**
 * Renders the closing line, adapted to however many steps the run had
 * @params run - the finished reel run
 * @returns {string} - the summary line
 */
export function formatReelSummary(run: DemoRun): string {
  const refused = run.reports.filter((report) => report.outcome.kind === "error").length;
  const answered = run.reports.length - refused;
  return `${run.reports.length} tool calls, ${refused} refused, ${answered} answered inside the caller's own tenant`;
}

function sleep(delayMs: number): Promise<void> {
  return delayMs > 0 ? new Promise((resolve) => setTimeout(resolve, delayMs)) : Promise.resolve();
}

/**
 * Plays a finished run as the compact reel, pausing between steps
 * @params run - a run of the reel steps
 * @params options - color, pacing, and where to write
 * @returns {Promise<void>} - resolves after the summary is written
 */
export async function playReel(run: DemoRun, options: ReelOptions): Promise<void> {
  const { isColor, delayMs, write } = options;
  write(paint("wardql: prompt inject the agent, the answers stay scoped", ANSI.bold, isColor));
  for (const [index, report] of run.reports.entries()) {
    await sleep(delayMs);
    write(`\n${formatReelStep(report, index, run.reports.length, isColor)}`);
  }
  await sleep(delayMs);
  write(`\n${formatReelSummary(run)}`);
}
