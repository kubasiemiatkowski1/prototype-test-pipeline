#!/usr/bin/env bash
# Run before every push. Fails if any term from the private, git-ignored
# .leak-denylist (one term per line, case-insensitive, # for comments) appears
# in the working tree or anywhere in git history, or if gitleaks finds a secret.
set -euo pipefail
cd "$(dirname "$0")/.."

DENYLIST=".leak-denylist"
status=0

if [[ ! -f "$DENYLIST" ]]; then
  echo "Missing $DENYLIST. Create it with the names, domains and ids that must never appear." >&2
  exit 2
fi

terms=$(grep -v '^\s*#' "$DENYLIST" | sed '/^\s*$/d')

echo "== Working tree"
if grep -rniF --exclude-dir=.git --exclude="$DENYLIST" -f <(printf '%s\n' "$terms") .; then
  status=1
fi

echo "== Git history"
if git rev-parse --verify HEAD >/dev/null 2>&1; then
  if git log --all -p --format='commit %H %an <%ae>' | grep -niF -f <(printf '%s\n' "$terms"); then
    status=1
  fi
else
  echo "(no commits yet)"
fi

echo "== Commit author"
author="$(git config user.name) <$(git config user.email)>"
echo "Next commits will use: $author"
if printf '%s\n' "$author" | grep -iF -f <(printf '%s\n' "$terms") >/dev/null; then
  echo "Author matches the denylist. Set a personal identity for this repo:" >&2
  echo "  git config user.email <your GitHub noreply email>" >&2
  status=1
fi

echo "== Secrets"
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks detect --source . --no-git --no-banner || status=1   # files on disk
  gitleaks detect --source . --no-banner || status=1            # git history
else
  echo "gitleaks not installed: brew install gitleaks" >&2
  status=1
fi

if [[ $status -eq 0 ]]; then echo "Clean."; else echo "Leak scan FAILED." >&2; fi
exit $status
