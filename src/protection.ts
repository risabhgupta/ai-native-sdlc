import { CONFIG_FILE } from "./config.ts";

// Never written by the model. These run code or steer tools outside the test sandbox: git, CI, editors,
// package managers, and AI agents, which would obey instructions planted for their next session.
const PROTECTED = [
  /(^|\/)\.git(\/|$)/i,
  /(^|\/)\.git(modules|attributes)$/i,
  /^\.sdlc(-skills)?(\/|$)/i,
  new RegExp(`^${CONFIG_FILE}$`, "i"),
  /^\.github\/(workflows|actions|agents|instructions|prompts|hooks|skills)(\/|$)/i,
  /^\.github\/copilot-[^/]*$/i,
  /(^|\/)(\.gitlab-ci\.ya?ml|jenkinsfile|azure-pipelines\.ya?ml)$/i,
  /(^|\/)\.circleci(\/|$)/i,
  /(^|\/)(\.husky|\.githooks)(\/|$)/i,
  /(^|\/)(\.pre-commit-config\.ya?ml|\.?lefthook(-local)?\.ya?ml)$/i,
  /(^|\/)(claude(\.local)?|agents(\.override)?|gemini)\.md$/i,
  /(^|\/)\.(claude|cursor|codex|gemini|windsurf|continue|agents|kiro)(\/|$)/i,
  /(^|\/)(\.cursorrules|\.windsurfrules|\.clinerules|\.mcp\.json)(\/|$)/i,
  /(^|\/)(\.vscode|\.idea|\.devcontainer)(\/|$)/i,
  /(^|\/)\.envrc$/i,
];

// Never sent to the model, copied into the sandbox or written, even when tracked by git.
const SECRET = [
  /(^|\/)\.env(\.(?!example$)[^/]*)?$/i,
  /\.(pem|key|p12|pfx|keystore)$/i,
  /(^|\/)id_(rsa|ecdsa|ed25519)$/i,
  /(^|\/)\.(npmrc|netrc|pypirc)$/i,
];

const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|(^|[./_-])(test|spec)s?\.[^/]+$|(^|\/)test_[^/]+$/i;

export const isSecret = (file: string) => SECRET.some((pattern) => pattern.test(file));
export const isProtected = (file: string) => PROTECTED.some((pattern) => pattern.test(file));
export const isTestFile = (file: string) => TEST_FILE.test(file);
