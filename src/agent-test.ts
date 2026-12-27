import "dotenv/config";

import { launchBrowser } from "./browser.js";
import { runAgent } from "./agent.js";

async function main(): Promise<void> {
  const browser = await launchBrowser();

  try {
    const result = await runAgent(browser, {
      targetUrl: "http://127.0.0.1:3000",

      goal: `
        Find the Run Test button.
        Click it exactly once.
        Confirm the success message appears.
        Confirm the button disappears.
        Finish testing after both conditions are satisfied.
      `,

      assertions: {
        mustContainText: [
          "Test executed successfully",
        ],

        hiddenSelectors: [
          "#run-test",
        ],
      },
    });

    console.log("\n========== FINAL TEST REPORT ==========");

    console.log("Outcome:", result.outcome);
    console.log("Success:", result.success);
    console.log("End reason:", result.endReason);

    console.log("\nAssertion Results:");
    console.table(result.assertions.checks);

    console.log("\nExecution History:");
    console.table(
      result.history.map((item) => ({
        step: item.step,
        action: item.action,
        rationale: item.rationale,
      })),
    );

    console.log("\nStatistics:");
    console.table(result.stats);

    if (!result.success) {
      process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

main().catch((error: unknown) => {
  console.error("TestPilot failed:", error);
  process.exitCode = 1;
});