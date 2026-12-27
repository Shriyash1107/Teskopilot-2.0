import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { launchBrowser } from "./browser.js";
import { createSecureContext } from "./security.js";
import { observePage } from "./observe.js";
import { performAction } from "./actions.js";
import { evaluateAssertions } from "./assertions.js";

const HOME_HTML = `
<!DOCTYPE html>
<html>
<head>
  <title>TestPilot Advanced Demo</title>
</head>
<body>
  <h1>Welcome to TestPilot</h1>

  <p>Advanced website testing application.</p>

  <a id="open-register" href="/register">
    Open Registration
  </a>
</body>
</html>
`;

const REGISTER_HTML = `
<!DOCTYPE html>
<html>
<head>
  <title>Registration Page</title>
</head>
<body>
  <h1>Create Your Account</h1>

  <form id="registration-form">
    <label for="name">Full Name</label>
    <input
      id="name"
      name="name"
      type="text"
      placeholder="Enter full name"
      required
    />

    <label for="email">Email</label>
    <input
      id="email"
      name="email"
      type="email"
      placeholder="Enter email"
      required
    />

    <label for="plan">Account Type</label>
    <select id="plan" name="plan" required>
      <option value="">Select account type</option>
      <option value="basic">Basic</option>
      <option value="advanced">Advanced</option>
    </select>

    <button id="submit" type="submit">
      Register
    </button>
  </form>

  <p id="feedback" aria-live="polite"></p>

  <script>
    document
      .getElementById("registration-form")
      .addEventListener("submit", async (event) => {
        event.preventDefault();

        const form = event.target;

        const payload = {
          name: form.name.value,
          email: form.email.value,
          plan: form.plan.value
        };

        try {
          const response = await fetch("/api/register", {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
          });

          const result = await response.json();

          if (!response.ok) {
            document.getElementById("feedback").textContent =
              result.error;
            return;
          }

          document.getElementById("feedback").textContent =
            result.message;

          form.hidden = true;
        } catch {
          document.getElementById("feedback").textContent =
            "Registration request failed";
        }
      });
  </script>
</body>
</html>
`;

async function startServer(): Promise<{
  server: Server;
  url: string;
}> {
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
      });
      res.end(HOME_HTML);
      return;
    }

    if (req.method === "GET" && req.url === "/register") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
      });
      res.end(REGISTER_HTML);
      return;
    }

    if (req.method === "POST" && req.url === "/api/register") {
      try {
        const chunks: Buffer[] = [];

        for await (const chunk of req) {
          chunks.push(Buffer.from(chunk));
        }

        const body = JSON.parse(
          Buffer.concat(chunks).toString("utf8"),
        ) as {
          name?: string;
          email?: string;
          plan?: string;
        };

        const valid =
          typeof body.name === "string" &&
          body.name.trim().length >= 2 &&
          typeof body.email === "string" &&
          /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email) &&
          ["basic", "advanced"].includes(body.plan ?? "");

        if (!valid) {
          res.writeHead(400, {
            "Content-Type": "application/json",
          });

          res.end(JSON.stringify({
            error: "Invalid registration details",
          }));

          return;
        }

        res.writeHead(200, {
          "Content-Type": "application/json",
        });

        res.end(JSON.stringify({
          message: "Registration completed successfully",
        }));

        return;
      } catch {
        res.writeHead(400, {
          "Content-Type": "application/json",
        });

        res.end(JSON.stringify({
          error: "Invalid request",
        }));

        return;
      }
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);

    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });

  const address = server.address() as AddressInfo;

  return {
    server,
    url: `http://127.0.0.1:${address.port}`,
  };
}

function getElementIndex(
  elements: Awaited<ReturnType<typeof observePage>>,
  id: string,
): number {
  const index = elements.findIndex(
    (element) => element.id === id,
  );

  if (index < 0) {
    throw new Error(`Element not found: ${id}`);
  }

  return index;
}

async function main(): Promise<void> {
  const { server, url } = await startServer();

  const browser = await launchBrowser();

  let context:
    | Awaited<ReturnType<typeof createSecureContext>>["context"]
    | undefined;

  try {
    console.log("\n========== ADVANCED TEST ==========");

    const secure = await createSecureContext(browser, url);

    context = secure.context;

    const page = await context.newPage();

    // STEP 1: OPEN HOME PAGE

    console.log("\n[TEST 1] Opening homepage...");

    await page.goto(url);

    let elements = await observePage(page);

    const linkIndex = getElementIndex(
      elements,
      "open-register",
    );

    // STEP 2: MULTI-PAGE NAVIGATION

    console.log("[TEST 2] Navigating to registration...");

    const navigation = page.waitForURL(`${url}/register`);

    await performAction(page, elements, {
      type: "click",
      elementIndex: linkIndex,
    });

    await navigation;

    assertPage(
      page.url() === `${url}/register`,
      "Registration navigation failed",
    );

    // STEP 3: FILL NAME

    console.log("[TEST 3] Filling name...");

    elements = await observePage(page);

    await performAction(page, elements, {
      type: "fill",
      elementIndex: getElementIndex(elements, "name"),
      text: "TestPilot User",
    });

    // STEP 4: FILL EMAIL

    console.log("[TEST 4] Filling email...");

    elements = await observePage(page);

    await performAction(page, elements, {
      type: "fill",
      elementIndex: getElementIndex(elements, "email"),
      text: "tester@example.com",
    });

    // STEP 5: SELECT DROPDOWN

    console.log("[TEST 5] Selecting account type...");

    elements = await observePage(page);

    await performAction(page, elements, {
      type: "select",
      elementIndex: getElementIndex(elements, "plan"),
      value: "advanced",
    });

    // STEP 6: SUBMIT REGISTRATION

    console.log("[TEST 6] Submitting registration...");

    elements = await observePage(page);

    await performAction(page, elements, {
      type: "click",
      elementIndex: getElementIndex(elements, "submit"),
    });

    // STEP 7: WAIT FOR ASYNC API RESPONSE

    console.log("[TEST 7] Waiting for API response...");

    await page.waitForFunction(() => {
      return document
        .querySelector("#feedback")
        ?.textContent
        ?.includes("Registration completed successfully");
    }, undefined, {
      timeout: 5000,
    });

    // STEP 8: INDEPENDENT ASSERTIONS

    console.log("[TEST 8] Running assertions...");

    const report = await evaluateAssertions(page, {
      mustContainText: [
        "Registration completed successfully",
      ],

      hiddenSelectors: [
        "#registration-form",
      ],
    });

    console.table(report.checks);

    assertPage(report.passed, "Registration assertions failed");

    console.log("\n========== ADVANCED TEST REPORT ==========");

    console.log("Outcome: PASS");
    console.log("Navigation: PASS");
    console.log("Form filling: PASS");
    console.log("Dropdown selection: PASS");
    console.log("API submission: PASS");
    console.log("Independent assertions: PASS");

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
}

function assertPage(
  condition: boolean,
  message: string,
): void {
  if (!condition) {
    throw new Error(message);
  }
}

main().catch((error: unknown) => {
  console.error("\nADVANCED TEST FAILED:", error);
  process.exitCode = 1;
});