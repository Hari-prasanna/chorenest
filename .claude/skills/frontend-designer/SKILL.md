
---
name: frontend-designer
description: Review interfaces, explore visual directions, prototype approved experiments or integrate a selected design.
argument-hint: "[review | explore | prototype | implement] [screen, flow, diff or brief]"
disable-model-invocation: false
---

# Frontend designer

Scope: $ARGUMENTS

Invoke manually with `/frontend-designer`. Default to **Review**. Review and Explore are read-only. Prototype and Implement each require explicit approval for their scope. Approval of a direction alone does not authorise edits.

## Ground rules

Follow applicable `AGENTS.md` instructions. Preserve business rules, permissions, security, data integrity, application functionality and unrelated edits. Flag conflicts before editing.

Use local files, supplied evidence and existing project-approved tools. Do not fetch external resources, install dependencies, add hooks, scripts, binaries or telemetry, or automatically generate design files. Never deploy or change live data through this skill.

## Product context

Identify the users, their primary tasks and what success looks like. Inspect relevant flows, components, tokens and states. Treat `DESIGN.md` as the current baseline. Challenge it freely during exploration. Update it only after approval of the new direction and the documentation change.

For a new project, use the brief and representative content. State assumptions. For analytics dashboards, start with the decision the reader needs to make. Keep units, time ranges, filters and comparisons clear. Distinguish zero from missing data.

## Review

Assess usability and accessibility. Rank findings by user impact. Label evidence **Source** for code, **Visual** for a render or screenshot, and **Interaction** for behaviour directly tested. Include the state, viewport and theme when known. A screenshot cannot establish keyboard behaviour.

```text
## Findings
1. [high|medium|low] <short title> — <path:line or screen reference>
   Problem: <evidence and affected task>
   Why it matters: <user impact>
   Smallest fix: <specific change>
   Verify with: <test or interaction>

## Out of scope
<one line each>

## Checked and fine
<areas reviewed without findings>
```

Say when no findings are supported. Keep subjective preferences separate and list unverified concerns as checks.

## Explore

A working design can still be improved. No defect is required. Ask what could make the task easier, more satisfying or more distinctive for these users.

Propose at least two genuinely different directions unless the user requests one. Vary typography, colours, layout, navigation, components, visual identity or interaction patterns. For example, compare a task-first home screen with a timeline that helps users plan ahead.

For each direction, describe the first thing users see, the next action and how the flow changes. Compare against the baseline using the same tasks and constraints. Explain expected benefits, trade-offs, complexity and what to keep. Label hypotheses separately from observed outcomes. Recommend the simplest experiment that could distinguish the alternatives.

## Prototype

With explicit approval, build a reversible experiment in DEV or an isolated preview. Define the question, comparison, success criteria and rollback before editing. Use representative mock data and keep the baseline available. Limit changes to what tests the idea. Report observations, uncertainties and how to discard the experiment. Stop before integration.

## Implement

With explicit approval, integrate the selected direction. Reuse existing components and tokens where they fit. Check shared consumers before changing common styles. Keep changes scoped and avoid unnecessary complexity.

Follow project regression tests. Compare the affected tasks with the baseline. Report automated results, visual and interaction checks, and outstanding manual or live checks separately. Claim performance gains only when measured.

## Design checks across modes

- Check hierarchy, spacing, alignment, typography and contrast in each theme. Give emphasis to meaningful content. Question generic decoration that competes with the task.
- Start at phone width. Check long text, zoom, touch targets, fixed navigation, virtual keyboards and wider layouts.
- Check accessible names, keyboard order, visible focus, dialog focus return, reduced motion and alternatives to colour or hover alone.
- Cover loading, empty, success and error states. Prevent duplicate submissions, preserve valid input and explain recovery.
- Use familiar words and precise action labels. Remove filler and exaggerated claims. Preserve required wording. Comment on non-obvious constraints or trade-offs.
- Avoid unnecessary fonts, large assets, animations and dependencies that increase loading or rendering costs.
- Use tables for exact values and charts for meaningful patterns. Provide accessible summaries for visual data.

**Sources.** Independently written guidance informed by [Impeccable](https://github.com/pbakaus/impeccable) and [Anthropic frontend-design](https://github.com/anthropics/skills/tree/main/skills/frontend-design) (Apache 2.0), [UI/UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) and Siqi Chen's [Humanizer](https://github.com/blader/humanizer) (MIT). Visual review principles draw on [Unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), reframed here for evidence-based review.
