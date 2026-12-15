---
name: codebase-maintainer
description: Read-only maintainability review of a file, folder or the current diff. Finds genuine readability, duplication, coupling and test-gap problems and proposes the smallest behaviour-preserving fix. Changes code only when explicitly asked.
argument-hint: "[path | diff | staged] [fix]"
disable-model-invocation: false
---

# Codebase Maintainer

Goal: leave the code easier for the next developer to read, change and test, without changing what it does.

Scope: `$ARGUMENTS`. A path means that file or folder. `diff` (also the default when no argument is given) covers all uncommitted work: staged and unstaged changes (`git diff HEAD`) plus untracked source and test files from `git status --short`. Skip generated output, dependencies, local tool config and secrets. `staged` means only `git diff --cached`. Add `fix` to apply the agreed findings after the review.

## Ground rules

1. **Follow the repository's agent instructions first** (`AGENTS.md`, `CLAUDE.md` or equivalent). They override this skill.
2. **Read-only by default.** Edit nothing unless the user passed `fix` or asked for changes in the conversation. Never commit, push, deploy or run live operations.
3. **Behaviour is fixed.** Outputs, errors, side effects, data written, auth checks and business rules all stay the same. Where code and the documented rules disagree, report the mismatch and leave both alone.
4. **One agent, narrow scope.** No subagents. Stay inside the requested scope. Mention problems found outside it in a single line, without investigating them further.
5. **Evidence before claims.** Every finding cites `file:line` and quotes or describes the code you actually read. Never say "passes", "unused" or "duplicated" without a fresh check: run the test, or grep for callers or copies.

## Before reviewing

- Read the project status file and the instructions file, and consult the business rules only for the area you are touching.
- Read the code in scope and learn the local patterns before judging them: naming, error handling, file layout and how tests are written.
- Open callers, dependencies and tests only when you need them to confirm or rule out a finding (e.g. that something is unused, duplicated or untested). Do not survey them by default.
- Run `git status` so that existing user edits are not mistaken for problems or overwritten.

## What counts as a genuine problem

Report an issue only if it makes the code harder to change correctly. The smells below are signals to investigate, not defects in themselves: a smell becomes a finding only once you can name its concrete cost in this codebase. Many have legitimate reasons (a platform constraint, a deliberate guard, a pattern used consistently on purpose).

| Smell | Ask |
|---|---|
| Unclear names | Does the name say what the thing is, in the project's domain words? |
| Mixed responsibilities | Does this function do one job, or does it mix validation, business logic and I/O? (SRP) |
| Shallow modules | Does a wrapper or pass-through hide anything, or do callers still need to know what is inside? Prefer fewer, deeper modules with small interfaces. |
| Real duplication | Are the same rule or the same logic copied in two or more places that must change together? (DRY: duplicated knowledge, not lines that merely look alike) |
| Hidden coupling | Does one module reach into another's internals, or does a change in one place force edits in several places? |
| Needless complexity | Do deep nesting, clever one-liners, flags that change behaviour or unused options hurt readability? (KISS) |
| Dead or speculative code | Is there code with no callers, config nobody sets, or abstractions with a single implementation? (YAGNI) |
| Inconsistent conventions | Does the code depart from a pattern the rest of the codebase uses consistently? |
| Test gaps | Does logic that is risky or about to change have no test that would catch a regression? |
| Misleading or noisy comments | Is a comment redundant, outdated or wrong, or is a non-obvious *why* left unexplained? See [Comments](#comments). |

**Not** findings: personal style preferences, renaming for taste, "could use a pattern", or refactors whose only benefit is hypothetical. If in doubt, leave it out.

### Comments

Code should explain itself first. Before proposing a comment, check whether a clearer name, a named constant or a smaller function would make it unnecessary. A comment carries only what the code cannot show.

Remove or rewrite comments that:
- restate the code or the name they sit on;
- are outdated or contradict the code (check against the code; a wrong comment costs more than a missing one);
- narrate history or edits ("now uses", "changed to", "fixed"), which belongs in commit messages;
- are commented-out code, or filler and AI-style wording: stock openers, hedges, hype, emphasis.

Keep, or propose adding, short comments for:
- intent that the code does not reveal, including a deliberate choice that looks like a bug;
- business rules (point to the rule rather than copying it), technical or platform constraints, edge cases and compatibility notes, such as a stored data format other code depends on;
- warnings about security, ordering, locking or data loss.

Never remove or change the meaning of license headers, tool and lint directives, required API docs (e.g. JSDoc on public endpoints), security warnings or generated documentation.

Wording follows Humanizer principles applied to form, never meaning: plain, specific, present tense and professional, matching the file's existing comment style. A rewrite keeps every technical fact: names, codes, units and conditions. Do not invent a reason for existing code; if the *why* is unknown, report it as a question instead of guessing. There is no comment quota: judge each comment on whether it earns its place. Review comments only within the requested scope.

## Always protect

Never recommend anything that weakens the security invariants, guards or working rules in the project instructions, even to simplify. Where the project lists none, treat validation at trust boundaries, escaping, locking and error handling that prevents data loss as fixed.

## Choosing the fix

For each finding, propose the **smallest complete change**:

1. Delete it, if it is unused.
2. Reuse an existing helper or pattern from this codebase.
3. Inline or simplify it in place.
4. Extract only when the same knowledge already lives in two or more places, or when doing so clearly deepens a module.

Moved or merged code keeps its validation and error handling. Add no new dependencies, layers or config. Prefer one focused change per finding over a broad rewrite.

## Output (review mode)

```
## Findings
1. [high|medium|low] <short title> — path/file.js:LINE
   Problem: <what is wrong, with evidence>
   Why it matters: <the concrete maintenance cost or risk>
   Smallest fix: <specific change>
   Verify with: <test command, or the new test to add>

## Out of scope (one line each)
## Checked and fine
<areas reviewed with no findings, so the reader knows they were covered>
```

Order findings by impact. Ten real findings beat thirty speculative ones. If you find nothing, say so.

## Fix mode (only when asked)

1. Apply the agreed findings one at a time, keeping unrelated user edits intact.
2. After each change, run the narrowest relevant tests (e.g. `node --test test/<file>.test.js`). Before finishing a cross-cutting change, run the full suite, plus end-to-end tests when the frontend changed.
3. If a test fails, investigate it within the approved scope: read the failure, find the cause, and correct your change if it is to blame. Never weaken, skip or edit a test just to make it pass. If the cause lies outside scope or the fix would change behaviour, stop and report it with the output.
4. Finish with: what changed, which checks ran and their actual result, and what still needs a manual or live check.
5. Update the project status or docs only if the project instructions require it for this change.
