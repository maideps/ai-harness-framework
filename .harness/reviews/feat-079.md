Reviewer: subagent

## Findings

- [fixed 563acca] scripts/framework-check.mjs:3590 — The zero-pass check requires the literal words `node --test` in the outer command. In temporary projects both `test: npm run test:unit` with `test:unit: node --test` and `test: node --enable-source-maps --test` earned PASS with `ℹ tests 0` and `ℹ pass 0` in the log. The same false PASS occurred for a required e2e script calling an npm alias. Honor the Node reporter's zero-pass summary on these layers even through indirection.
- [fixed 563acca] scripts/framework-check.mjs:3599 — The documented chain `node scripts/framework-check.mjs e2e && node --test works.test.cjs` ran one passing test in a temporary adopter, yet the gate failed its required e2e layer as entirely skipped. The wrapper's unconditional SKIP masks the real suite that follows it. Support the chaining guidance in skills/testing/SKILL.md:59 while keeping the existing setup-only regression blocked.
- [fixed 563acca] scripts/framework-check.mjs:2199 — An automatically detected Python project with only one test marked `@pytest.mark.skip` printed `1 skipped` and then `[PASS] Layer 2`. The gate wrote PASS evidence with `skipReported: false` for `python -m pytest -q`. Handle an entirely skipped pytest suite as unverified while allowing mixed runs with actual passing tests.
