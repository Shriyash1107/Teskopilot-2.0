import { planNextAction } from "./llm.js";
import type { ObservedElement } from "./observe.js";

async function main(): Promise<void> {
  const elements: ObservedElement[] = [
    {
      index: 0,
      selectorIndex: 0,
      tag: "button",
      role: null,
      type: null,
      label: "Login",
      placeholder: null,
      name: null,
      id: "login",
      href: null,
      disabled: false,
    },
  ];

  const result = await planNextAction({
    goal: "Find and click the Login button. Do not enter credentials.",
    url: "http://127.0.0.1:3000/",
    title: "TestPilot Demo",
    elements,
  });

  console.log("\nCLAUDE DECISION:");
  console.log(result.decision);

  console.log("\nRATIONALE:");
  console.log(result.rationale);

  console.log("\nTOKEN USAGE:");
  console.log(result.usage);
}

main().catch((error: unknown) => {
  console.error("Planner failed:", error);
  process.exitCode = 1;
});