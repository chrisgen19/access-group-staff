# Dockerfile Standalone Build Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace this app's Nixpacks build with a multi-stage Dockerfile that ships a `standalone` Next.js server and records no secret in the image.

**Architecture:** Four stages (plus a one-line stage that only carries the bun binary). `base` (Node runtime deps) → `deps` (bun install from the lockfile only) → `build` (migrate, then `next build`) → `runtime` built `FROM base`, copying only `.next/standalone`, `.next/static` and `public`. Exactly three `ARG`s are permitted; everything else the build needs is a hardcoded placeholder `ENV` that Coolify cannot fill. A Vitest suite parses the Dockerfile and fails if any of those rules is broken.

**Tech Stack:** Docker (multi-stage, BuildKit), bun 1.x for install/build, Node 24 at runtime, Next.js 16.2.12 `output: "standalone"`, Prisma 7.6 with `@prisma/adapter-pg`, Vitest for the guard tests, colima for local verification.

**Spec:** `docs/superpowers/specs/2026-11-29-dockerfile-standalone-build-design.md`

## Global Constraints

- Branch is `feature/dockerfile-standalone-build`, in the worktree `/Users/chrisgen19/projects/access-group-staff.worktrees/feature-dockerfile-standalone-build`. Never commit on `main`.
- Work stops at a green PR. Do not switch the Coolify Build Pack, deploy, or touch the production database or VPS.
- The only permitted `ARG`s, anywhere in the Dockerfile including above the first `FROM`: `DATABASE_URL`, `NEXT_PUBLIC_APP_URL`, `COOLIFY_BUILD_SECRETS_HASH`.
- The runtime stage must contain `curl` or `wget`, and must **not** declare `HEALTHCHECK`.
- Build stage placeholder values: `BETTER_AUTH_SECRET` (>= 32 chars), `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Hardcoded `ENV`, never `ARG`.
- Install must be bun from `bun.lock`, with dev dependencies (`prisma.config.ts` imports `dotenv`). Pass `--ignore-scripts` to the install: `PRISMA_SKIP_POSTINSTALL_GENERATE` does not suppress this repo's root `postinstall`.
- Report secret presence by **name and count only**. Never print a value, in a log, a commit, or a PR body.
- Style: tabs, 100-column lines (Biome). Vitest with `globals: false`, so import `describe`, `test`, `expect` explicitly; use `test`, not `it`.
- Commits follow Conventional Commits. No em dashes or en dashes in any text written.

## Review Focus

Failure modes the spec implies that a naive guard test would miss. Each has a test in the task that owns it.

- A lowercase `arg database_url`, or `ARG FOO=bar` with a default, slipping past an allowlist that matches on exact uppercase text (Task 2, Task 3).
- A global `ARG` above the first `FROM`, which Docker applies to every stage (Task 2, Task 3).
- An `ARG` added to the runtime stage, where it would ship (Task 3).
- A `COPY` split across `\` line continuations, hiding a fourth source from the install-sources allowlist (Task 2, Task 3).
- `.dockerignore` excluding `.env` and then un-excluding it with a later `!.env` rule (Task 1).

---

### Task 1: `.dockerignore` and its guard test

**Files:**
- Create: `.dockerignore`
- Create: `scripts/dockerignore.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: nothing other tasks import. Task 3's build depends on this file existing.

- [ ] **Step 1: Write the failing test** in `scripts/dockerignore.test.ts`

```ts
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const rules = readFileSync(".dockerignore", "utf8")
	.split("\n")
	.map((line) => line.trim())
	.filter((line) => line.length > 0 && !line.startsWith("#"));

describe(".dockerignore", () => {
	test("keeps env files out of the build context", () => {
		expect(rules).toContain(".env");
		expect(rules).toContain(".env.*");
	});

	test("re-includes only .env.example, never .env itself", () => {
		const negations = rules.filter((rule) => rule.startsWith("!"));
		expect(negations).toContain("!.env.example");
		expect(negations).not.toContain("!.env");
		expect(negations.filter((rule) => rule.startsWith("!.env"))).toEqual(["!.env.example"]);
	});

	test("excludes node_modules at any depth", () => {
		expect(rules).toContain("**/node_modules");
	});

	test("excludes build and test output", () => {
		for (const rule of [".next", ".git", "test-results", "playwright-report", ".playwright-mcp"]) {
			expect(rules).toContain(rule);
		}
	});
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `bunx vitest run scripts/dockerignore.test.ts`
Expected: FAIL, `ENOENT: no such file or directory, open '.dockerignore'`

- [ ] **Step 3: Write `.dockerignore`**

Contains the rules the tests assert, plus `prisma/*.db` and `*.md` with `!README.md`. Order matters: `!.env.example` must come after `.env.*`.

- [ ] **Step 4: Run it to verify it passes**

Run: `bunx vitest run scripts/dockerignore.test.ts`
Expected: PASS, 4 tests

- [ ] **Step 5: Commit**

```bash
git add .dockerignore scripts/dockerignore.test.ts
git commit -m "build(docker): add .dockerignore keeping env files out of the build context"
```

---

### Task 2: Dockerfile parser

A parser with its own tests, written against fixture strings so it is provable before any Dockerfile exists. Task 3's guards are only as good as this.

**Files:**
- Create: `scripts/dockerfile-parse.ts`
- Create: `scripts/dockerfile-parse.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces, both named exports:
  - `parseDockerfile(text: string): DockerStage[]`
  - `stageChain(stages: DockerStage[], target: string): DockerStage[]`
  - `type DockerInstruction = { keyword: string; value: string }` (keyword always upper-case)
  - `type DockerStage = { name: string; from: string | null; instructions: DockerInstruction[] }`

  `parseDockerfile` joins `\` continuations into one instruction, upper-cases keywords, strips `FROM --flag=value` flags before reading the image and `AS` alias, and returns instructions appearing above the first `FROM` as a stage named `<preamble>` with `from: null`. A stage with no `AS` alias is named by its index, `<stage-0>`, `<stage-1>`.

  `stageChain` returns the target stage and every stage it is built `FROM`, nearest last. A `FROM` naming something that is not a stage is an external image, so the chain ends there; only a missing *target* throws `Error("Dockerfile stage not found: <name>")`. Stage names resolve case-insensitively, as Docker resolves them. (Superseded the `:`/`/` heuristic this plan first proposed, which contradicted its own ancestry fixture.)

- [ ] **Step 1: Write the failing tests** in `scripts/dockerfile-parse.test.ts`

```ts
import { describe, expect, test } from "vitest";
import { parseDockerfile, stageChain } from "./dockerfile-parse";

describe("parseDockerfile", () => {
	test("joins line continuations into a single instruction", () => {
		const [stage] = parseDockerfile("FROM node AS base\nCOPY package.json \\\n  bun.lock ./");
		expect(stage.instructions).toEqual([{ keyword: "COPY", value: "package.json bun.lock ./" }]);
	});

	test("upper-cases keywords so a lowercase arg is still found", () => {
		const [stage] = parseDockerfile("FROM node AS base\narg DATABASE_URL");
		expect(stage.instructions).toEqual([{ keyword: "ARG", value: "DATABASE_URL" }]);
	});

	test("ignores FROM flags when reading the image and alias", () => {
		const [stage] = parseDockerfile("FROM --platform=$BUILDPLATFORM node:24 AS base");
		expect(stage.name).toBe("base");
		expect(stage.from).toBe("node:24");
	});

	test("puts instructions above the first FROM in a preamble stage", () => {
		const [preamble] = parseDockerfile("ARG SNEAKY\nFROM node AS base");
		expect(preamble.name).toBe("<preamble>");
		expect(preamble.from).toBeNull();
		expect(preamble.instructions).toEqual([{ keyword: "ARG", value: "SNEAKY" }]);
	});

	test("names an unaliased stage by its index", () => {
		expect(parseDockerfile("FROM node")[0].name).toBe("<stage-0>");
	});

	test("drops comments and blank lines", () => {
		const [stage] = parseDockerfile("FROM node AS base\n# ARG DATABASE_URL\n\nRUN true");
		expect(stage.instructions).toEqual([{ keyword: "RUN", value: "true" }]);
	});
});

describe("stageChain", () => {
	test("returns the target and every stage it builds on, nearest last", () => {
		const stages = parseDockerfile("FROM node AS base\nFROM base AS deps\nFROM deps AS build");
		expect(stageChain(stages, "build").map((stage) => stage.name)).toEqual(["base", "deps", "build"]);
	});

	test("throws naming the target stage when it does not exist", () => {
		const stages = parseDockerfile("FROM node AS base");
		expect(() => stageChain(stages, "runtime")).toThrow("Dockerfile stage not found: runtime");
	});
});
```

Note on the last two tests, which look contradictory and are not. `FROM node:24` and `FROM gone` both name something that is not a stage, but only the second is an error. Distinguish them mechanically: a `FROM` value containing `:` or `/` is an external image reference, so the chain ends there; a bare name matching no stage is a typo and throws. Add this third case to the suite:

```ts
	test("ends the chain at an external image without throwing", () => {
		const stages = parseDockerfile("FROM node:24-bookworm-slim AS base");
		expect(stageChain(stages, "base").map((stage) => stage.name)).toEqual(["base"]);
	});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `bunx vitest run scripts/dockerfile-parse.test.ts`
Expected: FAIL, cannot resolve `./dockerfile-parse`

- [ ] **Step 3: Implement `parseDockerfile` and `stageChain` in `scripts/dockerfile-parse.ts`**

Signatures and behaviour as in Interfaces above.

- [ ] **Step 4: Run them to verify they pass**

Run: `bunx vitest run scripts/dockerfile-parse.test.ts`
Expected: PASS, 9 tests

- [ ] **Step 5: Commit**

```bash
git add scripts/dockerfile-parse.ts scripts/dockerfile-parse.test.ts
git commit -m "test(docker): add a Dockerfile parser for the build guards"
```

---

### Task 3: The Dockerfile and its guards

**Files:**
- Create: `Dockerfile`
- Create: `scripts/dockerfile.test.ts`

**Interfaces:**
- Consumes: `parseDockerfile`, `stageChain` from `scripts/dockerfile-parse.ts` (Task 2).
- Produces: a Dockerfile with stages named exactly `base`, `deps`, `build`, `runtime`. Task 4 builds it.

- [ ] **Step 1: Write the failing tests** in `scripts/dockerfile.test.ts`

```ts
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseDockerfile, stageChain } from "./dockerfile-parse";

const stages = parseDockerfile(readFileSync("Dockerfile", "utf8"));
const ALLOWED_ARGS = ["DATABASE_URL", "NEXT_PUBLIC_APP_URL", "COOLIFY_BUILD_SECRETS_HASH"];
const argNames = (stageName: string) =>
	stages
		.filter((stage) => stage.name === stageName)
		.flatMap((stage) => stage.instructions)
		.filter((instruction) => instruction.keyword === "ARG")
		.map((instruction) => instruction.value.split("=")[0].trim());

describe("Dockerfile", () => {
	test("declares only the three allowed build args", () => {
		const declared = stages
			.flatMap((stage) => stage.instructions)
			.filter((instruction) => instruction.keyword === "ARG")
			.map((instruction) => instruction.value.split("=")[0].trim());
		expect([...declared].sort()).toEqual([...ALLOWED_ARGS].sort());
	});

	test("declares no ARG above the first FROM", () => {
		expect(argNames("<preamble>")).toEqual([]);
	});

	test("declares no ARG in the runtime stage", () => {
		expect(argNames("runtime")).toEqual([]);
	});

	test("runs the build script, so the build migrates", () => {
		const runs = stages
			.filter((stage) => stage.name === "build")
			.flatMap((stage) => stage.instructions)
			.filter((instruction) => instruction.keyword === "RUN")
			.map((instruction) => instruction.value);
		expect(runs).toContain("bun run build");
	});

	test("installs dependencies from the lockfile, manifest and schema only", () => {
		const copied = stages
			.filter((stage) => stage.name === "deps")
			.flatMap((stage) => stage.instructions)
			.filter((instruction) => ["COPY", "ADD"].includes(instruction.keyword))
			.flatMap((instruction) => instruction.value.split(/\s+/).slice(0, -1));
		expect([...copied].sort()).toEqual(["bun.lock", "package.json", "prisma/schema.prisma"]);
	});

	test("builds the runtime stage from base, never from build", () => {
		expect(stageChain(stages, "runtime").map((stage) => stage.name)).toEqual(["base", "runtime"]);
	});

	test("gives the runtime stage curl or wget for the Coolify health check", () => {
		const installs = stageChain(stages, "runtime")
			.flatMap((stage) => stage.instructions)
			.filter((instruction) => instruction.keyword === "RUN")
			.map((instruction) => instruction.value)
			.join(" ");
		expect(installs).toMatch(/\b(curl|wget)\b/);
	});

	test("declares no HEALTHCHECK, because Coolify runs its own", () => {
		const keywords = stages.flatMap((stage) => stage.instructions).map((i) => i.keyword);
		expect(keywords).not.toContain("HEALTHCHECK");
	});

	test("starts the standalone server as a non-root user on port 3000", () => {
		const runtime = stages.filter((stage) => stage.name === "runtime").flatMap((s) => s.instructions);
		expect(runtime.find((i) => i.keyword === "CMD")?.value).toBe('["node", "server.js"]');
		expect(runtime.find((i) => i.keyword === "USER")?.value).toBe("nextjs");
		expect(runtime.some((i) => i.keyword === "ENV" && i.value.includes("PORT=3000"))).toBe(true);
	});
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `bunx vitest run scripts/dockerfile.test.ts`
Expected: FAIL, `ENOENT: ... open 'Dockerfile'`

- [ ] **Step 3: Confirm the bun base image tag resolves**

Run: `docker manifest inspect oven/bun:1-slim` (needs Task 4's colima started first, so run `colima start` now if it is not up).
Expected: a manifest. If it errors, fall back to `oven/bun:1` and use that in Step 4.

- [ ] **Step 4: Write the `Dockerfile`**

Four stages, in this order, with a comment block at the top stating the `ARG` rule and why the runtime stage is `FROM base`:

- `base`: `node:24-bookworm-slim`, `apt-get install` `openssl` and `ca-certificates`, `ENV NEXT_TELEMETRY_DISABLED=1`, `WORKDIR /app`.
- `deps`: `FROM base` (real Node), with the bun binary copied in from a pinned `oven/bun:<version>-slim` stage. `WORKDIR /app`, `COPY package.json bun.lock ./`, `COPY prisma/schema.prisma ./prisma/schema.prisma`, `RUN bun install --frozen-lockfile --ignore-scripts`. Do not pass `--production`. Two corrections made during execution: `PRISMA_SKIP_POSTINSTALL_GENERATE` does not suppress this repo's root `postinstall`, so `--ignore-scripts` is what stops `prisma generate` running here without `prisma.config.ts`; and running this stage on `oven/bun` would build under Bun's Node shim (`node` there is a symlink to bun) while production serves on Node 24.
- `build`: `FROM deps`. `ARG DATABASE_URL`, `ARG NEXT_PUBLIC_APP_URL`, then the four placeholder `ENV`s, then `COPY . .`, then `ARG COOLIFY_BUILD_SECRETS_HASH` immediately before `RUN bun run build`. `NEXT_PUBLIC_APP_URL` must also be exported as an `ENV` from its `ARG` so `next build` sees it.
- `runtime`: `FROM base`. `apt-get install` `curl` and `wget`; `groupadd -g 1001 nodejs` and `useradd -u 1001 -g nodejs -M nextjs`; `COPY --from=build --chown=nextjs:nodejs` of `/app/.next/standalone ./`, `/app/.next/static ./.next/static`, `/app/public ./public`; `RUN mkdir -p .next/cache && chown nextjs:nodejs .next/cache`; `USER nextjs`; `ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000`; `EXPOSE 3000`; `CMD ["node", "server.js"]`.

Placeholder values, exactly:

```
ENV BETTER_AUTH_SECRET=build-time-placeholder-not-a-real-secret-0000 \
    BETTER_AUTH_URL=http://localhost:3000 \
    GOOGLE_CLIENT_ID=build-time-placeholder \
    GOOGLE_CLIENT_SECRET=build-time-placeholder
```

- [ ] **Step 5: Run the guards to verify they pass**

Run: `bunx vitest run scripts/dockerfile.test.ts`
Expected: PASS, 9 tests

- [ ] **Step 6: Check no prerendered page bakes in a placeholder**

Run: `grep -rn "BETTER_AUTH_URL" app components lib --include='*.ts' --include='*.tsx'`
Expected: every hit is inside a request handler, a Server Action, or `lib/auth.ts`. A hit in a statically rendered page body means that page would ship `http://localhost:3000`; stop and report it rather than working around it.

- [ ] **Step 7: Commit**

```bash
git add Dockerfile scripts/dockerfile.test.ts
git commit -m "build(docker): build production from a multi-stage standalone Dockerfile"
```

---

### Task 4: Verify the built image locally

Not TDD. The deliverable is evidence, recorded in the PR body.

**Files:** none changed.

**Interfaces:**
- Consumes: the `Dockerfile` (Task 3) and `.dockerignore` (Task 1).
- Produces: the leak-check results Task 5 pastes into the PR.

- [ ] **Step 1: Start colima and a scratch Postgres**

```bash
colima start --cpu 4 --memory 8 --disk 30
docker run -d --name agstaff-scratch-pg -p 55432:5432 \
  -e POSTGRES_PASSWORD=scratch -e POSTGRES_DB=agstaff postgres:16
```

Expected: `docker info` reports a server version, and `docker logs agstaff-scratch-pg` ends with "database system is ready to accept connections".

- [ ] **Step 2: Build the image**

```bash
docker build \
  --add-host=scratchdb:host-gateway \
  --build-arg DATABASE_URL="postgresql://postgres:scratch@scratchdb:55432/agstaff" \
  --build-arg NEXT_PUBLIC_APP_URL="https://access.cgdev.site" \
  --build-arg COOLIFY_BUILD_SECRETS_HASH="local-verification" \
  -t access-group-staff:local .
```

Expected: build succeeds, including `prisma migrate deploy` applying all 13 migrations and `next build` completing. If the database is unreachable, retry with `--network=host` and host `127.0.0.1` instead of the `--add-host` line.

This step is the proof that the placeholder `ENV`s let `next build` run. If it fails inside `next build` on a missing env value, that is the spec's known risk: report which module threw, do not add an `ARG`.

- [ ] **Step 3: Check the image for secrets, by name and count only**

```bash
docker history --no-trunc --format '{{.CreatedBy}}' access-group-staff:local > /tmp/agstaff-history.txt
for name in DATABASE_URL BETTER_AUTH_SECRET BETTER_AUTH_URL GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET \
  MICROSOFT_CLIENT_ID MICROSOFT_CLIENT_SECRET MICROSOFT_TENANT_ID RESEND_API_KEY \
  CLOUDFLARE_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_NAME R2_PUBLIC_URL; do
  printf '%s %s\n' "$name" "$(grep -c "$name" /tmp/agstaff-history.txt)"
done
docker inspect --format '{{range .Config.Env}}{{println (index (split . "=") 0)}}{{end}}' access-group-staff:local
docker run --rm --entrypoint sh access-group-staff:local -c 'ls -a /app | grep -i "^\.env" || echo NO_ENV_FILE'
docker run --rm --entrypoint sh access-group-staff:local -c 'command -v curl; command -v wget'
docker images access-group-staff:local --format '{{.Size}}'
```

Expected: every name counts 0; `Config.Env` holds only `PATH`, `NODE_VERSION`, `NEXT_TELEMETRY_DISABLED`, `NODE_ENV`, `HOSTNAME`, `PORT`; `NO_ENV_FILE`; at least one of curl/wget present; size near 350 MB against today's 2.14 GB.

Any non-zero count is a stop: report the name and the stage, never the value.

- [ ] **Step 4: Check the container serves the health check**

```bash
docker run -d --name agstaff-local -p 3900:3000 \
  -e DATABASE_URL="postgresql://postgres:scratch@scratchdb:55432/agstaff" \
  --add-host=scratchdb:host-gateway \
  -e BETTER_AUTH_SECRET="local-verification-secret-at-least-32-chars" \
  -e BETTER_AUTH_URL="http://localhost:3900" \
  -e NEXT_PUBLIC_APP_URL="http://localhost:3900" \
  -e GOOGLE_CLIENT_ID="local" -e GOOGLE_CLIENT_SECRET="local" \
  access-group-staff:local
sleep 10
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3900/api/health
```

Expected: `200`. A non-200, or a container that exited, means `env.ts` rejected something at start-up; report the container log.

- [ ] **Step 5: Tear down**

```bash
docker rm -f agstaff-local agstaff-scratch-pg
colima stop
```

Expected: no `agstaff-*` containers remain. Keep the `access-group-staff:local` image until the PR is open, in case a number needs rechecking.

---

### Task 5: Correct the repo's deployment instructions, then open the PR

**Files:**
- Modify: `CLAUDE.md:181-190` (the Deployment section)

**Interfaces:**
- Consumes: Task 4's results.
- Produces: the PR.

- [ ] **Step 1: Update the Deployment section of `CLAUDE.md`**

Change "**Self-hosted:** Coolify using Nixpacks" to say Coolify builds from the repo's `Dockerfile`, and change the line that calls `output: "standalone"` a Nixpacks requirement to say the Dockerfile's runtime stage copies `.next/standalone`. Add one line: the Dockerfile may declare only `DATABASE_URL`, `NEXT_PUBLIC_APP_URL` and `COOLIFY_BUILD_SECRETS_HASH` as `ARG`s, because Coolify passes every build-time variable as `--build-arg`, and `scripts/dockerfile.test.ts` enforces it.

- [ ] **Step 2: Run the full check**

Run: `bun run lint && bun run test:unit`
Expected: both pass, including the three new test files.

- [ ] **Step 3: Commit and push**

```bash
git add CLAUDE.md docs/superpowers
git commit -m "docs(deploy): record that production builds from the Dockerfile"
git push -u origin feature/dockerfile-standalone-build
```

- [ ] **Step 4: Open the PR**

Body covers: why (Nixpacks bakes all 15 build-time variables into the image), the three-`ARG` rule, the placeholder `ENV` approach, migrate-at-build kept deliberately and why the shallow health check makes start-up migrations unsafe, and Task 4's verification numbers by name and count only.

The PR body must state, under its own heading, that **merging changes nothing in production until someone switches the Coolify Build Pack from Nixpacks to Dockerfile**, and that the first deploy afterwards needs the deploy log checked for `prisma migrate deploy` actually running rather than a cached layer.

- [ ] **Step 5: Stop**

Report the PR URL and the verification numbers. Do not switch the Build Pack, deploy, or delete any image on the VPS.
