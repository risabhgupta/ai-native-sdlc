import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { claudeCodeEnv } from "./claude-code.ts";

const GUIDE = path.join(import.meta.dirname, "..", "window", "guide.md");

/** Permission rules for the window: looking and starting are free, every decision asks the person. */
export function windowSettings(command: string): object {
  const rules = (names: string[]) => names.flatMap((name) => [`Bash(${command} ${name})`, `Bash(${command} ${name} *)`]);
  return {
    permissions: {
      allow: [...rules(["start", "status", "list", "skills", "doctor", "learn"]), "Read(.sdlc/**)"],
      ask: [...rules(["approve", "reject", "resume", "followup", "watch"]), `Bash(${command} learn * --accept *)`, `Bash(${command} learn --accept *)`],
    },
  };
}

/** Opens an interactive Claude Code window that runs the workflow in conversation with a person. */
export async function openWindow(root: string, cli: string, work: string | undefined): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("window needs a terminal. Run it yourself, not from a script");
  const directory = mkdtempSync(path.join(tmpdir(), "sdlc-window-"));
  try {
    // A fixed command without spaces, for the permission rules to recognise.
    const command = path.join(directory, "sdlc");
    writeFileSync(command, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(cli)} "$@"\n`);
    chmodSync(command, 0o700);
    const args = [
      "--name", "sdlc",
      "--append-system-prompt", readFileSync(GUIDE, "utf8").replaceAll("{{sdlc}}", command),
      // A personal preference for approving things automatically must not extend to the gates.
      "--permission-mode", "manual",
      "--settings", JSON.stringify(windowSettings(command)),
      work ? `Take this through the sdlc workflow: ${work}` : "Show me the sdlc runs in this repository and what needs my attention, then ask what I want to work on.",
    ];
    await new Promise<void>((resolve, reject) => {
      const child = spawn("claude", args, { cwd: root, env: claudeCodeEnv(), stdio: "inherit" });
      child.on("error", (error: NodeJS.ErrnoException) =>
        reject(error.code === "ENOENT" ? new Error("Claude Code is not installed: https://code.claude.com/docs/en/setup") : error),
      );
      child.on("close", () => resolve());
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
