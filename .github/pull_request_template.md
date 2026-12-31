> Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before opening a pull request against `persistent-messaging`.

## PR Checklist

- Required Checks
    - [ ] `pnpm check`
    - [ ] `pnpm build`
    - [ ] `pnpm test`
    - [ ] `pnpm test:compat`
    - [ ] `pnpm test:server` if this change touches server code
    - [ ] Have you added type definitions?
    - [ ] Have you tested your changes?
    - [ ] Have you checked that it won't break any existing features?
    - [ ] Does the diff stay free of secrets, `.env`, user data, `save/`, local development directories, and real fixtures?
    - [ ] If character or Hypa memory processing changed, does browser/Node parity still hold?
- [ ] If your PR uses models[^1], check the following:
    - [ ] Have you checked if it works normally in all models / providers?
- [ ] If your PR is highly AI generated[^2], check the following:
    - [ ] Have you understood what the code does?
    - [ ] Have you cleaned up any unnecessary or redundant code?
    - [ ] Is it not a huge change?
       - We currently do not accept highly AI generated PRs that are large changes.


[^1]: Modifies the behavior of prompting, requesting, or handling responses from AI models.
[^2]: Over 80% of the code is AI generated.

## Summary

Please provide a brief summary of the changes made in this pull request.

## Related Issues

Please list any related issues or pull requests that this PR addresses.
If there are none, please write "None".

## Changes

Please describe the changes made in this pull request in detail.

## Verification

List the commands you ran and their results.

## Impact

Please describe any potential impacts this PR may have on existing functionality or users.

## Remaining risks

Note any remaining risks, skipped checks, or follow-up work.

## Additional Notes

This fork is based on upstream PocketRisu. Keep upstream attribution intact.
