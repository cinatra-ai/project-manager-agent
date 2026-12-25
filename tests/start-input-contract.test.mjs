import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const flow = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));
const start = flow.$referenced_components[flow.start_node.$component_ref];
const hasDefault = (input) => Object.hasOwn(input, "default");
const inputOf = (title) => flow.inputs.find((item) => item.title === title);

// The install rule reads Flow defaults and the StartNode's required/hidden lists.
// Keep this package's declarations ready for that rule without importing the host.
function unresolvedVisibleInputs(candidate) {
  const node = candidate.$referenced_components[candidate.start_node.$component_ref];
  const { required = [], hidden = [] } = node.metadata?.cinatra ?? {};
  return candidate.inputs
    .filter((input) => !hidden.includes(input.title)
      && !required.includes(input.title) && !hasDefault(input))
    .map((input) => input.title);
}

test("the flow takes the project, its template, the dates and the tool agent", () => {
  assert.deepEqual(
    flow.inputs.map((input) => input.title),
    ["project_ref", "template_artifact_id", "anchor_date", "as_of", "tool_agent", "assignees", "move_request", "request_round", "cinatra_run_id"],
  );
});

test("every visible start input has a default or a required declaration", () => {
  assert.deepEqual(unresolvedVisibleInputs(flow), []);
  for (const input of flow.inputs) {
    const entry = start.inputs.find((item) => item.title === input.title);
    assert.ok(entry, `${input.title} reaches the start node`);
    assert.equal(entry.type, input.type);
    assert.equal(hasDefault(entry), hasDefault(input), `${input.title} default presence agrees`);
    assert.deepEqual(entry.default, input.default, `${input.title} default value agrees`);
    assert.equal(entry.description, input.description, `${input.title} setup explanation agrees`);
  }
});

test("as_of is an explicit required date with no implicit runtime date", () => {
  assert.ok(start.metadata.cinatra.required.includes("as_of"));
  const input = inputOf("as_of");
  assert.equal(hasDefault(input), false);
  assert.match(input.description, /YYYY-MM-DD/);
  assert.match(input.description, /date.*ready/i);
  const missing = structuredClone(flow);
  missing.$referenced_components.start.metadata.cinatra.required =
    start.metadata.cinatra.required.filter((title) => title !== "as_of");
  assert.ok(unresolvedVisibleInputs(missing).includes("as_of"));
});

test("the project, the template, the anchor date and the tool agent stay required without defaults", () => {
  for (const title of ["project_ref", "template_artifact_id", "anchor_date", "tool_agent"]) {
    assert.ok(start.metadata.cinatra.required.includes(title), `${title} is required`);
    assert.equal(hasDefault(inputOf(title)), false, `${title} has no default`);
    assert.ok(inputOf(title).description, `${title} explains itself to the person who starts the run`);
  }
  assert.match(inputOf("anchor_date").description, /YYYY-MM-DD/);
  assert.match(inputOf("tool_agent").description, /package name/i);
});

test("assignees uses blank as no assignees, not as an invented member", () => {
  assert.ok(!start.metadata.cinatra.required.includes("assignees"));
  const input = inputOf("assignees");
  assert.equal(input.default, "");
  assert.match(input.description, /role=/);
  assert.match(input.description, /Leave blank/);
  const missing = structuredClone(flow);
  delete missing.inputs.find((entry) => entry.title === "assignees").default;
  assert.ok(unresolvedVisibleInputs(missing).includes("assignees"));
});

test("move_request is blank unless a person moves the project's date", () => {
  assert.ok(!start.metadata.cinatra.required.includes("move_request"));
  const input = inputOf("move_request");
  assert.equal(input.default, "");
  assert.match(input.description, /name the date it was on before/);
  assert.match(input.description, /Leave blank to keep every date as it is/);
});

test("request_round starts at 1 and lets a person ask the tool agent afresh", () => {
  assert.ok(!start.metadata.cinatra.required.includes("request_round"));
  const input = inputOf("request_round");
  assert.equal(input.default, "1");
  assert.match(input.description, /declined/);
  // The read of the work items carries no start key, so no round is needed to read them anew.
  assert.doesNotMatch(input.description, /same day/);
  assert.match(input.description, /1 to 10 letters or digits/);
  // The round is part of a start key, so it follows the check of the skill: letters and digits, up to 10.
  assert.match(input.default, /^[A-Za-z0-9]{1,10}$/);
  const missing = structuredClone(flow);
  delete missing.inputs.find((entry) => entry.title === "request_round").default;
  assert.ok(unresolvedVisibleInputs(missing).includes("request_round"));
});

test("the project reference states the length that keeps every start key within the limit", () => {
  assert.match(inputOf("project_ref").description, /1 to 64 characters/);
});

test("the run id is a hidden input with a default, as the platform supplies it", () => {
  assert.deepEqual(start.metadata.cinatra.hidden, ["cinatra_run_id"]);
  assert.equal(inputOf("cinatra_run_id").default, "");
});

test("the inputs of the retired host project tools are gone", () => {
  const titles = flow.inputs.map((input) => input.title);
  for (const gone of ["template_package", "configured_provider_id", "project_id"]) {
    assert.ok(!titles.includes(gone), `${gone} is no input of the flow`);
  }
});
