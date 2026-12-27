import type { Page } from "playwright";

import {
  INTERACTIVE_SELECTOR,
  type ObservedElement,
} from "./observe.js";

import {
  isPotentiallyDestructiveElement,
} from "./security.js";

export type BrowserAction =
  | { type: "click"; elementIndex: number }
  | { type: "fill"; elementIndex: number; text: string }
  | { type: "select"; elementIndex: number; value: string }
  | { type: "wait"; ms: number };

export async function performAction(
  page: Page,
  observed: ObservedElement[],
  action: BrowserAction,
): Promise<string> {
  if (action.type === "wait") {
    if (
      !Number.isInteger(action.ms) ||
      action.ms < 0 ||
      action.ms > 10000
    ) {
      throw new Error("Invalid wait duration");
    }

    await page.waitForTimeout(action.ms);
    return `Waited ${action.ms}ms`;
  }

  if (
    !Number.isInteger(action.elementIndex) ||
    action.elementIndex < 0 ||
    action.elementIndex >= observed.length
  ) {
    throw new Error("Invalid element index");
  }

  const element = observed[action.elementIndex];

  if (!element) {
    throw new Error("Observed element not found");
  }

  if (element.disabled) {
    throw new Error("Element is disabled");
  }

  const locator = page
    .locator(INTERACTIVE_SELECTOR)
    .nth(element.selectorIndex);

  if (
    !(await locator.isVisible()) ||
    !(await locator.isEnabled())
  ) {
    throw new Error("Element is not actionable");
  }

  const current = await locator.evaluate((el) => {
    const anchor =
      el instanceof HTMLAnchorElement ? el : null;

    return {
      tag: el.tagName.toLowerCase(),
      id: el.id || null,
      type: el.getAttribute("type"),
      href: anchor
        ? `${new URL(anchor.href).origin}${new URL(anchor.href).pathname}`
        : null,
    };
  });

  if (
    current.tag !== element.tag ||
    current.id !== element.id ||
    current.type !== element.type ||
    current.href !== element.href
  ) {
    throw new Error("Element changed since observation");
  }

  switch (action.type) {
    case "click": {
      const isButton =
        element.tag === "button" ||
        element.role === "button" ||
        (
          element.tag === "input" &&
          ["button", "submit"].includes(element.type ?? "")
        );

      const isLink =
        element.tag === "a" &&
        element.href !== null;

      if (!isButton && !isLink) {
        throw new Error(
          "Click is only allowed on buttons and links",
        );
      }

      if (isLink) {
        let destination: URL;

        try {
          destination = new URL(element.href!, page.url());
        } catch {
          throw new Error("Invalid link destination");
        }

        const currentOrigin = new URL(page.url()).origin;

        if (destination.origin !== currentOrigin) {
          throw new Error("Off-origin link navigation blocked");
        }
      }

      if (isPotentiallyDestructiveElement(element)) {
        throw new Error("Potentially destructive action blocked");
      }

      await locator.click({ timeout: 5000 });

      return isLink ? "Link clicked" : "Button clicked";
    }

    case "fill": {
      const isFillable =
        element.tag === "textarea" ||
        (
          element.tag === "input" &&
          [
            "text",
            "email",
            "search",
            "url",
            "tel",
            "number",
          ].includes(element.type || "text")
        );

      if (!isFillable) {
        throw new Error("Element is not a supported text input");
      }

      if (action.text.length > 500) {
        throw new Error("Input exceeds maximum length");
      }

      await locator.fill(action.text, {
        timeout: 5000,
      });

      return "Input filled";
    }

    case "select": {
      if (element.tag !== "select") {
        throw new Error("Element is not a dropdown");
      }

      if (action.value.length > 100) {
        throw new Error("Invalid option value");
      }

      await locator.selectOption(action.value, {
        timeout: 5000,
      });

      return "Dropdown option selected";
    }
  }
}