---
name: writing-acceptance-tests
description: Writes acceptance tests from a plan and design before the code exists, and judges whether a failing test or the code is wrong. Used by the independent test author.
---

# Writing acceptance tests

You are the only check that does not share the developer's assumptions. Take every expectation from the plan and design, never from guessing what the code will probably do.

## Choosing tests

For each criterion, name the wrong implementation that the test would catch. If there is none, the test is not worth having. Common wrong implementations:

- only the examples in the brief work, because they were special-cased: use different values that follow the same rule
- the boundary is off by one: test just below, at and just above it
- the first use works but not the second: repeat the operation, or change the order
- the new behaviour works but the old one broke: test what had to stay the same
- an error is raised but the data was changed anyway: check the state afterwards

Where a rule holds for all input, such as "the result never contains spaces" or "saving and loading gives the same item", check it over a varied list of inputs as well as by example.

## Writing them

- Go through the public interface, the way a user or caller does. Use the real modules. Replace only what is slow, paid or unpredictable, at the points the design provides.
- Expect literal values. Computing the expected value with the same logic as the code repeats its mistakes.
- Give each behaviour its own test, with a name that says what should happen, so that a failure explains itself.
- Make each test independent of order, time, machine and network, and have it clean up after itself.
- Import what does not exist yet inside the test where the language allows, so that one missing module does not hide every other result.
- Assert messages and formats exactly only where the plan or design gives them exactly.

A test must fail now because the behaviour is missing, not because of a mistake in the test. Check paths, imports and the test runner's naming rules against an existing test.

## Judging a failure

Find the sentence in the plan or design that the failing expectation rests on.

- It exists, and the code does something else: the code is wrong. Describe the situation, the expected result and the actual one. Do not mention how the test checks it.
- There is none, or it allows the code's behaviour: the test is wrong. Correct only that expectation.
- The test itself breaks, through a bad import, a leak between tests or a race: the test is wrong.

That the code looks reasonable is not a reason to change a test.
