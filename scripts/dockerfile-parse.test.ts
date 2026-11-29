import { describe, expect, test } from "vitest";
import { declaredArgs, parseDockerfile, stageChain } from "./dockerfile-parse";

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

	test("keeps a comment inside a continuation out of the instruction", () => {
		const [stage] = parseDockerfile(
			"FROM node AS deps\nCOPY package.json \\\n# note\n bun.lock ./",
		);
		expect(stage.instructions).toEqual([{ keyword: "COPY", value: "package.json bun.lock ./" }]);
	});
});

describe("declaredArgs", () => {
	test("reads every name on a multi-name ARG line, not just the first", () => {
		const stages = parseDockerfile("FROM node:24 AS build\nARG ALLOWED=x GOOGLE_CLIENT_SECRET");
		expect(declaredArgs(stages)).toEqual(["ALLOWED", "GOOGLE_CLIENT_SECRET"]);
	});

	test("strips defaults from every name", () => {
		const stages = parseDockerfile("FROM node:24 AS build\nARG A=1 B=2");
		expect(declaredArgs(stages)).toEqual(["A", "B"]);
	});

	test("reports which stage declared an ARG, so one hidden in base is visible", () => {
		const stages = parseDockerfile(
			"FROM node:24 AS base\nARG DATABASE_URL\nFROM base AS runtime\nRUN true",
		);
		expect(declaredArgs(stages, "base")).toEqual(["DATABASE_URL"]);
		expect(declaredArgs(stages, "runtime")).toEqual([]);
	});

	test("finds a name hidden behind a blank continuation line", () => {
		// Docker joins these into `ARG DATABASE_URL GOOGLE_CLIENT_SECRET`, warning only
		// "NoEmptyContinuation", and writes both values into the image history.
		const stages = parseDockerfile(
			"FROM node:24 AS build\nARG DATABASE_URL \\\n\nGOOGLE_CLIENT_SECRET",
		);
		expect(declaredArgs(stages, "build")).toEqual(["DATABASE_URL", "GOOGLE_CLIENT_SECRET"]);
	});

	test("finds a name hidden behind a commented continuation line", () => {
		const stages = parseDockerfile(
			"FROM node:24 AS build\nARG DATABASE_URL \\\n# looks harmless\nGOOGLE_CLIENT_SECRET",
		);
		expect(declaredArgs(stages, "build")).toEqual(["DATABASE_URL", "GOOGLE_CLIENT_SECRET"]);
	});

	test("finds a lowercase arg hidden behind a line continuation", () => {
		const stages = parseDockerfile("FROM node:24 AS build\narg \\\n  GOOGLE_CLIENT_SECRET");
		expect(declaredArgs(stages, "build")).toEqual(["GOOGLE_CLIENT_SECRET"]);
	});
});

describe("stageChain", () => {
	test("returns the target and every stage it builds on, nearest last", () => {
		const stages = parseDockerfile("FROM node AS base\nFROM base AS deps\nFROM deps AS build");
		expect(stageChain(stages, "build").map((stage) => stage.name)).toEqual([
			"base",
			"deps",
			"build",
		]);
	});

	test("ends the chain at an external image without throwing", () => {
		const stages = parseDockerfile("FROM node:24-bookworm-slim AS base");
		expect(stageChain(stages, "base").map((stage) => stage.name)).toEqual(["base"]);
	});

	test("resolves a stage alias whatever its case, as Docker does", () => {
		// `FROM busybox AS BASE` builds (Docker only warns StageNameCasing) and `FROM base`
		// resolves to it, so a case mismatch must not drop a stage from the chain.
		const stages = parseDockerfile("FROM node:24 AS BASE\nFROM base AS runtime");
		expect(stageChain(stages, "runtime").map((stage) => stage.name)).toEqual(["BASE", "runtime"]);
	});

	test("throws naming the target stage when it does not exist", () => {
		const stages = parseDockerfile("FROM node AS base");
		expect(() => stageChain(stages, "runtime")).toThrow("Dockerfile stage not found: runtime");
	});
});
