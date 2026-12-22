// Flow and skill contract tests for the project manager agent (cinatra#6285).
//
// The flow reads the project template through the host's artifact read, asks
// the agent of the project tool for every change, and starts the agent of each
// task through the generic run start. The behavior itself is the agent's work,
// described by the general skill; nothing here re-implements it. These tests
// pin what a reader of the flow and the skill can check: the shape of the flow,
// the tools its model steps may use, the start keys, and the rules the skill
// must state.
//
// MIRROR NOTE (kept in lockstep by review, the extension convention): the
// constants below restate contracts of other repositories that this repository
// cannot import.
//   - AGENT_RUN_START_KEY_RE: packages/agents/src/run-status.ts in the
//     application (the grammar of the start key of `agent_run`).
//   - TOOL_AGENT_REQUEST_INPUTS: the inputs of the Plane agent's flow
//     (cinatra-ai/plane-agent, cinatra/oas.json), the request vocabulary a tool
//     agent takes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const oas = JSON.parse(readFileSync(join(ROOT, "cinatra", "oas.json"), "utf8"));
const skill = readFileSync(join(ROOT, "skills", "project-manager-agent", "SKILL.md"), "utf8");
const oasText = readFileSync(join(ROOT, "cinatra", "oas.json"), "utf8");
const nodes = oas.$referenced_components;

const AGENT_RUN_START_KEY_RE = /^[A-Za-z0-9._:/-]{1,200}$/;
const TOOL_AGENT_REQUEST_INPUTS = [
  "request", "project_ref", "template_artifact_id", "anchor_date", "assignees", "item_key", "comment", "close_as",
];
const MODEL_STEP_TOOLS = ["agent_run", "agent_run_get"];

const isModelStep = (node) => typeof node.url === "string" && node.url.endsWith("/api/llm-bridge");
const apiNodes = Object.values(nodes).filter((node) => node.component_type === "ApiNode");
const modelSteps = apiNodes.filter(isModelStep);

// pyagentspec's placeholder regex: a bare name, never an upper-case environment name.
const placeholdersOf = (value) =>
  new Set([...JSON.stringify(value).matchAll(/\{\{\s*(\w+)\s*\}\}/g)]
    .map((match) => match[1])
    .filter((name) => !/^[A-Z_][A-Z0-9_]*$/.test(name)));

const section = (heading) => {
  const start = skill.indexOf(heading);
  assert.ok(start >= 0, `SKILL.md has the section ${heading}`);
  const next = skill.slice(start + heading.length).search(/\n#{1,3} /);
  return next < 0 ? skill.slice(start) : skill.slice(start, start + heading.length + next);
};

// --- the flow ---------------------------------------------------------------

test("the flow is start -> read_template -> read_project -> tick -> end", () => {
  assert.deepEqual(oas.nodes.map((n) => n.$component_ref), ["start", "read_template", "read_project", "tick", "end"]);
  assert.deepEqual(
    oas.control_flow_connections.map((e) => `${e.from_node.$component_ref}->${e.to_node.$component_ref}`),
    ["start->read_template", "read_template->read_project", "read_project->tick", "tick->end"],
  );
  assert.deepEqual(oas.outputs, [{ title: "result", type: "string" }]);
});

test("the template is read by a step without a model, through the host's artifact read", () => {
  const read = nodes.read_template;
  assert.equal(read.url, "{{CINATRA_BASE_URL}}/api/agents/passthrough");
  assert.equal(read.data.tool, "artifact_content_read");
  assert.deepEqual(read.data.input, {
    artifactId: "{{ template_artifact_id }}",
    objectType: "@cinatra-ai/project-template-artifacts:project-template",
  });
  assert.equal(read.data.agent_run_id, "{{ cinatra_run_id }}");
  assert.equal(read.metadata.cinatra.riskClass, "read_only");
  assert.equal(read.metadata.cinatra.tools, undefined);
});

test("exactly two model steps, and each is offered the run start and the run read and no other tool", () => {
  assert.deepEqual(modelSteps.map((n) => n.id), ["read_project", "tick"]);
  for (const step of modelSteps) {
    assert.deepEqual(step.metadata.cinatra.tools, MODEL_STEP_TOOLS, `${step.id} tools`);
    assert.equal(step.data.agent_id, "project-manager-agent");
    assert.ok(step.data.cinatra_llm?.preferredProvider, `${step.id} names its provider in the source`);
    assert.equal(step.metadata.cinatra.publishes, false);
  }
});

test("the flow names no tool of the application's project seam and no tool of a project tool", () => {
  for (const gone of ["project_instantiate", "project_tick_context", "project_dispatch_worker", "projectPrimitiveTools", "pm-work-store"]) {
    assert.ok(!oasText.includes(gone), `the flow still names ${gone}`);
    assert.ok(!skill.includes(gone), `the skill still names ${gone}`);
  }
  assert.ok(!/plane_/i.test(oasText), "the flow names a Plane tool");
  assert.ok(!/plane_/i.test(skill), "the skill names a Plane tool");
});

test("every ApiNode names exactly the placeholders it declares as inputs", () => {
  for (const node of apiNodes) {
    const declared = new Set(node.inputs.map((input) => input.title));
    const used = placeholdersOf({ url: node.url, http_method: node.http_method, data: node.data });
    assert.deepEqual([...used].sort(), [...declared].sort(), `${node.id}: placeholders and inputs agree`);
  }
});

test("every ApiNode input and every end output is fed, and every edge joins declared names", () => {
  const outputsOf = (id) => new Set(
    (id === "start" ? oas.inputs : nodes[id].outputs ?? []).map((entry) => entry.title),
  );
  const inputsOf = (id) => new Set((nodes[id].inputs ?? nodes[id].outputs ?? []).map((entry) => entry.title));
  for (const e of oas.data_flow_connections) {
    const source = e.source_node.$component_ref;
    const destination = e.destination_node.$component_ref;
    assert.ok(outputsOf(source).has(e.source_output), `${e.name}: ${source} has the output ${e.source_output}`);
    assert.ok(inputsOf(destination).has(e.destination_input), `${e.name}: ${destination} has the input ${e.destination_input}`);
  }
  const fed = (id, input) => oas.data_flow_connections.some(
    (e) => e.destination_node.$component_ref === id && e.destination_input === input,
  );
  for (const node of apiNodes) {
    for (const input of node.inputs) {
      assert.ok(Object.hasOwn(input, "default") || fed(node.id, input.title), `${node.id}.${input.title} is fed or has a default`);
    }
  }
  for (const output of nodes.end.outputs) assert.ok(fed("end", output.title), `end.${output.title} is fed`);
});

test("each model step is given what its recipe reads, and the tool agent by name", () => {
  const read = nodes.read_project.data.user;
  for (const name of ["tool_agent", "project_ref", "template_artifact_id", "anchor_date", "assignees", "set_up_round", "cinatra_run_id"]) {
    assert.ok(read.includes(`{{ ${name} }}`), `read_project is given ${name}`);
  }
  const tick = nodes.tick.data.user;
  for (const name of ["tool_agent", "project_ref", "as_of", "truncated", "project_status", "read_note", "items", "template_text"]) {
    assert.ok(tick.includes(`{{ ${name} }}`), `tick is given ${name}`);
  }
  assert.ok(nodes.read_project.data.user.startsWith("PHASE: READ PROJECT"));
  assert.ok(nodes.tick.data.user.startsWith("PHASE: TICK"));
  assert.ok(skill.includes("### READ PROJECT") && skill.includes("### TICK"));
});

test("the phase results of the skill carry the outputs the flow wires onward", () => {
  const readOutputs = nodes.read_project.outputs.map((o) => o.title);
  assert.deepEqual(readOutputs, ["project_status", "items", "read_note"]);
  const readRecipe = section("### READ PROJECT");
  for (const name of readOutputs) assert.ok(readRecipe.includes(`"${name}"`), `READ PROJECT returns ${name}`);
  assert.deepEqual(nodes.tick.outputs.map((o) => o.title), ["result"]);
  assert.ok(section("### TICK").includes('"result"'));
});

// --- the start keys ---------------------------------------------------------

const KEY_FORMS = [
  "<project_ref>/<task_id>",
  "<project_ref>/<task_id>/revision-1",
  "<project_ref>/request:set_up:<round>",
  "<project_ref>/request:read:<run_id>",
  "<project_ref>/request:comment:<task_id>:<event>",
  "<project_ref>/request:close:<task_id>",
];

test("the skill fixes every start key, and every key follows the grammar of the run start", () => {
  const keys = section("## Start keys");
  for (const form of KEY_FORMS) assert.ok(keys.includes("`" + form + "`"), `the key ${form} is in the table`);
  const EVENTS = ["started", "ended", "sent-back", "revised"];
  for (const event of EVENTS) assert.ok(keys.includes("`" + event + "`"), `the event ${event} is named`);
  const concrete = (form, event) => form
    .replaceAll("<project_ref>", "acme-launch.v1:eu")
    .replaceAll("<task_id>", "legal-2")
    .replaceAll("<run_id>", "0d9f3b1e-5c2a-4a4e-9a63-2f1d8c7b6a50")
    .replaceAll("<round>", "2")
    .replaceAll("<event>", event ?? "");
  const all = [
    ...KEY_FORMS.filter((form) => !form.includes("<event>")).map((form) => concrete(form)),
    ...EVENTS.map((event) => concrete("<project_ref>/request:comment:<task_id>:<event>", event)),
  ];
  for (const key of all) assert.match(key, AGENT_RUN_START_KEY_RE, `${key} is a valid start key`);
  assert.equal(new Set(all).size, all.length, "no two keys are equal");
  // The key of a task is the one the task states: project reference, a slash, the task id.
  assert.equal(concrete(KEY_FORMS[0]), "acme-launch.v1:eu/legal-2");
});

test("a request key cannot equal the key of a task: a task id holds no colon and no slash", () => {
  assert.match(skill, /A task id holds no `:` and no `\/`/);
  const TASK_ID_RE = /^[A-Za-z0-9._-]+$/; // the grammar of a task id (the tool agent's set-up check)
  for (const form of KEY_FORMS.slice(1)) {
    const afterReference = form.slice("<project_ref>/".length);
    const sample = afterReference.replaceAll("<task_id>", "legal-2").replaceAll("<run_id>", "r1").replaceAll("<round>", "1").replaceAll("<event>", "started");
    assert.ok(!TASK_ID_RE.test(sample), `${form} cannot be a task id (${sample})`);
  }
});

test("every run start of a recipe names its key", () => {
  for (const heading of ["### READ PROJECT", "### TICK", "## Rejections"]) {
    const starts = section(heading).split("\n").filter((line) => line.includes("`agent_run`"));
    assert.ok(starts.length > 0, `${heading} starts something`);
    for (const line of starts) assert.match(line, /\bkey\b/, `${heading}: ${line.trim().slice(0, 60)} names its key`);
  }
  assert.match(skill, /Every `agent_run` you make carries an `idempotencyKey`/);
});

// --- the rules the skill must state -----------------------------------------

test("the general skill states the three rules that hold for every project", () => {
  const rules = section("## Rules for every project");
  assert.match(rules, /The assigned agent gets the task text as its brief/);
  assert.match(rules, /`brief`/);
  assert.match(rules, /A person marks a checkpoint done/);
  assert.match(rules, /A rejection sends the work back for revision/);
});

test("the skill keeps people's decisions with people: checkpoints and approvals are never closed by the agent", () => {
  const rules = section("## Rules for every project");
  assert.match(rules, /You never close it/);
  assert.match(rules, /You never close an approval item/);
  assert.match(section("## Rejections"), /never send it twice/);
});

test("the skill states the readiness rule: status, dependencies done, start date, and the due date as order only", () => {
  const rules = section("## Rules for every project");
  assert.match(rules, /status is `backlog` or `todo`/);
  assert.match(rules, /`dependsOn`/);
  assert.match(rules, /`done`/);
  assert.match(rules, /`startDate`/);
  assert.match(rules, /A due date never starts a task/);
});

test("the skill documents the two tools, the answers of the run start, and no other tool", () => {
  const tools = section("## Tools");
  for (const tool of MODEL_STEP_TOOLS) assert.ok(tools.includes("`" + tool + "`"), `${tool} is documented`);
  for (const word of ["idempotencyKey", "alreadyStarted", "requeued", "stepResults", "output_data"]) {
    assert.ok(tools.includes(word), `the tools section explains ${word}`);
  }
  assert.match(tools, /You have two tools and no other/);
});

test("the skill states the request vocabulary of the tool agent, and only its inputs", () => {
  const requests = section("## What you ask the tool agent");
  const members = new Set(
    [...requests.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]),
  );
  for (const name of TOOL_AGENT_REQUEST_INPUTS) assert.ok(members.has(name), `${name} is in the vocabulary`);
  for (const value of ["set_up", "comment", "close"]) assert.ok(requests.includes("`" + value + "`"), `request ${value}`);
  for (const answer of ["outcome", "items", "summary"]) assert.ok(requests.includes("`" + answer + "`"), `answer ${answer}`);
  // Every snake_case member the section names is an input of the tool agent or one of its answers.
  const allowed = new Set([...TOOL_AGENT_REQUEST_INPUTS, "tool_agent", "inputParams", "agent_run", "set_up", "done", "close", "comment", "outcome", "items", "summary", "commented", "closed", "refused", "failed", "naturalKey", "title", "status", "startDate", "dueDate", "assigneeIds", "dependsOn"]);
  for (const name of members) assert.ok(allowed.has(name), `${name} is not part of the tool agent's vocabulary`);
});

test("the skill never gives the model a way around the tool agent", () => {
  const rules = section("## Rules for every project");
  assert.match(rules, /Every change in the project tool goes through the tool agent/);
  assert.match(rules, /You never call a tool of the project tool yourself/);
  assert.match(rules, /Never add, rename, reorder or skip a task/);
});

test("the skill reports refusals and failed runs and never retries them", () => {
  const rules = section("## Rules for every project");
  assert.match(rules, /Do not try again with other arguments, another key or another agent/);
  assert.match(rules, /Never invent a work item, a status, an assignee or a run id/);
  assert.match(section("### TICK"), /Do not start the agent again/);
});
