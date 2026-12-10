# Where the skills come from

Each skill was written for the step that uses it, drawing on the practices below. No third-party skill is installed or copied: skill files are instructions, and [published ones have been found to carry attacks](https://arxiv.org/abs/2602.06547).

| Skill | Based on |
|---|---|
| planning | [Splitting user stories](https://www.humanizingwork.com/the-humanizing-work-guide-to-splitting-user-stories/), [Better Gherkin](https://cucumber.io/docs/bdd/better-gherkin/), [superpowers: writing-plans](https://github.com/obra/superpowers) |
| designing | [Design docs at Google](https://www.industrialempathy.com/posts/design-docs-at-google/), superpowers: writing-plans |
| critiquing | [Review-then-fix compared with plan-then-code](https://arxiv.org/html/2603.03406), [self-critique of plans](https://arxiv.org/abs/2310.08118) |
| writing-acceptance-tests | superpowers: test-driven-development, [property-based testing](https://hypothesis.works/articles/what-is-property-based-testing/), [SpecBench](https://arxiv.org/abs/2605.21384) |
| implementing | [Small changes](https://google.github.io/eng-practices/review/developer/small-cls.html), superpowers: test-driven-development |
| debugging | superpowers: systematic-debugging, [repair rounds](https://arxiv.org/html/2604.10508v1) |
| reviewing-code | [What to look for in a code review](https://google.github.io/eng-practices/review/reviewer/looking-for.html), [The standard of code review](https://google.github.io/eng-practices/review/reviewer/standard.html), [overcorrection by LLM reviewers](https://arxiv.org/abs/2603.00539) |
| writing-pull-requests | [Writing good change descriptions](https://google.github.io/eng-practices/review/developer/cl-descriptions.html) |
| learning-lessons | [Agentic Context Engineering](https://arxiv.org/html/2510.04618v3), [OWASP Agentic Skills Top 10](https://owasp.github.io/www-project-agentic-skills-top-10/) |

superpowers is published by Jesse Vincent under the MIT licence.

## Why they are short, and why there are few

[SkillsBench](https://arxiv.org/html/2602.12670v1) measured curated skills at +16 points on average, but only +4.5 in software engineering, and some tasks got worse. One to three skills at a time helped far more than four or more, and exhaustive ones hurt. So each step gets one skill, or two when it repairs code. [The authoring guidance](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices) adds: leave out what the model already knows.

The same study found that skills written by models did not help on average. These were written with a model's help, so do not assume that they work: `npm run eval -- --compare-skills --yes` measures it.
