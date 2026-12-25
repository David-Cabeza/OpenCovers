// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "release.sh");
const [OLD, NEW, HEAD] = ["a", "b", "c"].map((c) => c.repeat(40));
let dir;

// Answers the two questions release.sh asks GitHub, and runs the script's own --jq on the answer.
const GH = `#!/usr/bin/env bash
case "$*" in *graphql*) answer=$DEPLOYMENTS ;; */approvals*) answer=$APPROVALS ;; esac
while [ "$1" != --jq ]; do shift; done
jq -r "$2" <<< "$answer"
`;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "release-"));
  writeFileSync(path.join(dir, "gh"), GH);
  chmodSync(path.join(dir, "gh"), 0o755);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const deployments = (...nodes) => JSON.stringify({ data: { repository: { deployments: { nodes } } } });
const deployment = (state, commitOid, environmentUrl) => ({ state, commitOid, latestStatus: { environmentUrl } });
const live = (sha) => deployments(deployment("ACTIVE", HEAD, `https://opencovers.dev/?commit=${sha}`));
const approval = (state, name = "github-pages") => JSON.stringify([{ state, environments: [{ name }] }]);

function release(args, env = {}, cwd = dir) {
  const { status, stdout, stderr } = spawnSync("bash", [script, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, GITHUB_RUN_ID: "1", DEPLOYMENTS: live(OLD), APPROVALS: "[]", ...env },
  });
  return { status, out: stdout.trim(), err: stderr };
}

describe("release.sh published", () => {
  it("reads the published commit from the deployment, not the commit the run started on", () => {
    expect(release(["published"]).out).toBe(OLD);
  });

  it("skips a newer deployment that failed or still waits", () => {
    const DEPLOYMENTS = deployments(deployment("WAITING", HEAD, null), deployment("FAILURE", HEAD, null), deployment("ACTIVE", HEAD, `https://opencovers.dev/?commit=${OLD}`));
    expect(release(["published"], { DEPLOYMENTS }).out).toBe(OLD);
  });

  it("takes the run's commit for a deployment from before the address carried it", () => {
    expect(release(["published"], { DEPLOYMENTS: deployments(deployment("ACTIVE", NEW, "https://opencovers.dev/")) }).out).toBe(NEW);
  });

  it("fails when nothing is published", () => {
    expect(release(["published"], { DEPLOYMENTS: deployments() }).status).toBe(1);
  });
});

describe("release.sh gate", () => {
  it("lets an approved run through while the published commit is the one compared with", () => {
    expect(release(["gate", OLD], { APPROVALS: approval("approved") }).status).toBe(0);
  });

  it.each([
    ["nobody was asked", "[]"],
    ["the owner said no", approval("rejected")],
    ["the approval is for another environment", approval("approved", "demo")],
  ])("stops when %s", (_, APPROVALS) => {
    const { status, err } = release(["gate", OLD], { APPROVALS });
    expect(status).toBe(1);
    expect(err).toContain("Nobody approved this run");
  });

  it("stops an approved run when another commit was published after its list was made", () => {
    const { status, err } = release(["gate", OLD], { APPROVALS: approval("approved"), DEPLOYMENTS: live(NEW) });
    expect(status).toBe(1);
    expect(err).toContain(`now serves ${NEW}`);
  });
});

describe("release.sh check", () => {
  it("accepts only the full SHA of a commit that is on main", () => {
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo, encoding: "utf8" }).trim();
    const repo = mkdtempSync(path.join(dir, "repo-"));
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "first");
    const first = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "second");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "not merged");
    expect(release(["check", first], {}, repo).status).toBe(0);
    expect(release(["check", git("rev-parse", "HEAD")], {}, repo).err).toContain("is not on main");
    expect(release(["check", first.slice(0, 8)], {}, repo).err).toContain("full 40-character SHA");
    expect(release(["check", "main"], {}, repo).status).toBe(1);
  });
});
