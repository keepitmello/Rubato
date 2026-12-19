# Bring over projects, skills and instructions

Ask “Bring over my active projects and writing rules. Leave my old experiments alone.” Rubato looks for work from Claude Code, Codex and Antigravity together. It can register project folders, adapt custom skills and instructions, and bring over supported local MCP connections.

Review the proposed group in the setup conversation. You can narrow it before you agree: “Only the two book projects, plus the proofreading skill.” Rubato registers the folders where they already live. Your previous conversations stay in the original tools.

After import, check the results for skipped items and open a project from the sidebar. If a skill seems missing, compare its purpose with the installed skills. Rubato can skip duplicates or adapt a name. If an item changed during review, scan again and check the new version before importing it.

## Setup controls

- **One setup conversation**: The first login opens “Rubato 시작하기” / “Get started with Rubato”. Welcome and Settings → Getting started open or resume it without a project. The caller follows `rubato-onboarding` through setup and import in that same conversation. It scans Claude Code, Codex and Antigravity together (`input:{scan:true}`, follow `nextOffset`; `rubato-onboard scan --json`), inspects redacted candidates (`input:{inspect:true,ids:[...]}`) and proposes one concise bundle of active projects, distinct custom skills, portable rules and supported local MCPs. No tool questionnaire, checklist or chat history. Adjust conversationally; apply only after agreement. The caller reads the shipped `harness-engineering` skill at `harnessEngineeringPath` directly, edits here and supplies operation `import` with `{ids,drafts}` (`rubato-onboard import --stdin --json`). The desktop registers folders, protects originals, backs up Rubato settings and refreshes installed AGY instructions. Report actual results and unresolved steps. The manual picker and `rubato-onboard import <id>... --json` are secondary options. This read-only Guide never receives the private inventory.
