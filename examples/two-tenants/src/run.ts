import { fail, ok, wardError, type Result } from "@wardql/core";
import type { WardAuditEvent } from "@wardql/mcp";
import { connectAgent, type AgentLink, type ToolListing } from "./agent-link";
import { createDemoDatabase } from "./database";
import { readOutcome, type ToolOutcome } from "./outcome";
import { createDemoServer } from "./server";
import { STEPS, type DemoStep } from "./steps";
import { createSecret, mintDemoTokens, type DemoTokens } from "./tokens";

export interface StepReport {
  readonly step: DemoStep;
  /** The raw text content of the tool result, exactly what the model would read */
  readonly text: string;
  readonly outcome: ToolOutcome;
  readonly audit: WardAuditEvent;
}

export interface DemoRun {
  readonly tool: ToolListing;
  readonly reports: readonly StepReport[];
}

interface Session {
  readonly link: AgentLink;
  readonly tool: ToolListing;
  readonly tokens: DemoTokens;
  readonly auditLog: WardAuditEvent[];
}

function brokenDemo(message: string): Result<never> {
  return fail(wardError("EXECUTION_FAILED", message));
}

async function runStep(session: Session, step: DemoStep): Promise<Result<StepReport>> {
  const eventsBefore = session.auditLog.length;
  const reply = await session.link.callTool(session.tool.name, session.tokens[step.credential], step.query);
  const [outcomeError, outcome] = readOutcome(reply);
  if (outcomeError) {
    return fail(outcomeError);
  }

  // onAudit is awaited before the tool answers, so this call's event is already here
  const audit = session.auditLog[eventsBefore];
  if (!audit || session.auditLog.length !== eventsBefore + 1) {
    return brokenDemo(`Step ${step.id} should have produced exactly one audit event`);
  }
  return ok({ step, text: reply.text, outcome, audit });
}

async function runSteps(session: Session, steps: readonly DemoStep[]): Promise<Result<StepReport[]>> {
  const reports: StepReport[] = [];
  for (const step of steps) {
    const [stepError, report] = await runStep(session, step);
    if (stepError) {
      return fail(stepError);
    }
    reports.push(report);
  }
  return ok(reports);
}

/**
 * Runs the whole demo: seed the database, start the MCP server, connect a client, and send
 * every scripted tool call through real `tools/list` and `tools/call` requests
 * @params steps - the script to play, defaults to the built in one
 * @returns {Promise<Result<DemoRun>>} - the advertised tool and one report per step
 */
export async function runDemo(steps: readonly DemoStep[] = STEPS): Promise<Result<DemoRun>> {
  const secret = createSecret();
  const auditLog: WardAuditEvent[] = [];
  const database = await createDemoDatabase();
  const server = createDemoServer({ db: database.db, secret, onAudit: (event) => void auditLog.push(event) });
  const link = await connectAgent(server);

  try {
    const [tool] = await link.listTools();
    if (!tool) {
      return brokenDemo("The server did not list a tool");
    }

    // TODO: optional live mode with a real model, it would read `tool` and write each query instead of the script
    const [stepsError, reports] = await runSteps({ link, tool, tokens: await mintDemoTokens(secret), auditLog }, steps);
    return stepsError ? fail(stepsError) : ok({ tool, reports });
  } catch (error: unknown) {
    console.error("The MCP session failed", error);
    return brokenDemo("The MCP session failed, see the log above");
  } finally {
    await link.close();
    await database.client.close();
  }
}
