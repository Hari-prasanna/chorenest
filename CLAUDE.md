@AGENTS.md

## Claude Code specifics

The shared rules, documentation standards and skill list are in AGENTS.md. This file adds only what is specific to Claude Code.

- Run commands from PowerShell-style examples in answers, but the Bash tool here is Git Bash: use forward slashes and Unix syntax inside tool calls.
- Use Context Mode (`ctx_execute`) for output longer than about 20 lines when it is installed. It is optional tooling, not a project dependency.
- Do not start subagents unless asked.
- Model choice is the owner's: Sonnet for routine slices, Opus for rotation, auth and release reviews.
- Invoke a skill explicitly by name. If it is not installed, say so and continue without it.
- Browser checks use `npm run test:e2e` (Playwright, not a skill). For a release, use `engineering:deploy-checklist`.
