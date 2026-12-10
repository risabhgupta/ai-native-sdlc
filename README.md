# AI Native SDLC

A command-line workflow that takes a Jira issue, or a plain brief, through the whole software delivery lifecycle to a reviewed pull request, and looks after that pull request until it is merged. Claude does the work of each stage. A person approves the plan, the design and the final review, from the command line, in a Claude Code window, or from Jira.

It runs on your [Claude Code](https://code.claude.com/docs/en/setup) login: each step launches its own session. You need no API key.

```mermaid
flowchart LR
  J[Jira issue or brief] --> P[Plan]
  P --> G1{{Approve}} --> D[Design]
  D --> G2{{Approve}} --> S[Write acceptance tests]
  G1 -- small work --> S
  S --> I[Implement one story]
  I --> T[Test in a sandbox]
  T -- fails --> I
  T -- next story --> I
  T --> R[Review]
  R -- blocking findings --> T
  R --> G3{{Approve}} --> PR[Pull request]
  PR -- CI failures, change requests --> R
```

| Stage | What happens | In Jira |
|---|---|---|
| **Plan** | Explores the code, then breaks the brief into stories with testable acceptance criteria | Reads the source issue |
| **Track** | Starts only after the plan is approved | Creates the stories, moves the source issue to "In Progress" |
| **Design** | Writes the technical design. Skipped for small work | |
| **Specify** | Writes acceptance tests from the approved criteria, and checks that they fail before the change | |
| **Implement** | Builds one story at a time, each verified before the next starts | Branch and commits carry the issue key |
| **Test** | Verifies the finished work as a whole | |
| **Review** | Reviews the diff against the acceptance criteria and fixes blocking findings | |
| **Deliver** | Opens the pull request with release notes | Comments with the link, moves the source issue to "In Review" |

Merging and deploying stay with your team and your existing CI/CD.

## Why you can trust a passing test

Tests written together with the code tend to repeat its mistakes. Here, a separate step writes the acceptance tests from the plan and the design before the code exists. The step that writes the code can neither see nor change them. When one fails, it is told what behaviour is wrong, not what the test says.

The review and the pull request state what that proves: how many of the tests were seen to fail before the change, whether any were corrected afterwards and why, and which existing tests were changed.

## Skills

Each step works with a skill made for its duty, in the standard [Agent Skills](https://agentskills.io/specification) format:

| Skill | Used when |
|---|---|
| [planning](skills/planning/SKILL.md) | Writing the plan |
| [designing](skills/designing/SKILL.md) | Writing the design |
| [critiquing](skills/critiquing/SKILL.md) | Checking both before you see them |
| [writing-acceptance-tests](skills/writing-acceptance-tests/SKILL.md) | Writing the tests, and judging who is wrong when one fails |
| [implementing](skills/implementing/SKILL.md) | Changing code |
| [debugging](skills/debugging/SKILL.md) | Repairing code, together with implementing |
| [reviewing-code](skills/reviewing-code/SKILL.md) | Reviewing, and checking the findings |
| [writing-pull-requests](skills/writing-pull-requests/SKILL.md) | Writing the pull request |
| [learning-lessons](skills/learning-lessons/SKILL.md) | Drawing lessons from a run |

They are short on purpose, and no step gets more than two. [Where they come from and why](skills/SOURCES.md).

**Add what only your team knows.** Put it in `.sdlc-skills/<skill>.md` in your repository, for example `.sdlc-skills/implementing.md`. It takes precedence over the built-in skill. This is usually worth more than any general advice. [This repository's own](.sdlc-skills) is an example.

## Feedback loops

| Loop | What happens | Limit |
|---|---|---|
| **Draft and critique** | An independent critic checks the plan and the design against the brief and the code. Problems are fixed before you see the draft. Not used for small work | `maxCritiqueRounds` |
| **Test and fix** | Failures go back to the code, with what earlier attempts tried | `maxFixAttempts` |
| **Review, check and fix** | Someone else tries to prove each blocking finding wrong. Only confirmed ones are fixed, and refuted ones are still shown to you | `maxCritiqueRounds` | `1` | Times a critic may send a plan or design back before you see it |
| `maxReviewRounds` |
| **Pull request** | CI failures and change requests go back to work | `maxFollowUps` |
| **Lessons between runs** | Corrections become lessons for later runs, if you accept them | You decide |

When a pull request is merged or closed, `followup` and `watch` propose lessons from what had to be corrected: your feedback, failed tests, confirmed findings and CI failures. Nothing is kept by itself, because tickets and logs can contain text from strangers:

```sh
sdlc learn                  # show what is proposed, and why
sdlc learn --accept 1,3     # keep some ("all" and "none" also work)
sdlc skills                 # what each step now knows
```

Accepted lessons are saved in `.sdlc-skills/lessons.json`. Commit that file to share them. Each lesson goes only to the step it is for. Later runs judge whether it helped, and one that does more harm than good is no longer used.

## Set up

You need Node.js 22.18 or later, git, the [GitHub CLI](https://cli.github.com/) signed in with `gh auth login`, [Docker](https://docs.docker.com/get-started/get-docker/) for the sandbox, and [Claude Code](https://code.claude.com/docs/en/setup), signed in with `claude auth login`.

```sh
git clone https://github.com/risabhgupta/ai-native-sdlc.git
cd ai-native-sdlc
npm install
npm link        # makes the `sdlc` command available
```

Then, in the repository you want to change:

1. Copy [`sdlc.config.example.json`](sdlc.config.example.json) to `sdlc.config.json`, edit it and commit it. Remove what you do not need: every setting is optional.
2. For Jira, copy [`.env.example`](.env.example) to `.env` and fill it in. Make sure git ignores `.env`.
3. Run `sdlc doctor`. It checks every connection and runs your tests in the sandbox, without spending tokens or changing anything.

## Use

```sh
sdlc window                      # do everything below by talking
sdlc start --issue PROJ-123      # or --brief brief.md, or --text "Add a ..."
sdlc approve                     # accept the waiting stage and continue
sdlc reject --feedback "Split story 2, and keep the old endpoint"
sdlc resume                      # retry after a failure; add --feedback to give guidance
sdlc followup                    # act on CI failures and change requests
sdlc learn                       # decide on lessons from a finished run
sdlc status                      # where a run is, and what each stage used
```

Each run stops at a gate and prints the file to read. Runs are stored in `.sdlc/` in the target repository, which git ignores automatically.

### In a Claude Code window

`sdlc window`, or `sdlc window "Add a --version option"`, opens Claude Code in your terminal. It starts the work, shows you each plan, design and review, and passes on your decisions. It cannot decide for you: Claude Code asks for your permission before every approval.

### How steps use Claude

With `backend` set to `claude-code`, each step launches a Claude Code session in the background and closes it when the step is done. A session starts in an empty folder, without your settings, `CLAUDE.md`, plugins or any built-in tools. It can only search and read this repository through tools that `sdlc` provides. An `ANTHROPIC_API_KEY` in the environment is ignored, so that your login is used.

Sessions count towards the usage limits of your plan. When a limit is reached the run stops, and `sdlc resume` continues it later. Plans are [meant for ordinary, individual use](https://code.claude.com/docs/en/legal-and-compliance). For a service that others use, or a `watch` that runs all day, set `backend` to `api` and put an [API key](https://platform.claude.com/) in `.env`.

**Quick mode.** The plan judges the size of the work. Small work goes straight from the approved plan to the code, so you approve twice instead of three times. Decide for yourself with `--mode quick` or `--mode full`, either at `start` or when you approve the plan.

### From Jira

`sdlc watch` runs until you stop it and checks every minute. It:

- starts a run for each open issue in `jira.projectKey` that has the label `jira.intakeLabel`
- posts each plan, design and review as a comment, and waits
- obeys replies from `jira.approvers`: `/sdlc approve`, `/sdlc reject <what to change>` and `/sdlc resume [guidance]`
- follows up on pull requests, and moves the issue to "Done" once its pull request is merged

Only replies that come after the question count, and only if nobody but an approver wrote or edited them. `sdlc doctor` shows your own account id. `watch` switches branches as it works, so give it a clone of its own.

### On the pull request

`followup` and `watch` act on failed checks, on inline comments, on reviews that request changes, and on ordinary comments that start with `/sdlc`. They consider only people with access to the repository (owners, members and collaborators). The result goes back to the review gate: nothing is pushed until you approve it.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `backend` | `claude-code` | `claude-code` launches sessions with your login, `api` uses an API key |
| `model` | `claude-opus-5-5` | Claude model |
| `effort` | `high` | `low`, `medium`, `high`, `xhigh` or `max`: thoroughness against cost |
| `maxCostUsd` | `25` | A run stops before its next step once it has used this much, at API prices |
| `baseBranch` | current branch | Where work starts and what pull requests target |
| `testCommand` | none | Command that verifies a change. Without it nothing is tested, and the pull request says so |
| `testTimeoutSeconds` | `600` | Time limit for the test command |
| `sandbox.image` | none | Docker image to run the test command in. It needs your toolchain, `sh` and `tar` |
| `sandbox.network` | `none` | `bridge` gives tests network access |
| `sandbox.memory`, `.cpus` | `4g`, `2` | Limits |
| `sandbox.exclude` | `[]` | Directory names to leave out of the sandbox |
| `maxFixAttempts` | `3` | Fixes to try when tests fail |
| `maxReviewRounds` | `2` | Review rounds before handing over to you |
| `maxFollowUps` | `3` | Times a run may go back to work on its pull request |
| `disabledSkills` | `[]` | Names of skills to leave out |
| `learn` | `true` | Propose lessons when a pull request is merged or closed |
| `jira.projectKey` | none | Project for runs started from a brief, and for `watch` |
| `jira.createIssues` | `true` | Create an issue for each planned story |
| `jira.transitions.start`, `.review`, `.done` | none | Transition or status names to apply to the source issue |
| `jira.approvers` | `[]` | Account ids whose `/sdlc` comments `watch` obeys |
| `jira.intakeLabel` | none | Label that makes `watch` start a run |
| `jira.maxOpenRuns` | `3` | `watch` starts nothing new while this many runs are unfinished |

**Dependencies in the sandbox.** Your project is copied in as it is on disk, including `node_modules` or a virtual environment. Packages with native code that were installed on macOS or Windows do not work in a Linux container. If you have any, build an image with the dependencies installed under `/workspace` and list their directory in `sandbox.exclude`.

**How stories map to Jira.** An epic gets stories. A story, task or bug gets sub-tasks. A sub-task gets none, because Jira allows nothing below it. Quick mode creates none. Only Jira Cloud is supported.

**Cost.** Amounts are estimates at [API list prices](https://platform.claude.com/docs/en/about-claude/pricing). With a Claude plan you are not billed for them, unless you have turned on extra usage beyond your limits, but they show how much of your limits a run uses. With the `api` backend, prices are built into [`src/usage.ts`](src/usage.ts), and the limit does not apply to a model that is not listed there.

## Safety

- **Sandbox.** With `sandbox` configured, tests run in a container that has a copy of the project and nothing else: no credentials, git history, host files, network or privileges. Whatever they write is discarded. Without it, **generated code runs directly on your machine**. `watch` refuses to run like that.
- **Protected files.** The model cannot write outside the repository, to secrets or git-ignored files, or to anything that runs code or steers tools elsewhere: git, CI, hook and editor configuration, and instructions for AI agents such as `CLAUDE.md` and its own `.sdlc-skills`.
- **Git hooks** of the repository are skipped, because they would run generated code outside the sandbox. Keep those checks in your CI too.
- **Approvals.** Nothing is created in Jira before you approve the plan, and nothing is pushed before you approve the review. Once pushed, your CI runs the code with whatever access you give it.
- **Data.** The brief, the files the model reads and test output are sent to Anthropic. Files that look like secrets (`.env`, private keys, `.npmrc`) are never sent.

## Measure

```sh
npm run eval                             # shows what would run
npm run eval -- --yes                    # runs all tasks; uses your plan, or costs money with --backend api
npm run eval -- fix-slugify --effort medium --repeat 3 --yes
npm run eval -- --compare-skills --repeat 3 --yes    # the same tasks with and without skills
```

Each task in [`evals/tasks`](evals/tasks) is a small project with a ticket and hidden checks. The result shows how many were solved, at what cost, and whether the workflow claimed success where the hidden checks disagree. Run it before and after changing a prompt, the model or the effort. Three small tasks show large effects only: add tickets from your own backlog.

## Develop

```sh
npm test            # no credentials needed; the sandbox tests need Docker
npm run typecheck
npm run sdlc -- --help
```

| File | Responsibility |
|---|---|
| `src/engine.ts` | Moves a run between stages, gates and retries |
| `src/stages.ts` | What each stage does, and its prompts |
| `src/build.ts` | Changing code, acceptance tests and verification |
| `skills/`, `src/skills.ts` | The skills, and putting them together with guidance and lessons |
| `src/learn.ts` | Recording corrections and proposing lessons |
| `src/watch.ts`, `src/followup.ts` | Working from Jira comments and pull requests |
| `src/sandbox.ts`, `src/protection.ts` | Where generated code runs and what the model may touch |
| `src/explore.ts` | The model's read-only tools for searching the repository |
| `src/workspace.ts` | Git and applying changes |
| `src/claude-code.ts`, `src/tool-server.ts` | Launching Claude Code sessions and giving them tools |
| `src/window.ts`, `window/guide.md` | The interactive window |
| `src/llm.ts`, `src/jira.ts`, `src/github.ts` | Clients for the Claude API, Jira and GitHub |
| `src/store.ts`, `src/render.ts`, `src/usage.ts` | Run state, readable documents and cost |
