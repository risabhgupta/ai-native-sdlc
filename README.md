# AI Native SDLC

A command-line workflow that takes a Jira issue, or a plain brief, through the whole software delivery lifecycle to a reviewed pull request. Claude does the work of each stage, and a person approves the plan, the design and the final review.

```mermaid
flowchart LR
  J[Jira issue or brief] --> P[Plan]
  P --> G1{{Approve}} --> D[Design]
  D --> G2{{Approve}} --> I[Implement]
  I --> T[Test]
  T -- fails --> T
  T --> R[Review]
  R -- blocking findings --> T
  R --> G3{{Approve}} --> V[Deliver]
  V --> PR[Pull request and Jira update]
```

| Stage | What happens | In Jira |
|---|---|---|
| **Plan** | Breaks the brief into stories with testable acceptance criteria | Reads the source issue |
| **Design** | Selects the relevant files, then writes the technical design | Creates the approved stories, moves the source issue to "In Progress" |
| **Implement** | Writes the code and its tests, and commits them to a new branch | The branch and commits carry the issue key |
| **Test** | Runs your test command and fixes failures, up to a limit | |
| **Review** | Reviews the diff against the acceptance criteria and fixes blocking findings | |
| **Deliver** | Pushes the branch and opens a pull request with release notes | Comments with the link, moves the source issue to "In Review" |

Delivery ends at the pull request. Merging and deploying stay with your team and your existing CI/CD.

## Set up

You need Node.js 22.18 or later, git, the [GitHub CLI](https://cli.github.com/) signed in with `gh auth login`, and an [Anthropic API key](https://platform.claude.com/).

```sh
git clone https://github.com/risabhgupta/ai-native-sdlc.git
cd ai-native-sdlc
npm install
npm link        # makes the `sdlc` command available
```

Then, in the repository you want to change:

1. Copy [`.env.example`](.env.example) to `.env` and fill it in. Make sure git ignores `.env`.
2. Copy [`sdlc.config.example.json`](sdlc.config.example.json) to `sdlc.config.json`, edit it and commit it.

## Use

```sh
sdlc start --issue PROJ-123      # or --brief brief.md, or --text "Add a ..."
sdlc approve                     # accept the waiting stage and continue
sdlc reject --feedback "Split story 2, and keep the old endpoint"
sdlc resume                      # retry after a failure or interruption
sdlc status
```

Each run stops at a gate and prints the file to read. Runs are stored in `.sdlc/` in the target repository, which git ignores automatically.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `model` | `claude-opus-5-5` | Claude model |
| `effort` | `high` | `low`, `medium`, `high`, `xhigh` or `max`: thoroughness against cost |
| `testCommand` | none | Command that verifies a change. Without it nothing is tested, and the pull request says so |
| `testTimeoutSeconds` | `600` | Time limit for the test command |
| `maxFixAttempts` | `3` | Fixes to try when tests fail |
| `maxReviewRounds` | `2` | Review rounds before handing over to you |
| `jira.projectKey` | none | For runs started from a brief: create an epic in this project |
| `jira.createIssues` | `true` | Create an issue for each planned story |
| `jira.transitions.start`, `.review` | none | Transition or status names to apply to the source issue |

### How stories map to Jira

An epic gets stories. A story, task or bug gets sub-tasks. A sub-task gets none, because Jira allows nothing below it. This works with Jira Cloud; Jira Data Center uses a different API version and is not supported.

## Safety

- **The test command runs generated code on your machine**, with your user's permissions. Anthropic, Jira and GitHub variables are removed from its environment, but it can still read files, including `.env`. For untrusted tickets or repositories, run `sdlc` in a container or VM.
- The contents of selected files, the brief and test output are sent to the Anthropic API. Files that look like secrets (`.env`, private keys) are never sent.
- The model cannot write outside the repository, through symlinks, to git-ignored files, or to `.git`, `.github/workflows`, `.sdlc` and `sdlc.config.json`.
- Nothing is created in Jira before you approve the plan, and nothing is pushed before you approve the review.

## Develop

```sh
npm test            # no network or credentials needed
npm run typecheck
npm run sdlc -- --help
```

| File | Responsibility |
|---|---|
| `src/engine.ts` | Moves a run between stages, gates and retries |
| `src/stages.ts` | What each stage does, and its prompts |
| `src/workspace.ts` | Git, file access rules and the test command |
| `src/llm.ts`, `src/jira.ts`, `src/github.ts` | Clients for Claude, Jira and GitHub |
| `src/store.ts`, `src/render.ts` | Run state and readable artifacts |
