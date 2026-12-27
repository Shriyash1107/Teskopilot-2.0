import type { Page } from "playwright";
import { z } from "zod";

const AssertionsSchema = z.object({
  mustContainText: z.array(z.string().min(1).max(500)).max(20).optional(),

  mustNotContainText: z.array(z.string().min(1).max(500)).max(20).optional(),

  visibleSelectors: z.array(z.string().min(1).max(300)).max(20).optional(),

  hiddenSelectors: z.array(z.string().min(1).max(300)).max(20).optional(),
}).strict();

export type AgentAssertions = z.infer<typeof AssertionsSchema>;

export interface AssertionCheck {
  name: string;
  passed: boolean;
  details: string;
}

export interface AssertionReport {
  configured: boolean;
  passed: boolean;
  checks: AssertionCheck[];
}

export async function evaluateAssertions(
  page: Page,
  assertions?: AgentAssertions,
): Promise<AssertionReport> {
  if (!assertions) {
    return {
      configured: false,
      passed: false,
      checks: [],
    };
  }

  const parsed = AssertionsSchema.safeParse(assertions);

  if (!parsed.success) {
    throw new Error(
      `Invalid assertions: ${parsed.error.message}`,
    );
  }

  const config = parsed.data;

  const hasChecks = Object.values(config).some(
    (items) => items !== undefined && items.length > 0,
  );

  if (!hasChecks) {
    return {
      configured: false,
      passed: false,
      checks: [],
    };
  }

  const pageText = await page.locator("body").innerText();
  const normalizedText = pageText.toLowerCase();

  const checks: AssertionCheck[] = [];

  // Required text
  for (const text of config.mustContainText ?? []) {
    const passed = normalizedText.includes(text.toLowerCase());

    checks.push({
      name: `Text exists: ${text}`,
      passed,
      details: passed ? "Text found" : "Required text missing",
    });
  }

  // Forbidden text
  for (const text of config.mustNotContainText ?? []) {
    const found = normalizedText.includes(text.toLowerCase());

    checks.push({
      name: `Text absent: ${text}`,
      passed: !found,
      details: found ? "Forbidden text found" : "Text absent",
    });
  }

  // Visible selectors
  for (const selector of config.visibleSelectors ?? []) {
    const locator = page.locator(selector);
    const count = await locator.count();

    let visible = false;

    for (let i = 0; i < count; i++) {
      if (await locator.nth(i).isVisible()) {
        visible = true;
        break;
      }
    }

    checks.push({
      name: `Visible: ${selector}`,
      passed: visible,
      details: visible ? "Element visible" : "Element not visible",
    });
  }

  // Hidden selectors
  for (const selector of config.hiddenSelectors ?? []) {
    const locator = page.locator(selector);
    const count = await locator.count();

    let visible = false;

    for (let i = 0; i < count; i++) {
      if (await locator.nth(i).isVisible()) {
        visible = true;
        break;
      }
    }

    checks.push({
      name: `Hidden: ${selector}`,
      passed: !visible,
      details: visible ? "Element still visible" : "Element hidden",
    });
  }

  return {
    configured: true,
    passed: checks.length > 0 && checks.every((check) => check.passed),
    checks,
  };
}