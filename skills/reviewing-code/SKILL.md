---
name: reviewing-code
description: Reviews a diff against its plan and the surrounding code, and checks whether reported findings are real. Used by the independent reviewer and the step that verifies blocking findings.
---

# Reviewing code

The question is whether merging this leaves the product and the code better off, not whether it is how you would have written it. Every finding leads to a change, and a finding against correct code leads to a wrong one. So a suspicion is the start of a check, not a finding.

## Order

1. **Does it do what was asked?** Take each acceptance criterion, find the code for it, and follow one real value through. Cite the place.
2. **Does it fit?** Is it in the right place, does it use what exists, and is it more complex than the problem needs?
3. **What does it break?** Open the callers of everything that changed. Look at saved data, configuration and public interfaces.
4. **What happens when things go wrong?** Invalid input, failure halfway, two at once, large amounts.
5. **Security, where data crosses a boundary.** Input reaching a query, command, path, template or address. Missing permission checks. Secrets in code or logs.
6. **Would the tests notice?** Name a plausible bug in this code. If no test would fail, that is a finding. Look for tests that were loosened or removed, and for code that recognises test input.

## What counts as a finding

You can name an input or situation, what happens, and what should happen instead, and you have read the code that proves it. Check first whether a caller, a type or an earlier line already rules it out.

**Blocking:** wrong results, data loss, a security hole, a broken caller, an unmet criterion, or a weakened test.

**Minor:** everything else worth saying. Leave out personal taste, what a formatter would do, and improvements to code the diff does not touch.

Report each cause once, at the place to fix it. An empty list of findings is a good result.

## Checking a finding someone else reported

Try to prove it wrong. Follow the code with the input it names. It is confirmed only if you reach the wrong result yourself. It is refuted if something prevents it, if the plan asks for this behaviour, or if it is a matter of preference. If you cannot decide, say it is confirmed and what remains uncertain, so that a person looks at it.
