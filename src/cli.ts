import "dotenv/config";

import { chromium } from "playwright";
import { runAgent } from "./agent.js";
import type { AgentConfig } from "./agent.js";

function getValues(flag: string): string[] {
  const args = process.argv.slice(2);
  const values: string[] = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1]) {
      values.push(args[i + 1]!);
      i++;
    }
  }

  return values;
}

function getRequiredValue(flag: string): string {
  const value = getValues(flag)[0];

  if (!value?.trim()) {
    throw new Error(`Missing required argument: ${flag}`);
  }

  return value.trim();
}

async function main(): Promise<void> {
  const url = new URL(getRequiredValue("--url"));
  const goal = getRequiredValue("--goal");

  const allowedHosts = new Set([
    "localhost",
    "127.0.0.1",
    "[::1]",
  ]);

  if (
    !["http:", "https:"].includes(url.protocol) ||
    !allowedHosts.has(url.hostname)
  ) {
    throw new Error("TestPilot only accepts localhost URLs.");
  }

  const assertions = {
    mustContainText: getValues("--must-contain"),
    mustNotContainText: getValues("--must-not-contain"),
    visibleSelectors: getValues("--visible"),
    hiddenSelectors: getValues("--hidden"),
  };

  const hasAssertions = Object.values(assertions).some(
    (items) => items.length > 0,
  );

  const config: AgentConfig = {
    targetUrl: url.toString(),
    goal,
    ...(hasAssertions ? { assertions } : {}),
  };

  console.log("\n========== TESTPILOT AI ==========");
  console.log(`Target: ${url.toString()}`);
  console.log(`Goal: ${goal}`);
  console.log("Starting browser...\n");

  const browser = await chromium.launch({
    headless: true,
  });

  try {
    const result = await runAgent(browser, config);

    console.log("\n========== CLI RESULT ==========");
    console.log(JSON.stringify(result, null, 2));

    if (result.outcome !== "PASS") {
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error(
    "\nTestPilot CLI error:",
    error instanceof Error ? error.message : error,
  );

  process.exitCode = 1;
});