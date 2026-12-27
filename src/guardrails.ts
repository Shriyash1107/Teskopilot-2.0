import type { Page } from "playwright";
import {
  performAction,
  type BrowserAction,
} from "./actions.js";
import type { ObservedElement } from "./observe.js";

export type EndReason =
  | "done"
  | "max_steps"
  | "token_budget"
  | "loop_detected"
  | "timeout"
  | "assertion_failed"
  | "error";

export interface GuardrailConfig {
  maxSteps: number;
  tokenBudget: number;
  actionTimeoutMs: number;
}

const DEFAULTS: GuardrailConfig = {
  maxSteps: 15,
  tokenBudget: 30000,
  actionTimeoutMs: 10000,
};

function readEnv(name: string, fallback: number): number {
  const raw = process.env[name];

  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }

  const value = Number(raw);

  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Invalid configuration: ${name}`);
  }

  return value;
}

export class GuardrailError extends Error {
  constructor(
    public readonly reason: EndReason,
    message: string,
  ) {
    super(message);
    this.name = "GuardrailError";
  }
}

export class Guardrails {
  readonly config: GuardrailConfig;

  private steps = 0;
  private tokensUsed = 0;
  private actionCounts = new Map<string, number>();
  private endReason: EndReason | null = null;

  constructor(config: Partial<GuardrailConfig> = {}) {
    this.config = {
      maxSteps: readEnv("MAX_STEPS", DEFAULTS.maxSteps),
      tokenBudget: readEnv("TOKEN_BUDGET", DEFAULTS.tokenBudget),
      actionTimeoutMs: readEnv(
        "ACTION_TIMEOUT_MS",
        DEFAULTS.actionTimeoutMs,
      ),
      ...config,
    };

    for (const [key, value] of Object.entries(this.config)) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`Invalid guardrail setting: ${key}`);
      }
    }
  }

  private stop(reason: EndReason, message: string): never {
    this.endReason = reason;
    throw new GuardrailError(reason, message);
  }

  beforeAction(action: BrowserAction): void {
    if (this.endReason !== null) {
      throw new GuardrailError(
        this.endReason,
        "Test execution has already stopped",
      );
    }

    if (this.steps >= this.config.maxSteps) {
      this.stop("max_steps", "Maximum test steps reached");
    }

    const fingerprint = JSON.stringify(action);
    const count = (this.actionCounts.get(fingerprint) ?? 0) + 1;

    this.actionCounts.set(fingerprint, count);

    if (count >= 3) {
      this.stop(
        "loop_detected",
        "Same action repeated three times",
      );
    }

    this.steps++;
  }

  addTokenUsage(inputTokens: number, outputTokens: number): void {
    if (this.endReason !== null) {
      throw new GuardrailError(
        this.endReason,
        "Test execution has already stopped",
      );
    }

    if (
      !Number.isSafeInteger(inputTokens) ||
      !Number.isSafeInteger(outputTokens) ||
      inputTokens < 0 ||
      outputTokens < 0
    ) {
      throw new Error("Invalid token usage");
    }

    const total = inputTokens + outputTokens;
    const attemptedUsage = this.tokensUsed + total;

    if (attemptedUsage > this.config.tokenBudget) {
      this.tokensUsed = attemptedUsage;

      this.stop(
        "token_budget",
        "Token budget exceeded",
      );
    }

    this.tokensUsed = attemptedUsage;
  }

  markDone(): void {
    if (this.endReason === null) {
      this.endReason = "done";
    }
  }

  markStopped(reason: EndReason): void {
    if (this.endReason === null) {
      this.endReason = reason;
    }
  }

  getStats() {
    return {
      steps: this.steps,
      tokensUsed: this.tokensUsed,
      maxSteps: this.config.maxSteps,
      tokenBudget: this.config.tokenBudget,
      actionTimeoutMs: this.config.actionTimeoutMs,
      endReason: this.endReason,
    };
  }
}

export async function executeGuardedAction(
  page: Page,
  observed: ObservedElement[],
  action: BrowserAction,
  guardrails: Guardrails,
): Promise<string> {
  guardrails.beforeAction(action);

  const timeout = guardrails.config.actionTimeoutMs;

  page.setDefaultTimeout(timeout);

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        guardrails.markStopped("timeout");

        void page.close().catch(() => {});

        reject(
          new GuardrailError(
            "timeout",
            "Browser action timed out",
          ),
        );
      }, timeout);
    });

    return await Promise.race([
      performAction(page, observed, action),
      timeoutPromise,
    ]);
  } catch (error: unknown) {
    if (!(error instanceof GuardrailError)) {
      guardrails.markStopped("error");
    }

    throw error;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}