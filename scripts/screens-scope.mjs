// What the `screens` job of verify-screens walks. The job runs on every pull request and on every push to main, because
// a required check that does not run never reports. On main it runs every walk that CI runs, whatever the push changed,
// because the demo is deployed on its word. A walk marked `local` in journeys.json runs on a contributor's machine, and
// in CI too when the branch changes its file; the one of the site also runs when the site changes. A pull request walks
// nothing only when every changed file is on the list below.
//   node scripts/screens-scope.mjs           reads the changed files and says what to walk: the app, the site, or neither
//   node scripts/screens-scope.mjs verdict   the last step: fails unless everything that had to be walked passed
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// What decides or prepares the walk is walked, wherever it is.
const WALK = [/^\.claude\/skills\/verify-opencovers\//, /^\.github\/workflows\/verify-screens\.yml$/, /^scripts\/(screens-scope\.mjs|ci-postgres\.sh)$/];
// Nobody sees these on a screen. A path that is not here is walked, so a new folder needs no line. It does not read the
// map of the recipe: a path made quiet there would turn this check green.
const QUIET = [
  /^(docs|changes|scripts|tools|\.github|\.claude|\.cursor)\//,
  /^[^/]+\.md$/,
  /^(LICENSE|LICENSE-APACHE|NOTICE|\.editorconfig|\.gitattributes|\.gitignore)$/,
  /^apps\/(api|mcp|widget)\/test\//,
  /^apps\/widget\/e2e\//,
  /^apps\/.*\.test\.tsx?$/,
];
const SITE = /^apps\/site\//;
// These are read by both. Every walk takes the browser's driver from the packages of the site.
const BOTH = /^(apps\/site\/package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.pnpmfile\.cjs)$/;

const matches = (list, file) => list.some((re) => re.test(file));

export function scope(files) {
  // No changed file means main, a comparison that went wrong, or that nobody can tell what changed.
  if (files.length === 0) return { app: true, site: true, seen: [] };
  const seen = files.filter((file) => matches(WALK, file) || !matches(QUIET, file));
  return { app: seen.some((file) => !SITE.test(file) || BOTH.test(file)), site: seen.some((file) => SITE.test(file) || BOTH.test(file)), seen };
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] });

/** What a pull request changes, or none when the comparison cannot be made. A moved file counts at its old path and at its new one. */
export function changedFiles() {
  try {
    // GitHub tests a pull request as the merge of its branch into main, so the first parent is main.
    git("rev-parse", "--verify", "--quiet", "HEAD^2");
    return git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD").split("\0").filter(Boolean);
  } catch (e) {
    console.log(`Could not compare with main: ${e.message.split("\n")[0]}`);
    return [];
  }
}

/** Why the job may not be green, or null. `wanted` is what the first step said, `ended` how each walk ended. */
export function refusal(wanted, ended) {
  for (const part of ["app", "site"]) {
    if (wanted[part] === "false") continue;
    if (wanted[part] !== "true") return `the first step did not say whether to walk the ${part}`;
    const bad = Object.entries(ended[part]).find(([, outcome]) => outcome !== "success");
    if (bad) return `the ${part} had to be walked and "${bad[0]}" ended as "${bad[1] || "nothing"}"`;
  }
  return null;
}

function say(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

function main() {
  const { env } = process;
  if (process.argv[2] === "verdict") {
    const why = refusal({ app: env.APP, site: env.SITE }, { app: { walks: env.WALKS, lifecycle: env.LIFECYCLE }, site: { walk: env.SITE_WALK } });
    if (why) {
      say(`Not green: ${why}.`);
      process.exitCode = 1;
    } else if (env.APP === "false" && env.SITE === "false") say("Green with nothing walked: this change has nothing to look at.");
    else say(`Green: walked ${[env.APP === "true" && "the app", env.SITE === "true" && "the site"].filter(Boolean).join(" and ")}. A walk marked "skip" in the log runs on a contributor's machine, and in CI only when the branch changes its file. The site's walk is the exception: a step of its own also runs it, even after a "skip", when a change touches the site or the package files it shares with the app, and on every push to main.`);
    return;
  }
  const files = env.EVENT === "pull_request" ? changedFiles() : [];
  const { app, site, seen } = scope(files);
  if (!app && !site) say(`Nothing to look at: none of the ${files.length} changed files is seen on a screen.`);
  else {
    say(`To walk: ${[app && "the app", site && "the site"].filter(Boolean).join(" and ")}.`);
    console.log(seen.length ? seen.slice(0, 20).join("\n") : "Every walk that CI runs is run: this is main, or the changed files are not known.");
  }
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `app=${app}\nsite=${site}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
