import type { Page } from "playwright";
import { observePage } from "./observe.js";
import { redactSecrets } from "./security.js";

export interface PageDiagnostics {
  consoleErrors: string[];
  pageErrors: string[];
}

export interface VerificationResult {
  url: string;
  title: string;
  elementCount: number;
  visibleText: string;
  consoleErrors: string[];
  pageErrors: string[];
}

export function attachDiagnostics(page: Page): PageDiagnostics {
  const diagnostics: PageDiagnostics = {
    consoleErrors: [],
    pageErrors: [],
  };

  page.on("console", (message) => {
    if (message.type() === "error") {
      diagnostics.consoleErrors.push(
        redactSecrets(message.text()).slice(0, 300),
      );
    }
  });

  page.on("pageerror", (error) => {
    diagnostics.pageErrors.push(
      redactSecrets(error.message).slice(0, 300),
    );
  });

  return diagnostics;
}

export async function verifyPage(
  page: Page,
  diagnostics: PageDiagnostics,
): Promise<VerificationResult> {
  const elements = await observePage(page);

  const visibleText = await page
    .locator("body")
    .innerText()
    .catch(() => "");

  return {
    url: page.url(),
    title: redactSecrets(await page.title()).slice(0, 200),

    elementCount: elements.length,

    visibleText: redactSecrets(visibleText).slice(0, 3000),

    consoleErrors: [...diagnostics.consoleErrors],
    pageErrors: [...diagnostics.pageErrors],
  };
}