import { launchBrowser } from "./browser.js";
import { observePage } from "./observe.js";
import { performAction } from "./actions.js";
import {
  createSecureContext,
  redactSecrets,
} from "./security.js";
import {
  Guardrails,
  executeGuardedAction,
} from "./guardrails.js";

async function main(): Promise<void> {
    const guardrails = new Guardrails();
  const browser = await launchBrowser();

  const secure = await createSecureContext(
    browser,
    "http://127.0.0.1:3000",
  );

  try {
    const page = await secure.context.newPage();

    await page.setContent(`
      <h1>TestPilot Security Demo</h1>

      <input type="email" placeholder="Email">

      <input type="password" placeholder="Password">

      <select>
        <option value="india">India</option>
        <option value="usa">USA</option>
      </select>

      <button id="login">Login</button>

      <p id="status">Waiting</p>
    `);

    let elements = await observePage(page);

    console.log("Observed:", elements.length);

    console.log(await performAction(page, elements, {
      type: "fill",
      elementIndex: 0,
      text: "test@example.com",
    }));

    elements = await observePage(page);

    console.log(await performAction(page, elements, {
      type: "fill",
      elementIndex: 1,
      text: "demo-password",
    }));

    elements = await observePage(page);

    console.log(await performAction(page, elements, {
      type: "select",
      elementIndex: 2,
      value: "india",
    }));

    elements = await observePage(page);

    console.log(await performAction(page, elements, {
      type: "click",
      elementIndex: 3,
    }));

    // Test off-origin navigation blocking.
    try {
      await page.goto("https://example.com", {
        timeout: 3000,
      });
    } catch {
      console.log("External navigation blocked.");
    }

    console.log("Current URL:", page.url());

    // Test secret redaction.
    console.log(
      "Redaction:",
      redactSecrets(
        "email=alice@example.com password=demo123",
      ),
    );

    console.log("\nSECURITY EVENTS:");
    console.table(secure.events);
  } finally {
    await secure.context.close();
    await browser.close();
  }
}

main().catch(console.error);