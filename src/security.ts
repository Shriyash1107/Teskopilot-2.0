import type {
  Browser,
  BrowserContext,
  Page,
} from "playwright";

// ==========================================
// 1. SECURITY TYPES
// ==========================================

export interface SecurityEvent {
  type:
    | "blocked-request"
    | "blocked-redirect"
    | "blocked-websocket"
    | "blocked-download"
    | "blocked-method"
    | "blocked-popup";

  url: string;
  reason: string;
  timestamp: number;
}

export interface SecureRuntime {
  context: BrowserContext;
  events: SecurityEvent[];
  targetOrigin: string;
}

// ==========================================
// 2. HOST VALIDATION
// ==========================================

function isLocalhost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");

  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1"
  );
}

function isSameOrigin(
  raw: string,
  expectedOrigin: string,
): boolean {
  try {
    const url = new URL(raw);

    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.origin === expectedOrigin
    );
  } catch {
    return false;
  }
}

// ==========================================
// 3. SAFE URL LOGGING
// ==========================================

function safeUrl(raw: string): string {
  try {
    const url = new URL(raw);

    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";

    return url.toString().slice(0, 500);
  } catch {
    return "[invalid-url]";
  }
}

// ==========================================
// 4. SENSITIVE ENDPOINT DETECTION
// ==========================================

function isSensitiveEndpoint(raw: string): boolean {
  try {
    const url = new URL(raw);
    const path = decodeURIComponent(url.pathname);

    return /(?:^|[/_-])(logout|log-out|sign-out|delete|destroy|remove|checkout|purchase|payment|pay|transfer|deactivate|erase|unsubscribe)(?:$|[/_-])/i.test(
      path,
    );
  } catch {
    return true;
  }
}

// ==========================================
// 5. REQUEST SECURITY
// ==========================================

function isForbiddenMethod(method: string): boolean {
  return ["DELETE", "TRACE", "CONNECT"].includes(
    method.toUpperCase(),
  );
}

// ==========================================
// 6. SECRET REDACTION
// ==========================================

export function redactSecrets(value: string): string {
  return value
    .replace(
      /((?:authorization|proxy-authorization)\s*[:=]\s*)(?:bearer\s+)?[^\s,;]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /((?:"|')?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|refresh[_-]?token)(?:"|')?\s*[:=]\s*["']?)[^\s"'&,;}]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /(\b(?:cookie|set-cookie)\s*[:=]\s*)[^\r\n]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/g,
      "[REDACTED_JWT]",
    )
    .replace(
      /\b(?:gsk_|sk-ant-|sk-proj-|sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}\b/g,
      "[REDACTED_API_KEY]",
    )
    .replace(
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
      "[REDACTED_EMAIL]",
    );
}

// ==========================================
// 7. DESTRUCTIVE ACTION DETECTION
// ==========================================

export function isPotentiallyDestructiveElement(element: {
  label: string;
  href: string | null;
}): boolean {
  const text = `${element.label} ${element.href ?? ""}`;

  return /\b(delete|remove|logout|log\s*out|sign\s*out|pay|purchase|checkout|place\s+order|transfer|unsubscribe|deactivate|erase|close\s+account|cancel\s+subscription|destroy|reset\s+account)\b/i.test(
    text,
  );
}

// ==========================================
// 8. SECURITY CONTEXT
// ==========================================

export async function createSecureContext(
  browser: Browser,
  targetUrl: string,
): Promise<SecureRuntime> {
  let target: URL;

  try {
    target = new URL(targetUrl);
  } catch {
    throw new Error("Invalid target URL");
  }

  if (!["http:", "https:"].includes(target.protocol)) {
    throw new Error("Only HTTP and HTTPS targets are allowed");
  }

  if (target.username || target.password) {
    throw new Error("Credentials in target URLs are not allowed");
  }

  if (!isLocalhost(target.hostname)) {
    throw new Error(
      "Only localhost targets are allowed by default",
    );
  }

  const targetOrigin = target.origin;

  const events: SecurityEvent[] = [];

  function record(
    type: SecurityEvent["type"],
    url: string,
    reason: string,
  ): void {
    events.push({
      type,
      url: safeUrl(url),
      reason,
      timestamp: Date.now(),
    });

    // Keep the event log bounded.
    if (events.length > 500) {
      events.splice(0, events.length - 500);
    }
  }

  // ========================================
  // CREATE BROWSER CONTEXT
  // ========================================

  const context = await browser.newContext({
    serviceWorkers: "block",
    acceptDownloads: false,
  });

  // ========================================
  // HTTP REQUEST INTERCEPTION
  // ========================================

  await context.route("**/*", async (route) => {
    const request = route.request();

    const requestUrl = request.url();
    const method = request.method();

    // Block requests to other origins.
    if (!isSameOrigin(requestUrl, targetOrigin)) {
      const redirected = request.redirectedFrom() !== null;

      record(
        redirected ? "blocked-redirect" : "blocked-request",
        requestUrl,
        redirected
          ? "Cross-origin redirect blocked"
          : "Off-origin request blocked",
      );

      await route.abort("blockedbyclient");
      return;
    }

    // Block dangerous HTTP methods.
    if (isForbiddenMethod(method)) {
      record(
        "blocked-method",
        requestUrl,
        `HTTP method ${method} is not allowed`,
      );

      await route.abort("blockedbyclient");
      return;
    }

    // Block known destructive endpoints.
    if (isSensitiveEndpoint(requestUrl)) {
      record(
        "blocked-request",
        requestUrl,
        "Potentially destructive endpoint blocked",
      );

      await route.abort("blockedbyclient");
      return;
    }

    // Inspect top-level and iframe navigation redirects.
    if (request.isNavigationRequest()) {
      try {
        const response = await route.fetch({
          maxRedirects: 0,
          timeout: 10000,
        });

        const status = response.status();

        if (status >= 300 && status < 400) {
          const location = response.headers()["location"];

          if (!location) {
            record(
              "blocked-redirect",
              requestUrl,
              "Redirect without Location header blocked",
            );

            await route.abort("blockedbyclient");
            return;
          }

          let destination: URL;

          try {
            destination = new URL(location, requestUrl);
          } catch {
            record(
              "blocked-redirect",
              requestUrl,
              "Invalid redirect destination",
            );

            await route.abort("blockedbyclient");
            return;
          }

          if (!isSameOrigin(destination.toString(), targetOrigin)) {
            record(
              "blocked-redirect",
              destination.toString(),
              "Off-origin navigation redirect blocked",
            );

            await route.abort("blockedbyclient");
            return;
          }
        }

        // Fulfill the response. Same-origin redirects can
        // continue, and their next request is checked again.
        await route.fulfill({ response });
      } catch {
        await route.abort("failed").catch(() => {});
      }

      return;
    }

    await route.continue();
  });

  // ========================================
  // WEBSOCKET PROTECTION
  // ========================================

  await context.routeWebSocket("**/*", async (ws) => {
    let socketUrl: URL;

    try {
      socketUrl = new URL(ws.url());
    } catch {
      record(
        "blocked-websocket",
        ws.url(),
        "Invalid WebSocket URL",
      );

      await ws.close({
        code: 1008,
        reason: "Invalid WebSocket URL",
      });

      return;
    }

    if (!["ws:", "wss:"].includes(socketUrl.protocol)) {
      await ws.close({
        code: 1008,
        reason: "Unsupported WebSocket protocol",
      });

      return;
    }

    // Normalize WebSocket origin for comparison.
    socketUrl.protocol =
      socketUrl.protocol === "wss:"
        ? "https:"
        : "http:";

    if (
      !isSameOrigin(
        socketUrl.toString(),
        targetOrigin,
      )
    ) {
      record(
        "blocked-websocket",
        ws.url(),
        "Off-origin WebSocket blocked",
      );

      await ws.close({
        code: 1008,
        reason: "Off-origin WebSocket blocked",
      });

      return;
    }

    // Allow only same-origin WebSockets.
    ws.connectToServer();
  });

  // ========================================
  // POPUP AND DOWNLOAD PROTECTION
  // ========================================

  let primaryPage: Page | undefined;

  context.on("page", (page) => {
    if (!primaryPage) {
      primaryPage = page;
    }

    const isPopup = page !== primaryPage;

    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) {
        // Cross-origin iframe requests are already
        // blocked by the context-level routing.
        if (!isSameOrigin(frame.url(), targetOrigin)) {
          record(
            "blocked-request",
            frame.url(),
            "Off-origin iframe navigation detected",
          );
        }

        return;
      }

      const url = frame.url();

      if (url === "about:blank") {
        return;
      }

      if (!isSameOrigin(url, targetOrigin)) {
        record(
          isPopup ? "blocked-popup" : "blocked-request",
          url,
          "Off-origin main-frame navigation detected",
        );

        // Close untrusted popups.
        if (isPopup) {
          void page.close().catch(() => {});
        }
      }
    });

    page.on("download", (download) => {
      record(
        "blocked-download",
        download.url(),
        "File download blocked",
      );

      void download.cancel().catch(() => {});
    });
  });

  return {
    context,
    events,
    targetOrigin,
  };
}