@AGENTS.md

## Claude Code specifics

- Run commands from PowerShell-style examples in answers, but the Bash tool here is Git Bash: use forward slashes and Unix syntax inside tool calls.
- Use Context Mode (`ctx_execute`) for output longer than about 20 lines when it is installed. It is optional tooling, not a project dependency.
- Do not start subagents or a second review pass unless asked.
- Model choice is the owner's: Sonnet for routine slices, Opus for rotation, auth and release reviews.
