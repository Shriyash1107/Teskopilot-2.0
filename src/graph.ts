
import {
  Annotation,
  END,
  START,
  StateGraph,
} from "@langchain/langgraph";

import { randomUUID } from "node:crypto";

import type {
  Browser,
  BrowserContext,
  Page,
} from "playwright";

import {
  createSecureContext,
  redactSecrets,
} from "./security.js";

import {
  observePage,
  type ObservedElement,
} from "./observe.js";

import {
  planNextAction,
  type PlannerResult,
  type AgentDecision,
} from "./llm.js";

import {
  Guardrails,
  GuardrailError,
  executeGuardedAction,
} from "./guardrails.js";

import {
  attachDiagnostics,
  verifyPage,
  type PageDiagnostics,
  type VerificationResult,
} from "./verify.js";

import {
  searchMemory,
  saveMemory,
  type MemoryRecord,
} from "./memory.js";

import {
  evaluateAssertions,
  type AgentAssertions,
  type AssertionReport,
} from "./assertions.js";

// ==========================================
// 1. PUBLIC TYPES
// ==========================================

export interface AgentConfig {
  targetUrl: string;
  goal: string;
  assertions?: AgentAssertions;
}

export interface AgentHistory {
  step: number;
  action: string;
  rationale: string;
  verification?: VerificationResult;
  assertions?: AssertionReport;
}

export interface AgentResult {
  success: boolean;
  outcome: "PASS" | "FAIL" | "INCONCLUSIVE";
  endReason: string;
  history: AgentHistory[];
  stats: ReturnType<Guardrails["getStats"]>;
  assertions: AssertionReport;
  error?: string;
}

// ==========================================
// 2. SHARED GRAPH STATE
// ==========================================

const AgentState = Annotation.Root({
  browser: Annotation<Browser>,
  config: Annotation<AgentConfig>,
  runId: Annotation<string>,
  guardrails: Annotation<Guardrails>,

  memoryRecalled: Annotation<boolean>,

  context: Annotation<BrowserContext | undefined>,
  page: Annotation<Page | undefined>,
  diagnostics: Annotation<PageDiagnostics | undefined>,

  recalledMemories: Annotation<MemoryRecord[]>,
  elements: Annotation<ObservedElement[]>,
  pageText: Annotation<string>,

  plan: Annotation<PlannerResult | undefined>,

  actionResult: Annotation<string>,
  actionDescription: Annotation<string>,

  verification: Annotation<VerificationResult | undefined>,
  assertionReport: Annotation<AssertionReport>,

  previousActions: Annotation<string[]>,
  history: Annotation<AgentHistory[]>,

  shouldStop: Annotation<boolean>,
  failureMessage: Annotation<string | undefined>,
});

type GraphState = typeof AgentState.State;

// ==========================================
// 3. COMMON HELPERS
// ==========================================

function describeAction(decision: AgentDecision): string {
  switch (decision.type) {
    case "click":
      return `Clicked element ${decision.elementIndex}`;

    case "fill":
      return `Filled element ${decision.elementIndex}`;

    case "select":
      return `Selected option in element ${decision.elementIndex}`;

    case "wait":
      return `Waited ${decision.ms}ms`;

    case "done":
      return `Finished: ${decision.reason}`;
  }
}

function emptyAssertionReport(): AssertionReport {
  return {
    configured: false,
    passed: false,
    checks: [],
  };
}

function handleFailure(
  state: GraphState,
  error: unknown,
) {
  const reason =
    error instanceof GuardrailError
      ? error.reason
      : "error";

  state.guardrails.markStopped(reason);

  const message =
    error instanceof Error
      ? redactSecrets(error.message)
      : "Unknown graph node error";

  console.error("[GRAPH] Node failed:", message);

  return {
    shouldStop: true,
    failureMessage: message,
  };
}

// ==========================================
// 4. NODE 1 — LAUNCH
// ==========================================

async function launchNode(state: GraphState) {
  let context: BrowserContext | undefined;

  try {
    if (!state.config.goal.trim()) {
      throw new Error("Testing goal cannot be empty");
    }

    if (state.config.goal.length > 1000) {
      throw new Error("Testing goal exceeds 1000 characters");
    }

    console.log("\n[NODE 1: LAUNCH] Starting browser...");

    const secure = await createSecureContext(
      state.browser,
      state.config.targetUrl,
    );

    context = secure.context;

    const page = await context.newPage();

    page.setDefaultTimeout(
      state.guardrails.config.actionTimeoutMs,
    );

    const diagnostics = attachDiagnostics(page);

    await page.goto(state.config.targetUrl, {
      waitUntil: "domcontentloaded",
      timeout: state.guardrails.config.actionTimeoutMs,
    });

    console.log("[LAUNCH] Browser ready:", page.url());

    // Check the initial page.
    const assertions = await evaluateAssertions(
      page,
      state.config.assertions,
    );

    if (assertions.configured && assertions.passed) {
      state.guardrails.markDone();

      return {
        context,
        page,
        diagnostics,
        assertionReport: assertions,
        shouldStop: true,
      };
    }

    return {
      context,
      page,
      diagnostics,
      assertionReport: assertions,
    };
  } catch (error) {
    if (context) {
      await context.close().catch(() => {});
    }

    return handleFailure(state, error);
  }
}

// ==========================================
// 5. NODE 2 — OBSERVE
// ==========================================

async function observeNode(state: GraphState) {
  if (state.shouldStop) {
    return {};
  }

  try {
    if (!state.page) {
      throw new Error("Browser page is unavailable");
    }

    console.log("\n[NODE 2: OBSERVE] Inspecting webpage...");

    // Always observe the current page.
    const elements = await observePage(state.page);

    const pageText = await state.page
      .locator("body")
      .innerText()
      .catch(() => "");

    console.log("[OBSERVE] Elements:", elements.length);

    console.log(
      "[OBSERVE] Text:",
      redactSecrets(pageText).slice(0, 400),
    );

    return {
      elements,
      pageText,
    };
  } catch (error) {
    return handleFailure(state, error);
  }
}

// ==========================================
// 6. NODE 3 — RECALL
// ==========================================

async function recallNode(state: GraphState) {
  // Retrieve memories only once per execution.
  if (state.shouldStop || state.memoryRecalled) {
    return {};
  }

  console.log("\n[NODE 3: RECALL] Searching Qdrant...");

  try {
    const memories = await searchMemory(
      `Goal: ${state.config.goal}\nTarget: ${state.config.targetUrl}`,
      5,
    );

    console.log("[RECALL] Memories found:", memories.length);

    return {
      recalledMemories: memories,
      memoryRecalled: true,
    };
  } catch (error) {
    console.warn("[RECALL] Memory unavailable:", error);

    return {
      recalledMemories: [],
      memoryRecalled: true,
    };
  }
}

// ==========================================
// 7. NODE 4 — PLAN
// ==========================================

async function planNode(state: GraphState) {
  if (state.shouldStop) {
    return {};
  }

  try {
    if (!state.page) {
      throw new Error("Browser page unavailable during planning");
    }

    console.log("\n[NODE 4: PLAN] Asking Groq...");

    const plan = await planNextAction({
      goal: state.config.goal,
      url: state.page.url(),
      title: await state.page.title(),
      elements: state.elements,
      pageText: state.pageText,
      previousActions: state.previousActions,

      memories: state.recalledMemories.map((memory) => ({
        goal: memory.goal,
        url: memory.url,
        action: memory.action,
        result: memory.result,
        score: memory.score,
      })),
    });

    // Track actual Groq token usage.
    state.guardrails.addTokenUsage(
      plan.usage.inputTokens,
      plan.usage.outputTokens,
    );

    console.log("[PLAN] Decision:", plan.decision);
    console.log("[PLAN] Rationale:", plan.rationale);

    // Independently validate completion.
    if (plan.decision.type === "done") {
      const assertions = await evaluateAssertions(
        state.page,
        state.config.assertions,
      );

      if (assertions.configured && !assertions.passed) {
        state.guardrails.markStopped("assertion_failed");

        return {
          plan,
          assertionReport: assertions,
          shouldStop: true,
          failureMessage:
            "Agent declared completion before assertions passed.",
        };
      }

      state.guardrails.markDone();

      return {
        plan,
        assertionReport: assertions,
        shouldStop: true,
      };
    }

    return {
      plan,
    };
  } catch (error) {
    return handleFailure(state, error);
  }
}

// ==========================================
// 8. NODE 5 — ACT
// ==========================================

async function actNode(state: GraphState) {
  if (state.shouldStop) {
    return {};
  }

  try {
    if (!state.page || !state.plan) {
      throw new Error("Missing page or planner decision");
    }

    const decision = state.plan.decision;

    if (decision.type === "done") {
      throw new Error("Cannot execute a done decision");
    }

    console.log("\n[NODE 5: ACT] Executing action...");

    const actionResult = await executeGuardedAction(
      state.page,
      state.elements,
      decision,
      state.guardrails,
    );

    const actionDescription = describeAction(decision);

    console.log("[ACT] Result:", actionResult);

    return {
      actionResult,
      actionDescription,
    };
  } catch (error) {
    return handleFailure(state, error);
  }
}

// ==========================================
// 9. NODE 6 — VERIFY
// ==========================================

async function verifyNode(state: GraphState) {
  if (state.shouldStop) {
    return {};
  }

  try {
    if (!state.page || !state.diagnostics) {
      throw new Error("Verification context unavailable");
    }

    console.log("\n[NODE 6: VERIFY] Checking browser state...");

    const verification = await verifyPage(
      state.page,
      state.diagnostics,
    );

    // Observe the page again AFTER the action.
    const updatedElements = await observePage(state.page);

    const assertions = await evaluateAssertions(
      state.page,
      state.config.assertions,
    );

    const historyEntry: AgentHistory = {
      step: state.guardrails.getStats().steps,
      action: state.actionDescription,
      rationale: state.plan?.rationale ?? "",
      verification,
      assertions,
    };

    const previousAction =
      `Action: ${state.actionDescription}. ` +
      `Result: ${state.actionResult}. ` +
      `Page title: ${verification.title}. ` +
      `Visible text: ${verification.visibleText}. ` +
      `Interactive elements: ${verification.elementCount}. ` +
      `Assertions passed: ${assertions.passed}.`;

    if (assertions.configured && assertions.passed) {
      state.guardrails.markDone();

      console.log("[VERIFY] All independent assertions passed.");
    } else if (
      state.guardrails.getStats().steps >=
      state.guardrails.config.maxSteps
    ) {
      state.guardrails.markStopped("max_steps");
    }

    console.log("[VERIFY] Assertions:", assertions);

    return {
      // Update graph state with fresh elements.
      elements: updatedElements,
      verification,
      assertionReport: assertions,

      history: [
        ...state.history,
        historyEntry,
      ],

      previousActions: [
        ...state.previousActions,
        previousAction,
      ],

      shouldStop:
        state.guardrails.getStats().endReason !== null,
    };
  } catch (error) {
    return handleFailure(state, error);
  }
}

// ==========================================
// 10. NODE 7 — REMEMBER
// ==========================================

async function rememberNode(state: GraphState) {
  if (!state.verification) {
    return {};
  }

  console.log("\n[NODE 7: REMEMBER] Saving observation...");

  try {
    // Use the fresh elements returned by verifyNode.
    const summary = [
      `Page title: ${state.verification.title}`,

      `Visible text: ${state.verification.visibleText}`,

      `Interactive elements: ${
        state.elements
          .slice(0, 50)
          .map(
            (element) =>
              `${element.index}: ${element.tag} - ${element.label}`,
          )
          .join("; ")
      }`,

      `Assertions: ${
        state.assertionReport.checks
          .map(
            (check) =>
              `${check.name}: ${check.passed}`,
          )
          .join("; ")
      }`,

      `Console errors: ${
        state.verification.consoleErrors.join("; ")
      }`,

      `Page errors: ${
        state.verification.pageErrors.join("; ")
      }`,
    ].join("\n");

    const memoryId = await saveMemory({
      goal: state.config.goal,
      url: state.verification.url,
      summary,
      action: state.actionDescription,
      result: state.actionResult,
      runId: state.runId,
    });

    console.log("[REMEMBER] Saved:", memoryId);
  } catch (error) {
    console.warn("[REMEMBER] Storage unavailable:", error);
  }

  return {};
}

// ==========================================
// 11. NODE 8 — REPORT
// ==========================================

async function reportNode(state: GraphState) {
  const stats = state.guardrails.getStats();
  const assertions = state.assertionReport;

  const outcome: AgentResult["outcome"] =
    !assertions.configured
      ? "INCONCLUSIVE"
      : assertions.passed && stats.endReason === "done"
        ? "PASS"
        : "FAIL";

  console.log("\n========== TESTPILOT REPORT ==========");

  console.log("Run ID:", state.runId);
  console.log("Outcome:", outcome);
  console.log("End reason:", stats.endReason);
  console.log("Steps:", stats.steps);
  console.log("Tokens:", stats.tokensUsed);
  console.log("Memories recalled:", state.recalledMemories.length);

  console.table(assertions.checks);

  return {};
}

// ==========================================
// 12. CONDITIONAL ROUTING
// ==========================================

function routePlan(
  state: GraphState,
): "act" | "report" {
  return state.shouldStop ? "report" : "act";
}

function routeAct(
  state: GraphState,
): "verify" | "report" {
  return state.shouldStop ? "report" : "verify";
}

function routeVerify(
  state: GraphState,
): "remember" | "report" {
  return state.failureMessage ? "report" : "remember";
}

function routeRemember(
  state: GraphState,
): "observe" | "report" {
  return (
    state.shouldStop ||
    state.guardrails.getStats().endReason !== null
  )
    ? "report"
    : "observe";
}

// ==========================================
// 13. BUILD LANGGRAPH STATE GRAPH
// ==========================================

export const agentGraph = new StateGraph(AgentState)

  .addNode("launch", launchNode)
  .addNode("observe", observeNode)
  .addNode("recall", recallNode)
  .addNode("planning", planNode)
  .addNode("act", actNode)
  .addNode("verify", verifyNode)
  .addNode("remember", rememberNode)
  .addNode("report", reportNode)

  // Initial flow
  .addEdge(START, "launch")
  .addEdge("launch", "observe")
  .addEdge("observe", "recall")
  .addEdge("recall", "planning")

  // Planning route
  .addConditionalEdges("planning", routePlan, {
    act: "act",
    report: "report",
  })

  // Action route
  .addConditionalEdges("act", routeAct, {
    verify: "verify",
    report: "report",
  })

  // Verification route
  .addConditionalEdges("verify", routeVerify, {
    remember: "remember",
    report: "report",
  })

  // Memory route and observation loop
  .addConditionalEdges("remember", routeRemember, {
    observe: "observe",
    report: "report",
  })

  .addEdge("report", END)

  .compile();

// ==========================================
// 14. PUBLIC AGENT RUNNER
// ==========================================

export async function runAgent(
  browser: Browser,
  config: AgentConfig,
): Promise<AgentResult> {
  const guardrails = new Guardrails();
  const runId = randomUUID();

  const initialState: GraphState = {
    browser,
    config,
    runId,
    guardrails,

    memoryRecalled: false,

    context: undefined,
    page: undefined,
    diagnostics: undefined,

    recalledMemories: [],
    elements: [],
    pageText: "",

    plan: undefined,

    actionResult: "",
    actionDescription: "",

    verification: undefined,
    assertionReport: emptyAssertionReport(),

    previousActions: [],
    history: [],

    shouldStop: false,
    failureMessage: undefined,
  };

  console.log("\n[LANGGRAPH] Invoking compiled 8-node graph...");

  let finalState: GraphState = initialState;

  try {
    finalState = await agentGraph.invoke(
      initialState,
      {
        recursionLimit: 200,
      },
    );
  } catch (error: unknown) {
    const reason =
      error instanceof GuardrailError
        ? error.reason
        : "error";

    guardrails.markStopped(reason);

    const message =
      error instanceof Error
        ? redactSecrets(error.message)
        : "LangGraph execution failed.";

    finalState = {
      ...initialState,
      failureMessage: message,
      shouldStop: true,
    };

    console.error("[LANGGRAPH] Execution failed:", message);
  } finally {
    if (finalState.context) {
      await finalState.context.close().catch(() => {});
    }
  }

  // Final result
  const stats = guardrails.getStats();
  const assertions = finalState.assertionReport;

  const outcome: AgentResult["outcome"] =
    !assertions.configured
      ? "INCONCLUSIVE"
      : assertions.passed && stats.endReason === "done"
        ? "PASS"
        : "FAIL";

  console.log("\n========== FINAL RESULT ==========");

  console.log("Outcome:", outcome);
  console.log("End reason:", stats.endReason);
  console.log("Steps:", stats.steps);
  console.log("Tokens:", stats.tokensUsed);

  return {
    success: outcome === "PASS",
    outcome,
    endReason: stats.endReason ?? "error",
    history: finalState.history,
    stats,
    assertions,

    ...(finalState.failureMessage
      ? { error: finalState.failureMessage }
      : {}),
  };
}
