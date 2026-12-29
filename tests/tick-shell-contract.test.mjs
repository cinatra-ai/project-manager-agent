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
  "request", "project_ref", "template_artifact_id", "anchor_date", "project_manager", "assignees", "item_key", "comment", "close_as",
];
const TOOL_AGENT_REQUESTS = ["workspace", "set_up", "read", "comment", "close"];
const TOOL_AGENT_OUTCOMES = ["set_up", "read", "commented", "closed", "refused", "failed"];
const MODEL_STEP_TOOLS = ["agent_run", "agent_run_get"];
// TICK also checks that the agent of a task is installed and approved before it starts it.
const TICK_TOOLS = [...MODEL_STEP_TOOLS, "agent_list"];
const TOOLS_OF = { check_template: ["agent_list", "agent_run_get", "agent_run_trigger_get"], read_workspace: MODEL_STEP_TOOLS, read_project: MODEL_STEP_TOOLS, tick: TICK_TOOLS };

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

test("the flow is start -> read_template -> the check -> the day -> stored binding -> workspace -> the binding -> read_project -> tick -> end", () => {
  assert.deepEqual(oas.nodes.map((n) => n.$component_ref), ["start", "read_template", "check_template", "check_gate", "check_refused", "work_day", "read_binding", "agent_check", "agent_gate", "agent_refused", "read_workspace", "workspace_check", "workspace_gate", "workspace_refused", "bind_project", "bind_check", "bind_gate", "bind_refused", "read_project", "tick", "end"]);
  assert.deepEqual(
    oas.control_flow_connections.map((e) => `${e.from_node.$component_ref}->${e.to_node.$component_ref}`),
    ["start->read_template", "read_template->check_template", "check_template->check_gate", "check_gate->work_day", "work_day->read_binding", "check_gate->check_refused", "check_refused->end", "read_binding->agent_check", "agent_check->agent_gate", "agent_gate->read_workspace", "agent_gate->agent_refused", "agent_refused->end", "read_workspace->workspace_check", "workspace_check->workspace_gate", "workspace_gate->bind_project", "workspace_gate->workspace_refused", "workspace_refused->end", "bind_project->bind_check", "bind_check->bind_gate", "bind_gate->read_project", "bind_gate->bind_refused", "bind_refused->end", "read_project->tick", "tick->end"],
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

test("each phase has only its required tools", () => {
  assert.deepEqual(modelSteps.map((n) => n.id), ["check_template", "read_workspace", "read_project", "tick"]);
  for (const step of modelSteps) {
    assert.deepEqual(step.metadata.cinatra.tools, TOOLS_OF[step.id], `${step.id} tools`);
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
  for (const name of ["tool_agent", "project_ref", "template_artifact_id", "anchor_date", "as_of", "assignees", "request_round", "truncated", "template_text"]) {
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
  "<project_ref>/request:set_up:<template_artifact_id>:<round>",
  "<project_ref>/request:comment:<task_id>:<event>",
  "<project_ref>/request:comment:<task_id>:<event>:<work_task_id>",
  "<project_ref>/request:close:<task_id>",
  "<project_ref>/request:workspace:<cinatra_run_id>",
];
const LIMITS = { projectRef: 64, taskId: 40, round: 10, templateArtifactId: 64 };
const MAX_KEY = 200;

// The longest value each placeholder can take under the limits the skill's check states.
const longest = {
  "<project_ref>": "p".repeat(LIMITS.projectRef),
  "<task_id>": "t".repeat(LIMITS.taskId),
  "<work_task_id>": "w".repeat(LIMITS.taskId),
  "<round>": "9".repeat(LIMITS.round),
  "<template_artifact_id>": "a".repeat(LIMITS.templateArtifactId),
  "<cinatra_run_id>": "12345678-1234-4321-8123-123456789abc",
  "<event>": "sent-back", // the longest event
};
const fill = (form, values) => Object.entries(values).reduce((text, [name, value]) => text.replaceAll(name, value), form);

test("the skill fixes every start key, and every key follows the grammar of the run start", () => {
  const keys = section("## Start keys");
  for (const form of KEY_FORMS) assert.ok(keys.includes("`" + form + "`"), `the key ${form} is in the table`);
  const EVENTS = ["started", "ended", "sent-back", "revised"];
  for (const event of EVENTS) assert.ok(keys.includes("`" + event + "`"), `the event ${event} is named`);
  const sample = { "<cinatra_run_id>": "manager-1", "<project_ref>": "acme-launch.v1:eu", "<task_id>": "legal-2", "<work_task_id>": "blog", "<round>": "2","<template_artifact_id>": "0f8e2c4a-1b3d-4e5f-9a7b-6c5d4e3f2a1b" };
  const all = [];
  for (const form of KEY_FORMS) {
    if (form.includes("<event>")) {
      const events = form.includes("<work_task_id>") ? ["sent-back", "revised"] : ["started", "ended"];
      for (const event of events) all.push(fill(form, { ...sample, "<event>": event }));
    } else {
      all.push(fill(form, sample));
    }
  }
  for (const key of all) assert.match(key, AGENT_RUN_START_KEY_RE, `${key} is a valid start key`);
  assert.equal(new Set(all).size, all.length, "no two keys are equal");
  // The key of a task is the one the task states: project reference, a slash, the task id.
  assert.equal(fill(KEY_FORMS[0], sample), "acme-launch.v1:eu/legal-2");
  assert.deepEqual(keys.match(/`[^`\n]*<\w*run_id>[^`\n]*`/g), ["`<project_ref>/request:workspace:<cinatra_run_id>`"]);
});

test("every start key fits the 200 characters of the run start at the largest project reference, task id and round the check allows", () => {
  const check = section("## Check before you start");
  assert.match(check, new RegExp(`Every task id has 1 to ${LIMITS.taskId} characters`));
  assert.match(check, new RegExp(`\`project_ref\` has 1 to ${LIMITS.projectRef} characters`));
  assert.match(check, new RegExp(`\`request_round\` has 1 to ${LIMITS.round} characters`));
  assert.match(check, new RegExp(`\`template_artifact_id\` has 1 to ${LIMITS.templateArtifactId} characters, all of them letters, digits, \`\\.\`, \`_\` or \`-\``));
  let longestKey = 0;
  for (const form of KEY_FORMS) {
    const key = fill(form, longest);
    assert.match(key, AGENT_RUN_START_KEY_RE, `${form} at its largest is a valid start key (${key.length} characters)`);
    assert.ok(key.length <= MAX_KEY, `${form} at its largest has ${key.length} characters`);
    longestKey = Math.max(longestKey, key.length);
  }
  assert.ok(longestKey > 150, "the check measures the key that comes closest to the limit");
  // The limit is what keeps the keys valid: a reference of 160 characters would break the longest key.
  const tooLong = KEY_FORMS.map((form) => fill(form, { ...longest, "<project_ref>": "p".repeat(160) }));
  assert.ok(tooLong.some((key) => key.length > MAX_KEY), "a 160-character reference would not fit");
});

test("a request key cannot equal the key of a task: a task id holds no colon and no slash", () => {
  assert.match(skill, /A task id holds no `:` and no `\/`/);
  const TASK_ID_RE = /^[A-Za-z0-9._-]+$/; // the grammar of a task id (the tool agent's set-up check)
  for (const form of KEY_FORMS.slice(1)) {
    const afterReference = form.slice("<project_ref>/".length);
    const sample = fill(afterReference, { "<task_id>": "legal-2", "<work_task_id>": "blog", "<round>": "1","<event>": "started" });
    assert.ok(!TASK_ID_RE.test(sample), `${form} cannot be a task id (${sample})`);
  }
});

test("two work tasks of one approval get a comment key each", () => {
  const form = "<project_ref>/request:comment:<task_id>:<event>:<work_task_id>";
  const keyFor = (work) => fill(form, { "<project_ref>": "acme", "<task_id>": "legal", "<event>": "revised", "<work_task_id>": work });
  assert.notEqual(keyFor("blog"), keyFor("faq"));
  const rejections = section("## Rejections");
  assert.match(rejections, /Two tasks of one approval are two sends and two comments, each under its own key/);
  assert.ok((rejections.match(/the key of the second comment form, which names `W`/g) ?? []).length === 2);
});

test("every run start of a recipe names its key", () => {
  for (const heading of ["### WORKSPACE", "### READ PROJECT", "### TICK", "## Rejections"]) {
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
  assert.match(rules, /its work item is not claimed: its `claimed` is not `true`/);
  assert.match(section("### TICK"), /or the work item is claimed\): list the task in `blocked`/);
});

test("the skill starts only a task agent that the template names and that is installed and approved", () => {
  const rules = section("## Rules for every project");
  assert.match(rules, /call `agent_list` with `packageName` set to `worker\.packageName` and `status` set to `published`/);
  assert.match(rules, /When they hold none, or the call answers an error, start nothing for the task/);
  // The exact package-name match is the rule, not the request filter alone.
  assert.match(rules, /The agent is installed and approved only when the answer's `items` hold an item whose `packageName` is exactly `worker\.packageName`/);
  assert.match(rules, /An item with another `packageName` never counts, also when it is the only item/);
  const tick = section("### TICK");
  assert.ok(tick.indexOf("check the agent with `agent_list`") >= 0);
  assert.ok(tick.indexOf("check the agent with `agent_list`") < tick.indexOf("call `agent_run` for the agent of the task"), "the check comes before the start");
  assert.match(section("## Rejections"), /check its agent with `agent_list` as rule 3 says/);
});

test("the skill keeps a project on one template item, one tool and one project manager", () => {
  const requests = section("## What you ask the tool agent");
  assert.match(requests, /`project_manager` set to `@cinatra-ai\/project-manager-agent`, and `assignees`/);
  assert.match(requests, /`request` set to `read`, `project_ref`, `template_artifact_id`, `project_manager` set to `@cinatra-ai\/project-manager-agent`/);
  assert.match(requests, /A project stays on one template item, one tool and one project manager/);
  assert.match(requests, /You never set the project up again under another template item or another tool agent/);
});

test("the skill documents the four tools, the answers of the run start, and no other tool", () => {
  const tools = section("## Tools");
  for (const tool of [...TICK_TOOLS, "agent_run_trigger_get"]) assert.ok(tools.includes("`" + tool + "`"), `${tool} is documented`);
  for (const word of ["idempotencyKey", "alreadyStarted", "requeued", "stepResults", "output_data"]) {
    assert.ok(tools.includes(word), `the tools section explains ${word}`);
  }
  assert.match(tools, /You have four tools and no other/);
  assert.match(tools, /the TICK phase is offered `agent_list` too/);
  // CHECK needs both run reads, or a repeat without a date has no day.
  assert.match(tools, /The CHECK phase uses `agent_list`, and `agent_run_get` and `agent_run_trigger_get` for this run only/);
});

test("the skill states the request vocabulary of the tool agent, and only its inputs", () => {
  const requests = section("## What you ask the tool agent");
  const members = new Set(
    [...requests.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]),
  );
  for (const name of TOOL_AGENT_REQUEST_INPUTS) assert.ok(members.has(name), `${name} is in the vocabulary`);
  for (const value of TOOL_AGENT_REQUESTS) assert.ok(requests.includes("`" + value + "`"), `request ${value}`);
  for (const outcome of TOOL_AGENT_OUTCOMES) assert.ok(requests.includes("`" + outcome + "`"), `outcome ${outcome}`);
  for (const answer of ["outcome", "items", "summary"]) assert.ok(requests.includes("`" + answer + "`"), `answer ${answer}`);
  // Every snake_case member the section names is an input of the tool agent or one of its answers.
  const allowed = new Set([...TOOL_AGENT_REQUEST_INPUTS, "workspace", "tool_agent", "inputParams", "agent_run", "completed", "set_up", "read", "done", "close", "comment", "outcome", "items", "summary", "commented", "closed", "refused", "failed", "naturalKey", "title", "status", "startDate", "dueDate", "assigneeIds", "dependsOn", "claimed"]);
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

test("the skill checks the template and the inputs before a phase asks any agent for anything", () => {
  const check = section("## Check before you start");
  assert.match(check, /before they ask any agent for anything/);
  assert.match(check, /`truncated` is not true/);
  assert.match(check, /`formatVersion` is exactly `cinatra\.ai\/project-template@1`/);
  assert.match(check, /`tasks` list is not empty/);
  assert.match(check, /every `dependsOn` entry is the id of another task of the template, no task names itself or one task twice, and the dependencies form no cycle/);
  // The whole project template contract, as the application enforced it at install.
  for (const rule of [
    /whose `id` is a stable token, whose `name` is a text that is not blank, whose `anchor\.id` is a stable token/,
    /no two tasks share an id/,
    /`dueOffsetDays` is not less than `startOffsetDays`/,
    /two workers with the same `role` name the same `packageName` and the same `versionConstraint`/,
    /an `approval` has an `id` that is a stable token/,
    /no two entries of one task share an id/,
    /no two tasks share an approval id/,
    /`dependsOn` is a list, `schedule` is an object, `worker` is an object, `approval` is an object and `acceptance` is a list/,
    /whole numbers when they are given \(a negative one counts before the anchor\)/,
  ]) assert.match(check, rule);
  assert.match(check, /YYYY-MM-DD/);
  // READ PROJECT does the check as its first step, before its first run start.
  const read = section("### READ PROJECT");
  assert.ok(read.indexOf("Check before you start") >= 0);
  assert.ok(read.indexOf("Check before you start") < read.indexOf("`agent_run`"), "the check comes before the first run start");
  assert.match(read, /the project status is `refused`, `items` is `\[\]`, the note names the reason, and you stop/);
  assert.match(section("### TICK"), /Do the check of the Check before you start section\. When it fails, return the status `refused`/);
});

test("the flow gives READ PROJECT the template it must check, and the day it reads for", () => {
  const inputs = nodes.read_project.inputs.map((i) => i.title).sort();
  assert.deepEqual(inputs, ["anchor_date", "as_of", "assignees", "project_ref", "request_round", "template_artifact_id", "template_text", "tool_agent", "truncated"]);
  for (const [from, output, input] of [["read_template", "text", "template_text"], ["read_template", "truncated", "truncated"], ["work_day", "output", "as_of"]]) {
    assert.ok(oas.data_flow_connections.some((e) => e.source_node.$component_ref === from && e.source_output === output
      && e.destination_node.$component_ref === "read_project" && e.destination_input === input), `${from}.${output} -> read_project.${input}`);
  }
});

// Breaks if a run could act on a list that an earlier run read: a start key
// would answer with the first run of that key.
test("the project is read anew by every run, through the read request, never through a second set-up", () => {
  const read = section("### READ PROJECT");
  assert.equal((read.match(/request:set_up/g) ?? []).length, 1, "the set-up is asked once");
  assert.ok(!skill.includes("request:read:"), "the read has no start key");
  assert.match(read, /members of the read request and no key \(leave `idempotencyKey` out\), so every run starts its own read and never acts on a list that an earlier run read/);
  assert.match(section("## Start keys"), /The one exception is the read of the project's work items: it carries no key/);
  // Another template item gets its own set-up, so the tool agent checks the binding for it.
  assert.match(read, /`<project_ref>\/request:set_up:<template_artifact_id>:<round>`/);
  assert.match(read, /with the outcome `read` in place of `set_up`/);
  assert.match(read, /at most eight reads in all/);
  const requests = section("## What you ask the tool agent");
  assert.match(requests, /read the work items \| `request` set to `read`, `project_ref`/);
  assert.match(requests, /A read creates and changes nothing and waits for nobody/);
});

test("WORKSPACE and READ PROJECT wait on each of at most eight tool agent reads", () => {
  for (const phase of ["WORKSPACE", "READ PROJECT"]) {
    const recipe = section(`### ${phase}`);
    const match = recipe.match(/`agent_run_get`.*Pass `waitMs` set to `(\d+)` on every read.*at most eight reads in all/);
    assert.ok(match, phase);
    const waitMs = Number(match[1]);
    assert.ok(waitMs >= 1000 && waitMs <= 30000, phase);
    assert.equal(waitMs, 20000, phase);
  }
});

test("a completed request run is not called done before its outcome is read", () => {
  assert.match(section("## What you ask the tool agent"), /A run can be `completed` and still carry the outcome `refused` or `failed`: always read the `outcome` of a completed run/);
  const tick = section("### TICK");
  assert.match(tick, /the run is `completed`: read its `outcome` with `agent_run_get`/);
  assert.match(tick, /`commented` or `closed` means it was done/);
  assert.match(tick, /`refused` or `failed` means it was not done: list it in `failed` with `for` set to `comment` or `close`/);
  assert.match(tick, /A close that was not done leaves the work item open/);
  assert.match(tick, /the run is `failed` or `stopped` \(a declined write ends its run\)/);
  assert.match(tick, /Never start a request that was not done again under another key/);
  assert.match(tick, /\\"outcome\\":\\"<refused \| failed \| empty>\\"/);
});

test("done is true only when nothing waits and no approval is rejected", () => {
  const tick = section("### TICK");
  assert.match(tick, /Set `done` to true only when all of these hold/);
  assert.match(tick, /no approval is rejected \(a `cancelled` approval is a rejection and never counts as done\)/);
  assert.match(tick, /`started`, `requested`, `waitingOnHuman`, `sentBack` and `failed` are all empty/);
  assert.match(tick, /<true or false, by step 6>/);
});

test("workspace uses a fresh read of the tool agent and waits for its outputs", () => {
  const step = nodes.read_workspace;
  assert.equal(step.metadata.cinatra.riskClass, "read_only");
  assert.deepEqual(step.outputs.map(o => o.title), ["workspace", "summary"]);
  assert.match(step.data.user, /PHASE: WORKSPACE/);
  assert.ok(step.data.user.includes("{{ cinatra_run_id }}"));
  const recipe = section("### WORKSPACE");
  assert.ok(recipe.includes("Copy the workspace exactly only for a `completed` run with outcome `read`. Otherwise leave it empty."));
  for (const term of ["agent_run", "workspace", "project_ref", "the key `<project_ref>/request:workspace:<cinatra_run_id>`", "`idempotencyKey`", "agent_run_get", "at most eight reads in all", "stepResults[0].output_data", "summary"]) {
    assert.ok(recipe.includes(term), term);
  }
});
