import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { launchBrowser } from "./browser.js";
import { observePage } from "./observe.js";
import { performAction } from "./actions.js";

import {
  createSecureContext,
  redactSecrets,
  isPotentiallyDestructiveElement,
} from "./security.js";

import {
  Guardrails,
  GuardrailError,
} from "./guardrails.js";

import {
  evaluateAssertions,
} from "./assertions.js";

import {
  attachDiagnostics,
  verifyPage,
} from "./verify.js";

// ==========================================
// 1. LOCAL TEST SERVER
// ==========================================

function startTestServer(): Promise<{
  server: Server;
  url: string;
}> {
  return new Promise((resolve, reject) => {
    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>TestPilot Automated Test</title>
        </head>
        <body>
          <h1>TestPilot Demo</h1>

          <p id="status">Waiting for test...</p>

          <button id="run-test">
            Run Test
          </button>

          <script>
            document
              .getElementById("run-test")
              .addEventListener("click", () => {
                document.getElementById("status").textContent =
                  "Test executed successfully";

                document.getElementById("run-test").remove();
              });
          </script>
        </body>
      </html>
    `;

    const server = createServer((req, res) => {
      if (req.method === "GET" && req.url === "/") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
        });

        res.end(html);
        return;
      }

      res.writeHead(404);
      res.end("Not Found");
    });

    server.once("error", reject);

    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;

      resolve({
        server,
        url: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

// ==========================================
// 2. SECURITY TESTS
// ==========================================

test("Security: redact sensitive information", () => {
  const input =
    "email=alice@example.com password=demo123";

  const output = redactSecrets(input);

  assert.ok(!output.includes("alice@example.com"));
  assert.ok(!output.includes("demo123"));

  console.log("PASS: Sensitive data redacted");
});

test("Security: detect destructive actions", () => {
  const element = {
    label: "Delete Account",
    href: null,
  };

  assert.equal(
    isPotentiallyDestructiveElement(element),
    true,
  );

  console.log("PASS: Destructive action detected");
});

test("Security: allow harmless actions", () => {
  const element = {
    label: "View Profile",
    href: null,
  };

  assert.equal(
    isPotentiallyDestructiveElement(element),
    false,
  );

  console.log("PASS: Harmless action allowed");
});

// ==========================================
// 3. GUARDRAIL TESTS
// ==========================================

test("Guardrails: detect repeated actions", () => {
  const guardrails = new Guardrails({
    maxSteps: 10,
    tokenBudget: 1000,
    actionTimeoutMs: 5000,
  });

  const action = {
    type: "wait" as const,
    ms: 500,
  };

  guardrails.beforeAction(action);
  guardrails.beforeAction(action);

  assert.throws(
    () => guardrails.beforeAction(action),
    (error: unknown) =>
      error instanceof GuardrailError &&
      error.reason === "loop_detected",
  );

  assert.equal(guardrails.getStats().steps, 2);

  console.log("PASS: Repeated action blocked");
});

test("Guardrails: enforce token budget", () => {
  const guardrails = new Guardrails({
    maxSteps: 10,
    tokenBudget: 100,
    actionTimeoutMs: 5000,
  });

  assert.throws(
    () => guardrails.addTokenUsage(80, 30),
    (error: unknown) =>
      error instanceof GuardrailError &&
      error.reason === "token_budget",
  );

  console.log("PASS: Token budget enforced");
});

test("Guardrails: enforce maximum steps", () => {
  const guardrails = new Guardrails({
    maxSteps: 2,
    tokenBudget: 1000,
    actionTimeoutMs: 5000,
  });

  guardrails.beforeAction({
    type: "wait",
    ms: 100,
  });

  guardrails.beforeAction({
    type: "wait",
    ms: 200,
  });

  assert.throws(
    () =>
      guardrails.beforeAction({
        type: "wait",
        ms: 300,
      }),
    (error: unknown) =>
      error instanceof GuardrailError &&
      error.reason === "max_steps",
  );

  console.log("PASS: Maximum steps enforced");
});

// ==========================================
// 4. PLAYWRIGHT INTEGRATION TEST
// ==========================================

test("Browser: observe, click, verify and block external navigation", async () => {
  const { server, url } = await startTestServer();

  const browser = await launchBrowser();

  let context:
    | Awaited<ReturnType<typeof createSecureContext>>["context"]
    | undefined;

  try {
    const secure = await createSecureContext(
      browser,
      url,
    );

    context = secure.context;

    const page = await context.newPage();

    const diagnostics = attachDiagnostics(page);

    // Open test application
    await page.goto(url);

    assert.equal(
      await page.title(),
      "TestPilot Automated Test",
    );

    // Observe elements
    const elements = await observePage(page);

    assert.equal(elements.length, 1);
    assert.equal(elements[0]?.id, "run-test");

    console.log("PASS: Browser observation");

    // Execute button click
    const result = await performAction(
      page,
      elements,
      {
        type: "click",
        elementIndex: 0,
      },
    );

    assert.equal(result, "Button clicked");

    // Independent verification
    const verification = await verifyPage(
      page,
      diagnostics,
    );

    assert.ok(
      verification.visibleText.includes(
        "Test executed successfully",
      ),
    );

    assert.equal(verification.elementCount, 0);

    console.log("PASS: Browser action and verification");

    // Test assertion engine
    const report = await evaluateAssertions(page, {
      mustContainText: [
        "Test executed successfully",
      ],
      hiddenSelectors: [
        "#run-test",
      ],
    });

    assert.equal(report.configured, true);
    assert.equal(report.passed, true);

    console.log("PASS: Independent assertions");

    // Test off-origin navigation blocking
    await assert.rejects(
      page.goto("https://example.com", {
        timeout: 5000,
      }),
    );

    assert.equal(page.url(), `${url}/`);

    assert.ok(
      secure.events.some(
        (event) => event.type === "blocked-request",
      ),
    );

    console.log("PASS: External navigation blocked");
  } finally {
    if (context) {
      await context.close();
    }

    await browser.close();

    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
});