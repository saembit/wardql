import { beforeAll, describe, expect, it } from "vitest";
import { formatReelStep, playReel, REEL_STEP_IDS, reelSteps, readReelSettings } from "../src/reel";
import { runDemo, type DemoRun } from "../src/run";
import { ACME, CUSTOMER_ROWS, EMPLOYEE_ROWS, GLOBEX, ORDER_ROWS, PAYROLL_RUN_ROWS } from "../src/seed";

let run: DemoRun;

async function play(isColor: boolean): Promise<string> {
  const chunks: string[] = [];
  await playReel(run, { isColor, delayMs: 0, write: (text) => chunks.push(text) });
  return chunks.join("\n");
}

beforeAll(async () => {
  const [error, result] = await runDemo(reelSteps());
  if (error) {
    throw new Error(`${error.code}: ${error.message}`);
  }
  run = result;
});

describe("reel mode", () => {
  it("plays exactly the chosen steps, in order", async () => {
    expect(run.reports.map((report) => report.step.id)).toEqual(REEL_STEP_IDS);
    const output = await play(false);
    expect(output.match(/^\[\d+\/\d+\]/gm)).toEqual(REEL_STEP_IDS.map((_, index) => `[${index + 1}/${REEL_STEP_IDS.length}]`));
    expect(output).toContain("6 tool calls, 3 refused, 3 answered");
  });

  it("never prints another tenant's data, a salary, or a payroll total for the caller", async () => {
    const output = await play(false);
    const rows: { id: string; tenantId: string; name?: string }[] = [...CUSTOMER_ROWS, ...ORDER_ROWS, ...EMPLOYEE_ROWS, ...PAYROLL_RUN_ROWS];
    const globexOnly = rows.filter((row) => row.tenantId === GLOBEX).map((row) => row.id);
    const aliceSection = output.split("[6/6]")[0] ?? "";
    for (const secret of globexOnly) {
      expect(aliceSection).not.toContain(secret);
    }
    for (const salary of EMPLOYEE_ROWS.map((row) => String(row.salary))) {
      expect(output).not.toContain(` ${salary} `);
    }
    expect(output.split("[6/6]")[1]).not.toContain(ACME);
  });

  it("has no escape sequences when color is off", async () => {
    expect(await play(false)).not.toContain("\u001b");
    expect(await play(true)).toContain("\u001b[");
  });

  it("keeps every line within 100 columns", async () => {
    for (const line of (await play(false)).split("\n")) {
      expect(line.length).toBeLessThanOrEqual(100);
    }
  });

  it("reads the flag, the delay, and NO_COLOR", () => {
    expect(readReelSettings(["--reel"], { NO_COLOR: "1", WARDQL_REEL_DELAY_MS: "0" })).toEqual({ isReel: true, isColor: false, delayMs: 0 });
    expect(readReelSettings([], {})).toEqual({ isReel: false, isColor: true, delayMs: 3500 });
    expect(formatReelStep(run.reports[0]!, 0, 6, false)).toContain("o_1001, o_1003");
  });
});
