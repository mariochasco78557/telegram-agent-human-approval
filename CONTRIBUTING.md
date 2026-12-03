# Contributing

```bash
npm ci --ignore-scripts
npm run check      # lint + tests with coverage gate + demo
```

- Node 22 or newer. No runtime dependencies: please do not add one without opening an issue first.
- Every behaviour change needs a test. End-to-end behaviour goes in a JSON scenario under `mock/scenarios/`;
  `test/e2e.test.js` runs every scenario automatically.
- Changes that widen the agent profile, add a tool, add a write path or add a network call must update
  `docs/threat-model.md` and explain why in the pull request.
- Use fictional data only. No real names, tokens, chat ids or messages, in code, tests or issues.
- Keep comments and docs in plain English.

By participating you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
