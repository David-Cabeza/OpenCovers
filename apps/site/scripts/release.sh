#!/usr/bin/env bash
# The steps of .github/workflows/deploy-site.yml that decide what may be published. Nothing here publishes.
#   release.sh published                  prints the commit that opencovers.dev serves now
#   release.sh check COMMIT               fails unless COMMIT is a full SHA that is already on main
#   release.sh prepare FROM TO DIR        builds the site at both commits in DIR and writes DIR/summary.md.
#                                         FROM, the published commit, has to be on main
#   release.sh legal                      fails unless the environment gave the three legal details
#   release.sh replace                    cancels the earlier runs that still wait for approval
#   release.sh gate FROM                  fails unless this run was approved, nothing else is being published and
#                                         FROM is still what is published
# All but `check`, `prepare` and `legal` ask GitHub through `gh`. `prepare` runs on any machine:
#   see "Publish the site" in docs/deploy.md.
set -euo pipefail

repo=${GITHUB_REPOSITORY:-David-Cabeza/OpenCovers}
here=$(cd "$(dirname "$0")" && pwd)

fail() {
  echo "::error::$*" >&2
  exit 1
}

deployments() {
  # shellcheck disable=SC2016 # The dollars are GraphQL variables.
  gh api graphql -f owner="${repo%/*}" -f name="${repo#*/}" -f query='
    query($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        deployments(environments: ["github-pages"], first: 50, orderBy: {field: CREATED_AT, direction: DESC}) {
          nodes { state commitOid updatedAt latestStatus { environmentUrl } }
        }
      }
    }' --jq "$1"
}

# The run publishes a commit that its own ref does not name, so the publish job leaves it in the deployment's address.
# The deployments made before that carry no `commit=`, and each one published the commit it ran on.
published() {
  local commit
  commit=$(deployments '[.data.repository.deployments.nodes[] | select(.state == "ACTIVE")][0] // empty
      | ((.latestStatus.environmentUrl // "") | capture("commit=(?<sha>[0-9a-f]{40})").sha) // .commitOid')
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || fail "GitHub does not say which commit is published."
  echo "$commit"
}

check() {
  [[ $1 =~ ^[0-9a-f]{40}$ ]] || fail "Give the full 40-character SHA of a commit. Got '$1'."
  git merge-base --is-ancestor "$1" refs/remotes/origin/main || fail "$1 is not on main. Only a merged commit can be published."
}

build() {
  mkdir -p "$2"
  git archive "$1" | tar -x -C "$2"
  (cd "$2" && pnpm install --frozen-lockfile --filter @opencovers/site && pnpm --filter @opencovers/site build)
}

prepare() {
  local from=$1 to=$2 dir=$3 range="$1...$2" order old new
  check "$from"
  build "$from" "$dir/published" >&2 & old=$!
  build "$to" "$dir/candidate" >&2 & new=$!
  wait "$old" || fail "The site does not build at $from, the published commit, so there is nothing to compare with."
  wait "$new" || fail "The site does not build at $to."
  if [ "$from" = "$to" ]; then
    order="Es el commit que ya está publicado."
  elif git merge-base --is-ancestor "$from" "$to"; then
    order="Cambios de main que se publicarían: $(git rev-list --count --first-parent "$from..$to")."
  elif git merge-base --is-ancestor "$to" "$from"; then
    order="**Es una vuelta atrás.** Cambios de main que se quitarían de la web: $(git rev-list --count --first-parent "$to..$from")."
    range="$to...$from"
  else
    order="No está en la misma línea de main que lo publicado."
  fi
  {
    echo "### Qué cambia en la web si se publica \`${to:0:8}\`"
    echo
    echo "Ahora está publicado [\`${from:0:8}\`](https://github.com/$repo/commit/$from). $order [Ver el código](https://github.com/$repo/compare/$range)."
    echo
    node "$here/texts.mjs" "$dir/published/apps/site/dist" "$dir/candidate/apps/site/dist" \
      "https://github.com/$repo/raw/$from/apps/site/public/" "https://github.com/$repo/raw/$to/apps/site/public/"
  } > "$dir/summary.md"
}

# GitHub hands over an empty value, and no error, when the environment or a secret does not exist.
legal() {
  local name missing=()
  for name in LEGAL_NAME LEGAL_TAX_ID LEGAL_ADDRESS; do
    [[ ${!name:-} =~ [^[:space:]] ]] || missing+=("SITE_$name")
  done
  [ ${#missing[@]} -eq 0 ] || fail "The site-legal environment has no value for: ${missing[*]}. The environment or the secret is missing (docs/deploy.md#legal-details). Nothing was published."
}

# Only a run that waits is touched. One that was approved a moment ago still has to start its machine and pass the gate
# before it deploys, so a cancellation that crosses with the approval arrives before anything is published.
replace() {
  local run
  for run in $(gh api "repos/$repo/actions/workflows/deploy-site.yml/runs?status=waiting&per_page=100" \
    --jq ".workflow_runs[] | select(.id < $GITHUB_RUN_ID) | .id"); do
    echo "Cancelling run $run, which this one replaces."
    gh api --method POST "repos/$repo/actions/runs/$run/cancel" > /dev/null
  done
}

gate() {
  local approved now deploying
  approved=$(gh api "repos/$repo/actions/runs/$GITHUB_RUN_ID/approvals" \
    --jq 'any(.[]; .state == "approved" and any(.environments[]; .name == "github-pages"))')
  [ "$approved" = true ] || fail "Nobody approved this run. The github-pages environment needs a required reviewer (docs/deploy.md#public-site). Nothing was published."
  # This run is one of them. A deployment that GitHub left half way is not waited for: a deploy takes 10 minutes at most.
  deploying=$(deployments '[.data.repository.deployments.nodes[]
    | select((.state == "IN_PROGRESS" or .state == "QUEUED") and (.updatedAt | fromdateiso8601) > now - 1800)] | length')
  [ "$deploying" -le 1 ] || fail "Another publication is under way. Nothing was published by this run. When the other ends, run deploy-site again."
  now=$(published)
  [ "$now" = "$1" ] || fail "The list of texts was made against $1 and the site now serves $now. Nothing was published. Run deploy-site again to see the right list."
}

command=${1:-}
case "$command" in
  published | check | prepare | legal | replace | gate)
    shift
    "$command" "$@"
    ;;
  *) fail "Unknown command '$command'. Use published, check, prepare, legal, replace or gate." ;;
esac
