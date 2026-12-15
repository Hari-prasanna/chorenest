@AGENTS.md

## Claude Code specifics

- Run commands from PowerShell-style examples in answers, but the Bash tool here is Git Bash: use forward slashes and Unix syntax inside tool calls.
- Use Context Mode (`ctx_execute`) for output longer than about 20 lines when it is installed. It is optional tooling, not a project dependency.
- Do not start subagents or a second review pass unless asked.
- Model choice is the owner's: Sonnet for routine slices, Opus for rotation, auth and release reviews.

## Skill use

Invoke the skill explicitly by name. If it is not installed, say so and continue without it. Use only the ones that fit the task, once, in the same single-agent, narrow-scope flow.

| Task | Skill |
|---|---|
| New code, changes, simplification | `ponytail` |
| Review affected code, apply approved maintainability fixes | `codebase-maintainer` |
| UI work | `frontend-designer`, then `unslop` |
| Docs, comments, user-facing copy | `humanizer` |
| Sign-in, authorization or rent/financial-data changes | `security-review` |
| Browser checks | `npm run test:e2e` (Playwright, not a skill) |
| Release | `engineering:deploy-checklist` |
