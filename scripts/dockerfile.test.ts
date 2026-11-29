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
