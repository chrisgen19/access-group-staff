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

	test("throws naming the target stage when it does not exist", () => {
		const stages = parseDockerfile("FROM node AS base");
		expect(() => stageChain(stages, "runtime")).toThrow("Dockerfile stage not found: runtime");
	});
});
