# Working rules for Claude

Architecture, tests and processes are described in [CONTRIBUTING.md](CONTRIBUTING.md).

## Git

Load and follow the `git-workflow` skill before every commit, push or pull request. It comes
from the plugin `git-workflow@domi3006-skills` (repository `domi3006/claude-skills`), which
`.claude/settings.json` enables. The project-specific rules below take precedence over it.

- **Commit author:**
  `git -c user.name="Dominik Laton" -c user.email="5870394+domi3006@users.noreply.github.com" commit`
- **Required checks** before the user merges: `Unit-Tests`, `E2E Mock-Immich`,
  `E2E echtes Immich`, `E2E echtes authentik`, `E2E Traefik`, `Docker-Image`,
  `Sicherheits-Scan (CVEs)`.
- **Tags and releases** are created by the user in the GitHub UI (Releases → Draft a new
  release → new tag `vX.Y.Z` on `main`). Claude prepares the version in `web/package.json` and
  the release notes, and afterwards checks the published images `X.Y.Z`, `X.Y`, `X` and
  `latest` on ghcr.io.
- **Patch releases** (`X.Y.Z+1`) with security updates are created weekly by
  `.github/workflows/patch-release.yml`.

## Language

- Talk to the user in German.
- All text in the repository is written in English (documentation, comments, commit messages,
  pull requests).
- Exception: the app's user interface texts are still German. The README quotes them as shown
  in the app, with an English translation in parentheses.

## Other

- `docs/screen-preview.png` is only renewed on purpose with `SCREENSHOT=1 ./run-immich-test.sh`;
  otherwise discard changes with `git checkout docs/screen-preview.png`.
