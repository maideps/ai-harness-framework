# Contributing to AI Harness Framework

Thanks for considering a contribution. Bug reports, fixes, documentation, new stack support and eval runs are all welcome.

This repository is built with its own harness, so a code change goes through the same gate the harness gives your agent. This guide explains that path, and a shorter one for documentation.

## Find something to work on

- Issues labeled [`good first issue`](https://github.com/maideps/ai-harness-framework/labels/good%20first%20issue) are small and self-contained, and say which files they touch.
- Issues labeled [`help wanted`](https://github.com/maideps/ai-harness-framework/labels/help%20wanted) are larger or need something the maintainer doesn't have, such as a toolchain or an agent subscription.
- Comment on the issue before you start, so two people don't work on the same thing.
- For a new idea, open an issue first. Code changes need an approved feature declaration (see below), and agreeing on the issue first saves you from writing code that has to change.

## Set up

You need Node.js 18 or newer. Make is optional, since every make target has an `npm run` equivalent. On Windows, use Git Bash for `./init.sh`.

```bash
git clone https://github.com/<you>/ai-harness-framework.git
cd ai-harness-framework
./init.sh          # checks the environment and prints the session brief
npm run check      # verification scoped to your change
```

`node scripts/framework-check.mjs selftest --full` runs the full self-test suite, and `npm run help` lists every command.

## Documentation and typo fixes

For a change that only touches documentation (files under `docs/`, or `.md` files outside `skills/` and `templates/`):

1. Make the change on a branch.
2. Run `npm run check`. For a documentation-only branch it runs lint, which checks that the commands, links and paths the docs mention exist.
3. Open a pull request.

## Code changes

Every behavior change is a feature in `feature_list.json`, and a feature can only become `passing` through the verification gate. The loop below is the one in [AGENTS.md](AGENTS.md); the [Usage Guide](docs/USAGE.md) explains each command.

1. **Agree on the declaration.** The maintainer adds the feature to `feature_list.json` once its behavior and verification are agreed on the issue (`npm run shape` and `npm run add-feature`). You can propose the wording in the issue.
2. **Clarify and activate.** `npm run clarify -- <id>`, answer the open questions on the issue or from the code, then `npm run activate -- <id>`.
3. **Implement it with tests.** Write the acceptance test from the declared behavior first. The `testing` skill (`npm run skill -- testing`) says which layer a test belongs in.
4. **Commit, then get a fresh review.** `npm run review -- <id>` prints a brief for a reviewer that did not write the change: a new agent session, a subagent or a person. The review goes in `.harness/reviews/<id>.md`, and each finding is marked fixed or accepted.
5. **Pass the gate.** `npm run verify-feature -- <id>` runs every layer and records the evidence in `.harness/state/<id>.json`. Commit that file.
6. **Write the session note.** `node scripts/framework-check.mjs progress-new "<title>"` starts it. Fill in every section, and update `README.md` and `docs/quality-document.md` as the [End of Session](AGENTS.md#end-of-session) list says.
7. **Open the pull request.** CI runs the full check, the adoption matrix and `npm run evidence-check`, which fails if the code changed after the commit its evidence names.

If this loop is new to you, open a draft pull request with your code and tests and say which steps you didn't get to. The maintainer will help you finish it.

## Commits

- One logical change per commit, and the repository works after every commit.
- The message explains why, not only what. Prefixes such as `feat:`, `fix:` or `docs:` are welcome but not required.
- Update the docs in the same commit as the code they describe.
- Keep edits to what the change needs: no reformatting or renaming of code it doesn't touch.

## Code of conduct

This project follows the [Code of Conduct](CODE_OF_CONDUCT.md). By taking part you agree to follow it.

## License

By contributing, you agree that your contributions are licensed under the project's [MIT License](LICENSE).
