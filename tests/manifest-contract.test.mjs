// The package manifest of the project manager agent (cinatra#6285): it reads
// the project template through the host's artifact read and asks the agent of
// the project tool for every change. It names no project tool, no tool agent
// and no task agent as a dependency, so any tool and any task agent work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const flow = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));

const TEMPLATE_TYPE_PACKAGE = "@cinatra-ai/project-template-artifacts";

test("the manifest consumes the artifact read the flow calls and no project tool's store", () => {
  assert.deepEqual(pkg.cinatra.consumes, [
    { primitive: "artifact_content_read", requirement: "required" },
  ]);
});

test("the only dependency edge is the project template item type", () => {
  assert.deepEqual(pkg.cinatra.dependencies, [
    {
      packageName: TEMPLATE_TYPE_PACKAGE,
      edgeType: "runtime",
      versionConstraint: { kind: "semver-range", range: "^0.1.0" },
      requirement: "required",
      kind: "artifact",
    },
  ]);
});

test("the flow reads the item type that the dependency edge declares", () => {
  const read = flow.$referenced_components.read_template;
  assert.equal(read.data.tool, "artifact_content_read");
  assert.equal(read.data.input.objectType, `${TEMPLATE_TYPE_PACKAGE}:project-template`);
});

test("the package ships the flow and the skill, and no template folder", () => {
  assert.deepEqual(pkg.files, ["cinatra", "skills"]);
});
