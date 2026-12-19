## Summary

<!-- What changed and why. The PR title becomes the squash commit and drives release automation. -->

## Testing

- [ ] `npm run format:check`
- [ ] `npm run verify`
- [ ] `npm run test:integration` (when database services are available)
- [ ] `npm run package` and `npm run smoke:host` (when touching hosts, webviews or build tooling)

## Checklist

- [ ] PR title follows `type(scope)!: imperative summary` (Conventional Commits 1.0.0, max 100 characters, no trailing period).
- [ ] Breaking changes are marked with `!` in the PR title and should go through the manual major release workflow.
- [ ] No manual version bumps, released changelog edits, tags or releases.
