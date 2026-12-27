import type { Page } from "playwright";

export interface ObservedElement {
  index: number;
  selectorIndex: number;
  tag: string;
  role: string | null;
  type: string | null;
  label: string;
  placeholder: string | null;
  name: string | null;
  id: string | null;
  href: string | null;
  disabled: boolean;
}

export const INTERACTIVE_SELECTOR = [
  "button",
  "input",
  "textarea",
  "select",
  "a[href]",
  "[role='button']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export async function observePage(
  page: Page,
): Promise<ObservedElement[]> {
  return page
    .locator(INTERACTIVE_SELECTOR)
    .evaluateAll((elements) => {
      const visibleElements = elements
        .map((node, selectorIndex) => ({
          node,
          selectorIndex,
        }))
        .filter(({ node }) => {
          const element = node as HTMLElement;
          const style = window.getComputedStyle(element);
          const rect = element.getBoundingClientRect();

          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            rect.width > 0 &&
            rect.height > 0
          );
        });

      return visibleElements.slice(0, 100).map(
        ({ node, selectorIndex }, index) => {
          const element = node as HTMLElement;
          const anchor =
            element instanceof HTMLAnchorElement ? element : null;

          const associatedLabel = element.id
            ? document.querySelector(
                `label[for="${CSS.escape(element.id)}"]`,
              )?.textContent
            : null;

          const label =
            element.getAttribute("aria-label") ||
            associatedLabel ||
            element.getAttribute("title") ||
            element.textContent ||
            "";

          return {
            index,
            selectorIndex,
            tag: element.tagName.toLowerCase(),
            role: element.getAttribute("role"),
            type: element.getAttribute("type"),
            label: label.trim().replace(/\s+/g, " ").slice(0, 150),
            placeholder: element.getAttribute("placeholder"),
            name: element.getAttribute("name"),
            id: element.id || null,
            href: anchor
              ? new URL(anchor.href).origin +
                new URL(anchor.href).pathname
              : null,
            disabled:
              (element as HTMLInputElement).disabled ||
              element.getAttribute("aria-disabled") === "true",
          };
        },
      );
    });
}