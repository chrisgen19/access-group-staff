import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { declaredArgs, parseDockerfile, stageChain } from "./dockerfile-parse";

const stages = parseDockerfile(readFileSync("Dockerfile", "utf8"));
const ALLOWED_ARGS = ["DATABASE_URL", "NEXT_PUBLIC_APP_URL", "COOLIFY_BUILD_SECRETS_HASH"];

// Every instruction Docker accepts. Anything else means the parser produced a phantom
// instruction, which is how a continuation trick hid a second ARG name before.
const DOCKERFILE_KEYWORDS = [
	"ADD",
	"ARG",
	"CMD",
	"COPY",
	"ENTRYPOINT",
	"ENV",
	"EXPOSE",
	"FROM",
	"HEALTHCHECK",
	"LABEL",
	"MAINTAINER",
	"RUN",
	"SHELL",
	"STOPSIGNAL",
	"USER",
	"VOLUME",
	"WORKDIR",
];

function buildScript(): string {
	const parsed: unknown = JSON.parse(readFileSync("package.json", "utf8"));
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("scripts" in parsed) ||
		typeof parsed.scripts !== "object" ||
		parsed.scripts === null ||
		!("build" in parsed.scripts) ||
		typeof parsed.scripts.build !== "string"
	) {
		throw new Error("package.json has no string scripts.build");
	}
	return parsed.scripts.build;
}

describe("Dockerfile", () => {
	test("declares only the three allowed build args", () => {
		expect(declaredArgs(stages).sort()).toEqual([...ALLOWED_ARGS].sort());
	});

	test("declares every build arg in the build stage, which never ships", () => {
		expect(declaredArgs(stages, "build").sort()).toEqual([...ALLOWED_ARGS].sort());
	});

	test("declares no ARG above the first FROM", () => {
		expect(declaredArgs(stages, "<preamble>")).toEqual([]);
	});

	test("declares no ARG in the runtime stage", () => {
		expect(declaredArgs(stages, "runtime")).toEqual([]);
	});

	test("declares no ARG in a stage the runtime image is built from", () => {
		for (const stage of stageChain(stages, "runtime")) {
			expect(declaredArgs(stages, stage.name)).toEqual([]);
		}
	});

	test("runs the build script, so the build migrates", () => {
		const runs = stages
			.filter((stage) => stage.name === "build")
			.flatMap((stage) => stage.instructions)
			.filter((instruction) => instruction.keyword === "RUN")
			.map((instruction) => instruction.value);
		expect(runs).toContain("bun run build");
	});

	test("the build script it runs actually migrates", () => {
		expect(buildScript()).toContain("prisma migrate deploy");
	});

	test("declares no ONBUILD, which would smuggle an ARG into images built from this one", () => {
		// Verified against Docker: `ONBUILD ARG FAKE_SECRET` in a stage fires when a later stage
		// is built FROM it, and the triggered RUN sees the real value. declaredArgs only reads
		// plain ARG instructions, so an ONBUILD ARG would pass every other guard here.
		const keywords = stages.flatMap((stage) => stage.instructions).map((i) => i.keyword);
		expect(keywords).not.toContain("ONBUILD");
	});

	test("contains only real Dockerfile instructions", () => {
		const keywords = [
			...new Set(stages.flatMap((stage) => stage.instructions).map((i) => i.keyword)),
		];
		expect(keywords.filter((keyword) => !DOCKERFILE_KEYWORDS.includes(keyword))).toEqual([]);
	});

	const depsCopies = stages
		.filter((stage) => stage.name === "deps")
		.flatMap((stage) => stage.instructions)
		.filter((instruction) => ["COPY", "ADD"].includes(instruction.keyword))
		.map((instruction) => instruction.value);

	test("installs dependencies from the lockfile, manifest and schema only", () => {
		// Build-context copies only. A `COPY --from=<stage>` takes nothing from the context, so
		// it cannot drag the source tree into the install layer; it is pinned separately below.
		const fromContext = depsCopies
			.filter((value) => !value.startsWith("--from="))
			.flatMap((value) => value.split(/\s+/).slice(0, -1));
		expect([...fromContext].sort()).toEqual(["bun.lock", "package.json", "prisma/schema.prisma"]);
	});

	test("takes nothing from another stage except the bun binary", () => {
		const fromStages = depsCopies.filter((value) => value.startsWith("--from="));
		expect(fromStages).toEqual(["--from=bun-bin /usr/local/bin/bun /usr/local/bin/bun"]);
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
		const keywords = stages
			.flatMap((stage) => stage.instructions)
			.map((instruction) => instruction.keyword);
		expect(keywords).not.toContain("HEALTHCHECK");
	});

	test("starts the standalone server as a non-root user on port 3000", () => {
		const runtime = stages
			.filter((stage) => stage.name === "runtime")
			.flatMap((stage) => stage.instructions);
		expect(runtime.find((instruction) => instruction.keyword === "CMD")?.value).toBe(
			'["node", "server.js"]',
		);
		expect(runtime.find((instruction) => instruction.keyword === "USER")?.value).toBe("nextjs");
		expect(
			runtime.some(
				(instruction) => instruction.keyword === "ENV" && instruction.value.includes("PORT=3000"),
			),
		).toBe(true);
	});
});
