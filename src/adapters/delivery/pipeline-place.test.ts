import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createTestEnv } from "../../testing/create-test-env";
import { BunProcessRunner } from "../process/bun-process-runner";
import { ProcessPipelinePlace } from "./pipeline-place";

const home = process.cwd();
afterEach(() => process.chdir(home));

