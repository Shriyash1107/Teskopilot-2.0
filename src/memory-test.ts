import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";

import {
  initializeMemory,
  saveMemory,
  searchMemory,
} from "./memory.js";

async function main(): Promise<void> {
  console.log("\n========== MEMORY QUALITY TEST ==========");

  await initializeMemory();

  // RUN 1: STORE REGISTRATION EXPERIENCE

  const runOne = randomUUID();

  console.log("\n[RUN 1] Saving registration observation...");

  const relevantId = await saveMemory({
    goal: "Test the registration form",
    url: "http://127.0.0.1:3000/register",

    summary:
      "The registration form was completed with a name and email. " +
      "The Advanced account plan was selected. " +
      "After submission, the success message appeared and the form disappeared.",

    action: "Submitted registration form",

    result:
      "Registration completed successfully. " +
      "Form disappeared after successful API response.",

    runId: runOne,
  });

  console.log("Registration memory:", relevantId);

  // STORE UNRELATED EXPERIENCE

  const unrelatedId = await saveMemory({
    goal: "Test a weather dashboard",
    url: "http://127.0.0.1:3000/weather",

    summary:
      "Weather dashboard displays temperature, humidity, " +
      "wind speed and a five-day forecast.",

    action: "Opened weather dashboard",

    result: "Weather information displayed successfully.",

    runId: runOne,
  });

  console.log("Weather memory:", unrelatedId);

  // RUN 2: RECALL PREVIOUS EXPERIENCE

  console.log("\n[RUN 2] Searching registration history...");

  const results = await searchMemory(
    "What happened after the registration form was submitted?",
    10,
    0,
  );

  console.log("\nRetrieved memories:");

  console.table(
    results.map((memory) => ({
      id: memory.id,
      score: memory.score.toFixed(4),
      goal: memory.goal,
      action: memory.action,
      result: memory.result,
    })),
  );

  // VALIDATE RETRIEVAL

  const relevantMemory = results.find(
    (memory) => memory.id === relevantId,
  );

  assert.ok(
    relevantMemory,
    "Relevant registration memory was not retrieved",
  );

  assert.ok(
    relevantMemory.score > 0,
    "Relevant memory has invalid similarity score",
  );

  console.log("\nPASS: Relevant memory retrieved.");

  // VALIDATE RELEVANCE FILTERING

  const filteredResults = await searchMemory(
    "What happened after the registration form was submitted?",
    10,
    0.25,
  );

  console.log(
    "\nResults after similarity filtering:",
    filteredResults.length,
  );

  assert.ok(
    filteredResults.length <= results.length,
    "Similarity filtering returned more records than the unfiltered search",
  );

  console.log("PASS: Similarity filtering executed.");

  console.log("\n========== MEMORY TEST COMPLETE ==========");
  console.log("Run 1: Observations stored.");
  console.log("Run 2: Relevant observations recalled.");
}

main().catch((error: unknown) => {
  console.error("Memory quality test failed:", error);
  process.exitCode = 1;
});