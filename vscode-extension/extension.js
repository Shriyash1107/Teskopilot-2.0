const vscode = require("vscode");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const RESULT_MARKER = "========== CLI RESULT ==========";
let activeChild;

function findProjectRoot(extensionPath) {
  const candidates = [extensionPath, path.dirname(extensionPath)];

  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    candidates.push(folder.uri.fsPath);
  }

  for (const candidate of candidates) {
    let current = candidate;

    while (true) {
      if (
        fs.existsSync(path.join(current, "src", "cli.ts")) &&
        fs.existsSync(path.join(current, "package.json")) &&
        fs.existsSync(path.join(current, "node_modules", "tsx"))
      ) {
        return current;
      }

      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  throw new Error(
    "Could not find the TestPilot backend. Open the project folder and install its dependencies with npm install.",
  );
}

function validateLocalUrl(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    throw new Error("Enter a valid URL, such as http://127.0.0.1:3000");
  }

  const allowedHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
  if (!["http:", "https:"].includes(url.protocol) || !allowedHosts.has(url.hostname)) {
    throw new Error("Only localhost URLs are supported.");
  }

  return url.toString();
}

function getSecrets(projectRoot) {
  const secrets = Object.entries(process.env)
    .filter(([name, value]) => /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(name) && value && value.length >= 8)
    .map(([, value]) => value);
  const envPath = path.join(projectRoot, ".env");

  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*(?:export\s+)?[A-Za-z_][\w]*\s*=\s*(.*?)\s*$/);
      if (!match) continue;

      const value = match[1].replace(/^(["'])(.*)\1$/, "$2").trim();
      if (value.length >= 8 && !value.startsWith("#")) secrets.push(value);
    }
  }

  return [...new Set(secrets)].sort((a, b) => b.length - a.length);
}

function redact(text, secrets) {
  let safeText = text;
  for (const secret of secrets) {
    safeText = safeText.split(secret).join("[REDACTED]");
  }

  return safeText.replace(
    /((?:api[_ -]?key|authorization|token|secret)\s*[:=]\s*)([^\s,;"']+)/gi,
    "$1[REDACTED]",
  );
}

function readOutcome(stdout) {
  const markerIndex = stdout.lastIndexOf(RESULT_MARKER);
  if (markerIndex < 0) return undefined;

  try {
    const result = JSON.parse(stdout.slice(markerIndex + RESULT_MARKER.length).trim());
    return ["PASS", "FAIL", "INCONCLUSIVE"].includes(result.outcome)
      ? result.outcome
      : undefined;
  } catch {
    return undefined;
  }
}

function showFinalResult(outcome, code) {
  if (outcome === "PASS") {
    vscode.window.showInformationMessage("TestPilot AI result: PASS");
  } else if (outcome === "INCONCLUSIVE") {
    vscode.window.showWarningMessage("TestPilot AI result: INCONCLUSIVE");
  } else {
    vscode.window.showErrorMessage(
      `TestPilot AI result: FAIL (process exit code ${code ?? "unavailable"}). Check the TestPilot AI Output channel.`,
    );
  }
}

async function runTest(context, output) {
  if (activeChild) {
    vscode.window.showWarningMessage("A TestPilot AI run is already in progress.");
    return;
  }

  try {
    const projectRoot = findProjectRoot(context.extensionPath);
    const cliPath = path.join(projectRoot, "src", "cli.ts");
    const rawUrl = await vscode.window.showInputBox({
      title: "TestPilot AI: Target URL",
      prompt: "Enter the localhost URL of your running application",
      value: "http://127.0.0.1:3000",
      ignoreFocusOut: true,
    });
    if (rawUrl === undefined) return;

    const url = validateLocalUrl(rawUrl);
    const goal = await vscode.window.showInputBox({
      title: "TestPilot AI: Testing Goal",
      prompt: "Describe what the agent should do",
      placeHolder: "Example: Click the Run Test button and confirm the result",
      ignoreFocusOut: true,
    });
    if (goal === undefined) return;
    if (!goal.trim()) throw new Error("Enter a testing goal.");

    const expectedText = await vscode.window.showInputBox({
      title: "TestPilot AI: Expected Text (Optional)",
      prompt: "Text that must appear for the test to PASS; leave blank to skip",
      placeHolder: "Example: Test executed successfully",
      ignoreFocusOut: true,
    });
    if (expectedText === undefined) return;

    const args = ["--import", "tsx", cliPath, "--url", url, "--goal", goal.trim()];
    if (expectedText.trim()) args.push("--must-contain", expectedText.trim());

    const secrets = getSecrets(projectRoot);
    output.clear();
    output.show(true);
    output.appendLine("Starting TestPilot AI...");
    output.appendLine(redact(`Target: ${url}`, secrets));
    output.appendLine(redact(`Goal: ${goal.trim()}`, secrets));
    output.appendLine("----------------------------------------");

    let stdout = "";
    let settled = false;

    await new Promise((resolve) => {
      const child = spawn(process.execPath, args, {
        cwd: projectRoot,
        env: process.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      activeChild = child;

      child.stdout.on("data", (chunk) => {
        const text = chunk.toString();
        stdout += text;
        output.append(redact(text, secrets));
      });

      child.stderr.on("data", (chunk) => {
        output.append(redact(chunk.toString(), secrets));
      });

      const finish = (code, processError) => {
        if (settled) return;
        settled = true;
        activeChild = undefined;
        if (processError) {
          output.appendLine(`\nProcess error: ${redact(processError.message, secrets)}`);
        }

        const outcome = readOutcome(stdout) ?? (code === 0 ? "PASS" : "FAIL");
        output.appendLine("\n----------------------------------------");
        output.appendLine(`Final result: ${outcome}`);
        output.appendLine(`TestPilot process exited with code ${code ?? "unavailable"}`);
        showFinalResult(outcome, code);
        resolve();
      };

      child.once("error", (error) => finish(null, error));
      child.once("close", (code) => finish(code, undefined));
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`TestPilot could not run: ${message}`);
    vscode.window.showErrorMessage(`TestPilot AI: ${message}`);
  }
}

function activate(context) {
  const output = vscode.window.createOutputChannel("TestPilot AI");
  const command = vscode.commands.registerCommand("testpilot.run", () =>
    runTest(context, output),
  );

  context.subscriptions.push(command, output);
}

function deactivate() {
  if (activeChild && !activeChild.killed) activeChild.kill();
  activeChild = undefined;
}

module.exports = { activate, deactivate };
