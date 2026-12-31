// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "release.sh");
const NIF = "12345678Z"; // Invented, as every number here.
const [OLD, NEW, HEAD] = ["a", "b", "c"].map((c) => c.repeat(40));
let dir;

// Answers what release.sh asks GitHub with the script's own --jq, and writes down what it orders.
const GH = `#!/usr/bin/env bash
case "$*" in
  *"--method POST"*) echo "ORDER $*" >&2; exit 0 ;;
  *graphql*) answer=$DEPLOYMENTS ;;
  */approvals*) answer=$APPROVALS ;;
  *"publish-site.yml/runs?status=waiting"*) answer=$WAITING ;;
esac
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
const [OWNER, OTHER] = ["David-Cabeza", "someone-else"];
const status = (state, environmentUrl, login = OWNER) => ({ state, environmentUrl, creator: { login } });
// GitHub calls a deployment ACTIVE when its newest status is SUCCESS, and gives the statuses newest first.
const deployment = (state, commitOid, environmentUrl, { minutes = 0, by = OWNER, later = [] } = {}) => ({
  state,
  commitOid,
  updatedAt: new Date(Date.now() - minutes * 60000).toISOString().replace(/\.\d+/, ""),
  creator: { login: by },
  statuses: { nodes: [...later, status(state === "ACTIVE" ? "SUCCESS" : state, environmentUrl, by)] },
});
const live = (sha) => deployments(deployment("ACTIVE", HEAD, `https://opencovers.dev/?commit=${sha}`));
const approval = (state, name = "github-pages") => JSON.stringify([{ state, environments: [{ name }] }]);

function release(args, env = {}, cwd = dir) {
  const { status, stdout, stderr } = spawnSync("bash", [script, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, GITHUB_REPOSITORY: "David-Cabeza/OpenCovers", GITHUB_RUN_ID: "7", GITHUB_ACTOR: OWNER, GITHUB_TRIGGERING_ACTOR: OWNER, DEPLOYMENTS: live(OLD), APPROVALS: "[]", ...env },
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

  const address = (sha) => `https://opencovers.dev/?commit=${sha}`;
  const real = (later) => deployment("ACTIVE", HEAD, address(OLD), { later });
  const older = deployment("ACTIVE", HEAD, address(HEAD));

  it("passes over a deployment that another account created", () => {
    const DEPLOYMENTS = deployments(deployment("ACTIVE", NEW, address(NEW), { by: OTHER }), real(), older);
    expect(release(["published"], { DEPLOYMENTS })).toMatchObject({ status: 0, out: OLD });
  });

  it.each([
    ["a success with another address", status("SUCCESS", address(NEW), OTHER)],
    ["an end", status("INACTIVE", null, OTHER)],
  ])("passes over %s that another account added to the owner's deployment", (_, later) => {
    expect(release(["published"], { DEPLOYMENTS: deployments(real([later]), older) })).toMatchObject({ status: 0, out: OLD });
  });

  it("fails, and does not go back to an older one, when it cannot see what the owner's account said of a deployment", () => {
    const hidden = { ...real(), statuses: { nodes: Array(100).fill(status("INACTIVE", null, OTHER)) } };
    expect(release(["published"], { DEPLOYMENTS: deployments(hidden, older) })).toMatchObject({ status: 1, out: "" });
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

describe("a run that the owner's account did not start", () => {
  it.each([
    ["another account started", { GITHUB_ACTOR: OTHER, GITHUB_TRIGGERING_ACTOR: OTHER }],
    ["another account ran again", { GITHUB_TRIGGERING_ACTOR: OTHER }],
  ])("is refused before the list and after the approval when %s it", (_, env) => {
    for (const args of [["starter"], ["gate", OLD]]) {
      const { status, err } = release(args, { APPROVALS: approval("approved"), ...env });
      expect(status).toBe(1);
      expect(err).toContain("Only a run that David-Cabeza starts can publish");
    }
  });

  it("does not stop the owner's", () => {
    expect(release(["starter"]).status).toBe(0);
  });
});

describe("two publications at once", () => {
  const during = (...others) => deployments(deployment("IN_PROGRESS", HEAD, null), ...others, deployment("ACTIVE", HEAD, `https://opencovers.dev/?commit=${OLD}`));

  it("does not deploy over a publication that is under way", () => {
    const { status, err } = release(["gate", OLD], { APPROVALS: approval("approved"), DEPLOYMENTS: during(deployment("IN_PROGRESS", HEAD, null)) });
    expect(status).toBe(1);
    expect(err).toContain("Another publication is under way");
  });

  it("is not held by one that waits for approval, nor by one that GitHub left half way", () => {
    const DEPLOYMENTS = during(deployment("WAITING", HEAD, null), deployment("IN_PROGRESS", HEAD, null, { minutes: 45 }));
    expect(release(["gate", OLD], { APPROVALS: approval("approved"), DEPLOYMENTS }).status).toBe(0);
  });

  it("cancels the earlier runs that wait, and no other", () => {
    const { status, err } = release(["replace"], { WAITING: JSON.stringify({ workflow_runs: [{ id: 9 }, { id: 7 }, { id: 5 }, { id: 3 }] }) });
    expect(status).toBe(0);
    expect(err.match(/runs\/\d+\/cancel/g)).toEqual(["runs/5/cancel", "runs/3/cancel"]);
    expect(release(["replace"], { WAITING: '{"workflow_runs":[]}' })).toMatchObject({ status: 0, err: "" });
  });
});

describe("release.sh prepare", () => {
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" }).trim();
  let bin;
  let builds;
  beforeAll(() => {
    bin = mkdtempSync(path.join(dir, "bin-"));
    builds = path.join(bin, "builds");
    // Stands for the install and the build, and writes down where each one ran.
    writeFileSync(path.join(bin, "pnpm"), `#!/usr/bin/env bash\necho "$PWD" >> "${builds}"\nmkdir -p apps/site/dist && cp page.html apps/site/dist/index.html\n`);
    chmodSync(path.join(bin, "pnpm"), 0o755);
  });
  const site = () => {
    rmSync(builds, { force: true });
    const repo = mkdtempSync(path.join(dir, "repo-"));
    git(repo, "init", "-q");
    const commit = (text) => {
      writeFileSync(path.join(repo, "page.html"), `<!doctype html><html lang="es"><body><p>${text}</p></body></html>`);
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", text);
      return git(repo, "rev-parse", "HEAD");
    };
    const [first, second] = [commit("Primera"), commit("Segunda")];
    git(repo, "update-ref", "refs/remotes/origin/main", second);
    const prepare = (from, to, env) => release(["prepare", from, to, path.join(repo, "out")], { PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...env }, repo);
    return { repo, first, second, unmerged: commit("Sin fusionar"), prepare };
  };

  it("builds nothing when the published commit is not on main", () => {
    const { prepare, unmerged, second } = site();
    const { status, err } = prepare(unmerged, second);
    expect(status).toBe(1);
    expect(err).toContain(`${unmerged} is not on main`);
    expect(existsSync(builds)).toBe(false);
  });

  it("compares with an earlier commit of main, and says that it is a step back", () => {
    const { prepare, repo, first, second } = site();
    expect(prepare(second, first).status).toBe(0);
    const summary = readFileSync(path.join(repo, "out/summary.md"), "utf8");
    expect(summary).toContain("Es una vuelta atrás");
    expect(summary).toContain("Primera");
  });

  it("takes a candidate that is not merged yet, as a pull request has", () => {
    const { prepare, second, unmerged } = site();
    expect(prepare(second, unmerged).status).toBe(0);
  });
});

describe("the legal details", () => {
  const DETAILS = { LEGAL_NAME: "Persona Inventada", LEGAL_TAX_ID: NIF, LEGAL_ADDRESS: "Calle Falsa 1" };
  const build = (files) => {
    const dist = mkdtempSync(path.join(dir, "dist-"));
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dist, name), text);
    return dist;
  };
  const page = (text) => `<!doctype html><html lang="es"><body><p>{{LEGAL_NAME}}</p><p>${text}</p></body></html>`;

  it.each([
    ["a digit too many", "123456789Z"],
    ["a digit too few", "1234567L"],
    ["the letter of another number", "12345678A"],
    ["no letter", "12345678"],
    ["a small letter", "12345678z"],
    ["a hyphen", "12345678-Z"],
    ["a space inside", "12345678 Z"],
    ["a space before", " 12345678Z"],
    ["a space after", "12345678Z "],
    ["a line break after", "12345678Z\n"],
    ["nothing", ""],
  ])("are not filled in when the NIF has %s, and it is not shown", (_, LEGAL_TAX_ID) => {
    const dist = build({ "index.html": page("Hola") });
    // SHELLOPTS turns on `set -x`, which prints every value that bash handles.
    for (const trace of [{}, { SHELLOPTS: "xtrace" }]) {
      const { status, out, err } = release(["legal", dist], { ...DETAILS, LEGAL_TAX_ID, ...trace });
      expect(status).toBe(1);
      expect(err).toContain("SITE_LEGAL_TAX_ID is not a valid NIF");
      const printed = `${out}${err}`.replaceAll(/[0-9a-f]{40}/g, "");
      for (let i = 0; i + 4 <= LEGAL_TAX_ID.length; i++) expect(printed).not.toContain(LEGAL_TAX_ID.slice(i, i + 4));
    }
    expect(readFileSync(path.join(dist, "index.html"), "utf8")).toBe(page("Hola"));
  });

  it("go in every build it is given, without printing them", () => {
    const dists = [build({ "index.html": page("Antes") }), build({ "index.html": page("Ahora") })];
    const { status, out, err } = release(["legal", ...dists], DETAILS);
    expect({ status, out, err }).toEqual({ status: 0, out: "", err: "" });
    for (const dist of dists) expect(readFileSync(path.join(dist, "index.html"), "utf8")).toContain("<p>Persona Inventada</p>");
  });

  it.each([
    ["a detail has no value", { "index.html": page("Hola") }, { LEGAL_NAME: " " }, "index.html: {{LEGAL_NAME}}"],
    ["a page asks for a detail that does not exist", { "index.html": "<p>{{LEGAL_PHONE}}</p>" }, {}, "index.html: {{LEGAL_PHONE}}"],
    ["the place is not in a page", { "llms.txt": "{{LEGAL_NAME}}" }, {}, "llms.txt: {{LEGAL_NAME}}"],
  ])("stop the publication when %s", (_, files, env, where) => {
    const { status, err } = release(["legal", build({ "404.html": page("Hola"), ...files })], { ...DETAILS, ...env });
    expect(status).toBe(1);
    expect(err).toContain(where);
    expect(err).not.toMatch(/Calle Falsa|12345678/);
  });

  // The steps of the workflow itself, on two builds that arrive with the places empty.
  it("are in the pages that the list is made of, and a pull request makes its list without them", () => {
    const repo = mkdtempSync(path.join(dir, "repo-"));
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo, encoding: "utf8" }).trim();
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "first");
    const sha = git("rev-parse", "HEAD");
    const workflow = readFileSync(path.resolve(import.meta.dirname, "../../../.github/workflows/publish-site.yml"), "utf8");
    const steps = workflow.match(/^  list:\n([\s\S]*?)^  \w+:$/m)[1].split(/^ {6}- /m).filter((step) => step.includes("release.sh"));
    const run = (event) => {
      const temp = mkdtempSync(path.join(dir, "temp-"));
      mkdirSync(path.join(temp, "site"));
      for (const [version, files] of Object.entries({ published: { "index.html": page("Antes") }, candidate: { "index.html": page("Ahora"), "aviso.html": page("Nueva") } })) renameSync(build(files), path.join(temp, "site", version));
      const summary = path.join(temp, "shown.md");
      for (const step of steps) {
        if (event === "pull_request" && step.includes("if: github.event_name != 'pull_request'")) continue;
        const command = step.match(/^ {8}run: (?:\|\n)?([\s\S]*)/m)[1].replaceAll("apps/site/scripts/release.sh", script);
        const env = { ...process.env, PUBLISHED: sha, CANDIDATE: sha, RUNNER_TEMP: temp, GITHUB_STEP_SUMMARY: summary, ...(step.includes("secrets.") && DETAILS) };
        execFileSync("bash", ["-e", "-c", command], { cwd: repo, stdio: "pipe", env });
      }
      return readFileSync(summary, "utf8");
    };
    const [push, pull] = [run("push"), run("pull_request")];
    for (const list of [push, pull]) expect(list).toContain("Antes: Antes<br>Ahora: <b>Ahora</b>");
    expect(push).toContain("Persona Inventada");
    expect(push).not.toContain("{{LEGAL_");
    expect(pull).toContain("{{LEGAL_NAME}}");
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

  it("compares with the branch when a tag has the same short name", () => {
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo, encoding: "utf8" }).trim();
    const repo = mkdtempSync(path.join(dir, "repo-"));
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "first");
    const first = git("rev-parse", "HEAD");
    git("commit", "-q", "--allow-empty", "-m", "second");
    const second = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", second);
    git("commit", "-q", "--allow-empty", "-m", "not merged");
    git("tag", "origin/main", "HEAD");
    expect(release(["check", git("rev-parse", "HEAD")], {}, repo)).toMatchObject({ status: 1, err: expect.stringContaining("is not on main") });
    git("tag", "-f", "origin/main", first);
    expect(release(["check", second], {}, repo).status).toBe(0);
  });
});
