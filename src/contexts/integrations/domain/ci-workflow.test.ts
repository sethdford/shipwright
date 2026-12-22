import { describe, expect, test } from "bun:test";
import { parse } from "yaml";
import { parsePipelineArgs } from "../../delivery";
import { generatePipelineWorkflowYaml } from "./ci-workflow";

const shipped = await Bun.file(
  new URL("../../../../templates/ci/pipeline.yml", import.meta.url),
).text();
const TEMPLATE = JSON.stringify({
  name: "fast",
  stages: [
    { id: "build", enabled: true },
    { id: "test", enabled: true },
    { id: "deploy", enabled: false },
  ],
});

interface Workflow {
  readonly on: { readonly issues: { readonly types: readonly string[] } };
  readonly jobs: {
    readonly pipeline: { readonly steps: readonly { readonly name?: string; run?: string }[] };
  };
}

describe("the generated workflow", () => {
  const made = generatePipelineWorkflowYaml(TEMPLATE, {
    workflowName: "shipwright-ci",
    version: "18.0.0",
    template: shipped,
  });
  const workflow = parse(made?.yaml ?? "") as Workflow;
  const { steps } = workflow.jobs.pipeline;

  test("starts one pipeline, with arguments that `shipwright pipeline` accepts", () => {
    const run = steps.find((step) => step.name === "Run the pipeline")?.run ?? "";
    const words = run.replaceAll('"', "").replace("$ISSUE_NUMBER", "7").trim().split(" ");
    expect(words[0]).toEndWith("/scripts/sw");
    expect(words[1]).toBe("pipeline");
    const parsed = parsePipelineArgs(words.slice(2));
    expect(parsed.ok && parsed.value).toMatchObject({
      kind: "start",
      options: { issueNumber: "7", pipelineName: "fast" },
    });
  });

  test("names its stages and installs the version that wrote it", () => {
    expect(made?.stageCount).toBe(2);
    expect(made?.yaml).toContain("# Stages: build, test\n");
    expect(made?.yaml).toContain("--branch v18.0.0 ");
    expect(workflow.on.issues.types).toEqual(["labeled"]);
  });

  test("puts no expression into a shell script", () => {
    for (const step of steps) expect(step.run ?? "").not.toContain("${{");
  });

  test.each(["{}", "no json", '{"name":"x; rm -rf /","stages":[{"id":"build","enabled":true}]}'])(
    "refuses %s",
    (config) => {
      expect(
        generatePipelineWorkflowYaml(config, {
          workflowName: "ci",
          version: "1.0.0",
          template: shipped,
        }),
      ).toBeNull();
    },
  );
});
