# AGENTS.md

## Keep the documentation up to date

The documentation in `docs/` is published with the app. When a change adds a
significant feature, or changes the UI or behavior that the docs describe,
update the docs in the same commit or pull request.

- Search `docs/` and `README.md` for the feature, label or shortcut you
  changed, and update every place that mentions it.
- Describe a new feature on the matching page in `docs/app/` or `docs/raw/`.
  Add a guide only if it answers a new question a user would have.
- If a picture no longer matches the app, retake it with `docs/shots.mjs`.
  Define new pictures in `docs/shot-list.mjs`. If you can't retake one, say
  which pictures are out of date.
- Run `python3 docs/check.py`. It catches missing shortcuts, labels and
  pictures, but not text that has become wrong, so read the affected pages too.
- Internal refactoring and fixes that don't change what the docs say need no
  update.

Write in simple, natural sentences that suit both newcomers and color
scientists. Give the source of every RAW number, and use American spelling.
