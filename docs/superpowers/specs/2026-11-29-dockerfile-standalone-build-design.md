# Design: move access-group-staff from Nixpacks to a standalone Dockerfile

Date: 2026-11-29
Branch: `feature/dockerfile-standalone-build` (off `origin/main` @ `02eb1f8`)
Worktree: `~/projects/access-group-staff.worktrees/feature-dockerfile-standalone-build`

## Intent and why

Coolify builds this app with Nixpacks. Nixpacks writes every build-time variable into
the Dockerfile it generates, as `ARG` and `ENV`. All 15 of this app's Coolify variables
are flagged build-time, so all 15 land in the shipped image's `docker history` and in
`Config.Env`, secrets included: `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_SECRET`,
`MICROSOFT_CLIENT_SECRET`, `R2_SECRET_ACCESS_KEY`, `DATABASE_URL`.

This was verified on 2026-11-29. Turning off Coolify's "Inject Build Args to Dockerfile"
and force-redeploying did not help: the setting only controls whether Coolify inserts
`ARG` lines after each `FROM` in a *user-supplied* Dockerfile. Nixpacks writes its own.
After that redeploy, all 15 names were still present, 5 history entries each. The
sibling app `linkdb`, which already builds from a Dockerfile, came back clean from the
same change.

The only fix is to stop using Nixpacks for this app.

A secondary benefit: the image drops from 2.14 GB to roughly 350 MB, based on
budgettracker going 1.51 GB to 336 MB with the same pattern.

**Exposure note.** The images exist only on the VPS, never pushed to a registry. The
values have been in those images for months. Separately, `BETTER_AUTH_SECRET` was
printed into a Claude session transcript on 2026-11-29 and should be rotated. Rotation
is out of scope for this change.

## Goals

1. No secret appears in the shipped image: not in `docker history`, not in
   `Config.Env`, not as a file under `/app`.
2. Production behaviour is unchanged. Same migrations, same start-up, same health
   check, same port.
3. A future edit cannot silently re-introduce the leak.
4. Smaller image, as a side effect rather than a target.

## Non-goals

- Rotating the exposed secrets. Separate task, separate session.
- Moving `bibletracker2026` or changing `linkdb`. Named only as precedent.
- CI building the Docker image on pull requests. Considered and dropped, see
  Approaches.
- Unticking the build-time flag on the 15 Coolify variables. Worth doing, but only
  after this change is verified in production, so that a failure has one cause.
- Any application behaviour change: no new routes, no auth changes, no schema changes.

## Anti-goals

Things that would make this a failure even if the image ships and the app runs:

- **A deploy path that can serve traffic against a half-migrated database.** See
  Decisions, migrations.
- **A Dockerfile whose `ARG` list is one careless line away from leaking again**, with
  nothing to catch it.
- **A build that only works because someone remembered to set something in the Coolify
  UI.** The repo should carry the rule.

## Constraints

These are measured facts about the live deployment, not assumptions.

1. **The health check runs inside the container** and is
   `curl -s -X 'GET' -f 'http://localhost:3000/api/health' > /dev/null || wget -q -O- '...' > /dev/null || exit 1`.
   `node:24-bookworm-slim` ships neither `curl` nor `wget`. A runtime image without at
   least one of them fails every health check, and Coolify rolls the deploy back.
   Interval 30s, timeout 5s, start period 40s, 3 retries.
2. **`/api/health` already exists** (`app/api/health/route.ts`, PR #181) and is
   deliberately shallow: it does not touch the database or auth. Its own comment says it
   answers only "is the server serving HTTP?".
3. **The container listens on port 3000** (`ports_exposes: "3000"`), on the `coolify`
   Docker network. The build container is on the same network, which is why the current
   build reaches the database.
3a. **Coolify's Dockerfile build path reaches the database too.** Measured on this same
   server, not inferred: budgettracker switched to a Dockerfile on 2026-11-28 (PRs #444,
   #445, #446) with `prisma migrate deploy` inside the build stage, and has deployed
   that way repeatedly since (deployments `ulvsem5l`, `giagwyuf`, `nipteetl`,
   `mawruv5r`, all `finished`). `linkdb` also builds from a Dockerfile on this server.
   So this is not a Nixpacks-only capability.
3b. **The running container gets its variables from Coolify's container environment**,
   not from a file baked into the image. All 15 variables are flagged `is_runtime`
   except `NIXPACKS_NODE_VERSION`, which is build-time only and becomes dead after this
   change. Removing `/app/.env` from the image therefore cannot starve the app at
   start-up.
3c. **Coolify keeps running its own health check** rather than deferring to the image:
   `custom_healthcheck_found` is `false` for this app, and budgettracker's Dockerfile
   declares no `HEALTHCHECK` while its configured check still runs. Do **not** add a
   `HEALTHCHECK` instruction; do install `curl`/`wget` (constraint 1).
4. **Coolify passes every build-time variable as `--build-arg KEY`,** all 15, whatever
   the injection setting. Only an `ARG` declared in the Dockerfile receives a value. Any
   later `RUN` in that same stage then records it in the image history.
5. **`next build` cannot run with those variables missing.** `env.ts` validates
   `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET` at import time, and `lib/auth.ts:29` evaluates
   `env.BETTER_AUTH_URL.startsWith(...)` at module load. `next build` loads every route.
   `SKIP_ENV_VALIDATION` alone is therefore not sufficient: it would turn the validation
   error into a `TypeError` on `undefined`. CI's e2e job works around this today by
   setting fake values (`.github/workflows/ci.yml`).
6. **`NEXT_PUBLIC_APP_URL` is inlined into the client bundle at build time.** It must
   carry the real production value. `CLAUDE.md` already records this for the e2e suite.
7. **The lockfile is `bun.lock`.** The install has to be bun.
8. **Prisma 7.6 with `@prisma/adapter-pg`.** Prisma 7 defaults to the query compiler, so
   no Rust query-engine binary ships. The generator writes to `app/generated/prisma`,
   which is git-ignored, so it does not exist in a fresh clone and must be generated
   during the build.
9. **Current production build command** is the `build` script, run by Nixpacks because
   Coolify has no build command set: `prisma generate && prisma migrate deploy && next build`.

## Approaches

Three were considered. All three assume the same Dockerfile shape; they differ in how
much protection ships with it.

**A. Port budgettracker's full pattern.** Dockerfile, `.dockerignore`, Vitest guard
tests, a path-filtered CI job that builds the image on pull requests, a rule file and a
deploy doc. budgettracker's equivalent was 22 files across three PRs. Rejected for the
CI image build: it roughly doubles PR time on any touched path, and in budgettracker's
history it caught nothing that the guard tests did not.

**B. Dockerfile, `.dockerignore`, guard tests, plus the `CLAUDE.md` deployment section.
No CI image build.** The `CLAUDE.md` edit is not optional and was added after review:
`CLAUDE.md:184` currently says "Self-hosted: Coolify using Nixpacks" and `:186`
justifies `output: "standalone"` as a Nixpacks requirement. Leaving those would make the
repo's own instructions wrong the moment this merges, which is anti-goal 3. Same protection
against the leak returning, without the CI cost. Image-level mistakes surface at deploy
time instead of PR time, which is acceptable here because a failed build leaves the
running container untouched. **Chosen.**

**C. Dockerfile and `.dockerignore` only.** Two files, roughly 80 lines. Rejected:
nothing then stops someone adding `ARG GOOGLE_CLIENT_SECRET` in six months, and goal 3
is the reason this work is happening at all.

Chosen by the user on 2026-11-29: **B**.

## Decisions

### Migrations stay in the build

`prisma migrate deploy` continues to run inside the image build, as part of the existing
`build` script. Decided by the user; the alternative was moving it to container start.

Reasons, strongest first:

1. **The health check cannot catch a failed start-up migration.** `/api/health` is
   liveness-only by design (constraint 2). A container whose start-up migration failed
   would still answer 200, Coolify would mark it healthy after the 40s start period, and
   the rolling update would remove the old container. The app would then serve traffic
   against a half-migrated database. With migrations in the build, a bad migration fails
   the build and the old container keeps serving.
2. **It is the current behaviour** (constraint 9), so this change does not alter the
   deploy's semantics.
3. The image and the schema version advance together, which keeps Coolify's two
   rollback images meaningful.

Accepted cost: the image build mutates the production database, so builds are not pure,
and a build is not repeatable against a different database. This is already true today.

### Exactly three `ARG`s

| `ARG` | Why it is allowed |
|---|---|
| `DATABASE_URL` | the build migrates (above) |
| `NEXT_PUBLIC_APP_URL` | inlined into the client bundle at build time (constraint 6); public by definition, it ships in JS served to every browser |
| `COOLIFY_BUILD_SECRETS_HASH` | Coolify's hash of all build-time variables, keyed with its `APP_KEY`, so not a secret |

No other `ARG` may be declared, in any stage, including before the first `FROM`.

**Silent-failure risk on the hash.** If Coolify does not pass `COOLIFY_BUILD_SECRETS_HASH`
in Dockerfile mode, the `ARG` resolves empty, the build `RUN` layer is reused from cache,
and a deploy reports success while never running `prisma migrate deploy`. The guard tests
cannot detect this, so it is covered by a post-deploy check instead (see Verification).
budgettracker relies on the same mechanism today, which is evidence it works but not
proof for this app.

`COOLIFY_BUILD_SECRETS_HASH` is declared immediately before the build `RUN` so that
changing any Coolify variable and redeploying re-runs that layer (and therefore the
migrations) instead of reusing the cache. It must come *after* the dependency stage so
the install layer stays cached. This mirrors budgettracker, where the same need came out
of review on PR #444.

`DATABASE_URL` is a secret and is deliberately on this list anyway: the build genuinely
needs it. It is declared in the build stage only, and the runtime stage is built
`FROM base`, not `FROM build`, so no build-stage layer ships. This must be verified
explicitly (see Verification).

### Placeholder `ENV`s in the build stage, not a code change

To satisfy constraint 5, the build stage hardcodes throwaway values:

```
ENV BETTER_AUTH_SECRET=build-time-placeholder-not-a-real-secret-0000 \
    BETTER_AUTH_URL=http://localhost:3000 \
    GOOGLE_CLIENT_ID=build-time-placeholder \
    GOOGLE_CLIENT_SECRET=build-time-placeholder
```

Why this rather than `SKIP_ENV_VALIDATION` plus lazy initialisation: these values are
hardcoded `ENV`, not `ARG`, so Coolify can never fill them with real values; it only
substitutes into declared `ARG`s (constraint 4). The approach needs no application code
change, which keeps a deploy-infrastructure branch free of behaviour changes
(anti-goal 3). budgettracker needed a lazy-init refactor instead only because its Gemini
client threw inside its constructor; nothing here does.

`BETTER_AUTH_SECRET` must be at least 32 characters to pass the Zod check in `env.ts`.

**Risk the builder must check:** if any page is statically prerendered and renders one
of these values into HTML, the placeholder would be baked into the output. Grep for
server-side uses of `BETTER_AUTH_URL` outside request handlers before accepting the
build; `NEXT_PUBLIC_APP_URL` is safe because it receives the real value.

At runtime these placeholders are absent: the runtime stage does not inherit them, and
`env.ts` validates again when the server starts, against Coolify's real runtime
variables.

### Base images

- Dependencies and build: an `oven/bun` Debian-based image.
- Runtime: `node:24-bookworm-slim`.

The install must be bun (constraint 7), but `.next/standalone/server.js` is a Node
artifact and Prisma's adapter path is exercised on Node, so the runtime stays Node, as
it is today under Nixpacks (`NIXPACKS_NODE_VERSION=22`; this change moves it to 24).
Debian rather than Alpine, so nothing moves from glibc to musl as part of a deploy
change.

**The exact bun tag is not settled.** `oven/bun:1-slim` is widely used but the official
Docker Hub page documents the variants (`debian`, `slim`, `alpine`, `distroless`)
without stating the version-plus-variant naming scheme. The builder must confirm the tag
resolves (`docker manifest inspect`) before using it, and fall back to `oven/bun:1` if
not. Pin to a major, not `latest`.

### Runtime image contents

- `curl` and `wget` via apt, for the health check (constraint 1). Without this the
  deploy rolls back.
- `openssl` and `ca-certificates`. Cheap insurance: Prisma 7's query compiler should
  remove the libssl dependency (constraint 8), but this is not confirmed in Prisma's
  docs for a standalone Docker build, and outbound TLS to Google, Microsoft, Resend and
  R2 needs CA certificates regardless.
- Non-root user `nextjs` (uid 1001, group `nodejs` gid 1001), owning `.next/cache`
  because `next/image` writes there.
- Copied from the build stage: `.next/standalone`, `.next/static`, `public`. Nothing
  else.
- `ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000`, `EXPOSE 3000`,
  `CMD ["node", "server.js"]`.

### Layer order

`COPY` only `package.json`, `bun.lock` and `prisma/schema.prisma` into the dependency
stage, then install, then `COPY . .` in the build stage. A `COPY . .` before the install
would reinstall every dependency on every deploy.

Pass `--ignore-scripts` to the dependency install and let the `build` script's own
`prisma generate` do the work in the build stage. `PRISMA_SKIP_POSTINSTALL_GENERATE`, which
this design first specified, suppresses only `@prisma/client`'s own postinstall, not this
repo's root `postinstall` script, so it does not have the intended effect. The
generator output path (`app/generated/prisma`) is inside the source tree, so generating
in the dependency stage would be overwritten or stale after `COPY . .`.

### `.dockerignore`

Must exclude `node_modules` at any depth, `.next`, `.git`, `test-results`,
`playwright-report`, `.playwright-mcp`, and `.env` / `.env.*` with `!.env.example` added
back. The `.env` exclusion matters specifically: Next's standalone step copies `.env`
and `.env.production` into `.next/standalone`, and Coolify writes the app's runtime
variables into `.env` in the build directory. Without this rule an env file ships at
`/app/.env` and goal 1 fails even with a correct `ARG` list. This was a real finding on
budgettracker, caught in review rather than by design.

### Guard tests

A Vitest file co-located per the repo's convention, parsing the Dockerfile and pinning:

| Pins | Catches |
|---|---|
| exactly the three allowed `ARG`s, all in the build stage | a fourth `ARG` pulling a secret into a shipped layer |
| the build runs the `build` script | a plain `next build` that skips migrations |
| the dependency stage copies only `package.json`, `bun.lock`, `prisma/schema.prisma` | `COPY . .` / `ADD . .` before the install, bringing back the full reinstall |
| the runtime stage is not `FROM build` | build-stage layers, and `DATABASE_URL`, shipping |
| `.dockerignore` excludes `.env` and `.env.*` | an env file at `/app/.env` |
| the runtime stage installs curl or wget | every deploy rolling back on a failed health check |

The `ARG` check and the install-sources check must both be **allowlists**, not
blocklists. budgettracker's first version blocked one spelling of `COPY . .` and a
review found three spellings that got past it.

The parser must: join `\` line continuations, upper-case keywords so a lowercase `arg`
cannot slip past, skip `FROM --platform=...` flags, and treat lines above the first
`FROM` as their own stage so a global `ARG` is caught.

## Where this work stops

**At a green pull request.** The builder writes the branch, runs lint and the unit
tests, performs the local image verification above, opens the PR, and stops there. None
of the Coolify steps below are in scope, and none are to be performed without a fresh,
explicit instruction from the user. Decided by the user on 2026-11-29.

This means the branch can merge while production still builds with Nixpacks and still
leaks. That is expected and is not a failure of this change; see the warning at the end
of the next section.

## Coolify changes (outside the repo, NOT in scope)

Recorded here so whoever does them has the list. Each needs explicit approval before
anyone touches production:

1. Switch Build Pack from Nixpacks to Dockerfile. `dockerfile_location` is already
   `/Dockerfile`.
2. Leave "Inject Build Args to Dockerfile" **off**. It was turned off on 2026-11-29.
3. `NIXPACKS_NODE_VERSION` becomes dead and can be deleted afterwards.
4. Deploy.

If the Build Pack is left on Nixpacks after this branch merges, the app keeps building
and keeps leaking, silently. Nothing in the repo can detect that, which is why it is
called out here.

## Verification

Before the production deploy:

1. `bun run lint` and `bun run test:unit`, including the new guard tests.
2. A local `docker build` against a throwaway local Postgres, passing the three build
   args, with placeholder-safe values. This is what proves `next build` survives the
   placeholder `ENV`s.

   **Where this runs:** on this Mac. There is no Docker daemon up, but `docker` and
   `colima` are both installed, so the builder starts colima and a scratch Postgres
   container for the build's `migrate deploy`, and tears both down afterwards. The
   production database is never used for this. Decided by the user on 2026-11-29; the
   alternatives (build on the VPS, or verify only after deploying) were rejected to keep
   a hand-built image and a scratch database off the production host.
3. On the resulting local image, the same checks used on budgettracker and reported by
   name only, never by value:
   - `docker history --no-trunc` contains none of the 15 variable names, and no `ARG`
     line for anything outside the allowed three;
   - `Config.Env` contains only `PATH`, `NODE_VERSION`, `YARN_VERSION`,
     `NEXT_TELEMETRY_DISABLED`, `NODE_ENV`, `HOSTNAME`, `PORT`. `NODE_VERSION` and
     `YARN_VERSION` are inherited from `node:24-bookworm-slim`, not set here. Read the
     names out of `docker inspect` rather than printing the whole array, so a leaked
     value is never echoed by the check that is looking for it;
   - no `.env` file under `/app`, only `.env.example` if anything;
   - `curl` or `wget` is present and `/api/health` returns 200 from inside the container.
4. Image size, expected around 350 MB against today's 2.14 GB.

After the production deploy: the same three image checks against the real image, plus
confirming the old image is removed and the app is `running:healthy`.

Also after the first Dockerfile deploy, and only then: **confirm the migrations actually
ran**, by checking the deployment log for the `prisma migrate deploy` output rather than
assuming the layer executed. This is the check for the silent-cache failure described
under Decisions. If the log shows the build `RUN` layer was reused from cache, the
`COOLIFY_BUILD_SECRETS_HASH` mechanism is not working on this app and needs a different
cache-busting input before the next schema change ships.

### Deps stage installs dev dependencies

Not optional: `prisma.config.ts` imports `dotenv` (a devDependency) and the `build`
script shells out to the Prisma CLI. Do not pass `--production` to the install.

### If the deploy fails

The old container keeps serving if the build fails, so a failed build is not an outage.
If the build succeeds but the new container is unhealthy, Coolify keeps the old
container and the deploy is marked failed. Recovery, in order of preference: fix
forward; roll back to one of Coolify's retained images; switch the Build Pack back to
Nixpacks, which works as long as this branch's changes are additive (they are: the repo
has no `nixpacks.toml`, so Nixpacks auto-detection is unaffected by adding a
`Dockerfile`, though Coolify would need the Build Pack switched back by hand).

## Left to the builder

- Standing up and tearing down colima and the scratch Postgres for the local build.
- The exact `oven/bun` tag, after confirming it resolves.
- Whether `openssl` turns out to be needed; keep it unless it causes a problem.
- Exact test file name and location, following the repo's existing Vitest layout.
- Whether apt layers are merged or separate.
- Commit granularity, provided the branch is `feature/dockerfile-standalone-build` and
  commits follow Conventional Commits.
- Whether to delete `NIXPACKS_NODE_VERSION` in the same pass or after the deploy.
