---
name: write-skill
description: Use when adding a skill or rewriting a skill's description: the SKILL.md format, how to write a description that says when to load it, and how lint validates it.
---
# Write Skill

The meta-skill: how to add a capability pack to this harness.

## When to Use

- Adding a reusable workflow the team repeats (deploy, migrations, reviews, on-call…)
- Improving an existing skill
- Onboarding a skill from another framework or project

## Workflow

1. Create a folder under `skills/` named after the skill (kebab-case, one word or hyphenated).
2. Write `skills/<name>/SKILL.md` with:
   - YAML frontmatter between `---` lines: `name` (must match the folder name) and `description` (one line). An agent sees only this line when deciding whether to open the skill, so start with when the skill is needed, in the words the task usually arrives in, then say what it does: "Use before calling a feature done or opening its pull request, when ...: ...". The description must contain the word `when`; lint rejects one that does not. A shipped skill's description is also repeated word for word in AGENTS.md's skills list, which lint checks. `npm run skill` lists every skill with this line, and agents load one with `npm run skill -- <name>`, which records the load; `npm run skill-usage` lists skills no session has used in 30 days: their description is the first thing to rewrite.
   - A `## When to Use` section listing the triggering situations.
   - A `## Workflow` section — numbered, concrete steps using real commands and file names.
   - A `## Quick Reference` checklist of the must-do items.
3. Optionally add a `references/` subfolder for deep material and `examples/` for worked examples; reference them from the workflow.
4. Run `npm run skills-sync`, which writes the skill's Claude Code wrapper in `.claude/skills/<name>/SKILL.md` (rerun it after changing a description). Then run `npm run lint` — the runner validates every skill: SKILL.md exists, frontmatter present, name matches the folder, description present and containing the word `when`, `When to Use` present, each shipped skill's AGENTS.md line matching its description, and a current wrapper for every skill.
5. Keep the skill generic — no instance-specific content (no feature ids, dates, or machine paths from a specific project). Project-specific knowledge belongs in project skills, which adopters may add under `skills/`.

## Rules

- Skills are capability packs, not process law — AGENTS.md stays the operating manual.
- One skill, one workflow. Split rather than bloat.
- Ground every step in commands and files that actually exist in this harness.

## Quick Reference

- [ ] Folder `skills/<name>/` with `SKILL.md`
- [ ] Frontmatter: `name` matches folder, `description` starts with when to use the skill
- [ ] `## When to Use`, `## Workflow`, `## Quick Reference` sections
- [ ] No instance-specific content
- [ ] `npm run lint` passes skill validation
