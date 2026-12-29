// The project binding (cinatra#6285). A project stays on the template item, the
// tool agent and the project manager it was first set up with. After reading
// the tool's workspace, every run saves the project binding record
// (`@cinatra-ai/project-template-artifacts:project-binding`) ONLY IF ABSENT:
// the first run of a project reference writes it; every later run gets the
// stored record back unchanged (`isNew: false`), and of two runs at the same
// moment exactly one writes. A step without a model then compares the stored
// binding with the run's own and, on any difference, fails the run with one
// plain sentence (`run_refuse`). Core keeps no project state.
//
// MIRROR NOTE: the stated refusal's bounds (one line, at most 400 characters)
// restate EXTENSION_TOOL_REFUSAL_SENTENCE_MAX and moduleRefusalSentenceIssue in
// src/lib/extension-tool-dispatch.ts of the application.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const flow = JSON.parse(readFileSync(new URL("../cinatra/oas.json", import.meta.url), "utf8"));
const skill = readFileSync(new URL("../skills/project-manager-agent/SKILL.md", import.meta.url), "utf8");
const nodes = flow.$referenced_components;
const BINDING_TYPE = "@cinatra-ai/project-template-artifacts:project-binding";
const PM = "@cinatra-ai/project-manager-agent";
const PASSTHROUGH = "{{CINATRA_BASE_URL}}/api/agents/passthrough";
const SENTENCE_MAX = 400;

const toStep = (from, branch) =>
  flow.control_flow_connections
    .filter((e) => e.from_node.$component_ref === from && (branch === undefined || e.from_branch === branch))
    .map((e) => e.to_node.$component_ref);
const fed = (from, output, to, input) => flow.data_flow_connections.some(
  (e) => e.source_node.$component_ref === from && e.source_output === output
    && e.destination_node.$component_ref === to && e.destination_input === input,
);

// --- an evaluator for the check's template ------------------------------------
// It evaluates the constructs the check uses (conditions, type checks, trim, length, slices, assignments, loops, output)
// and refuses any other, so a template that grows one fails loudly here.
function renderTemplate(source, vars) {
  const tokens = [];
  const re = /\{#[\s\S]*?#\}|\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g;
  let last = 0;
  for (const m of source.matchAll(re)) {
    if (m.index > last) tokens.push({ kind: "text", value: source.slice(last, m.index) });
    tokens.push({ kind: m[0][1] === "#" ? "comment" : m[0][1] === "{" ? "output" : "tag", raw: m[0] });
    last = m.index + m[0].length;
  }
  if (last < source.length) tokens.push({ kind: "text", value: source.slice(last) });
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.kind === "text") continue;
    if (/^\{[%{#]-/.test(t.raw) && tokens[i - 1]?.kind === "text") tokens[i - 1].value = tokens[i - 1].value.trimEnd();
    if (/-[%}#]\}$/.test(t.raw) && tokens[i + 1]?.kind === "text") tokens[i + 1].value = tokens[i + 1].value.trimStart();
  }
  const inner = (raw) => raw.slice(2, -2).replace(/^-/, "").replace(/-$/, "").trim();
  const toJs = (expr) => {
    const js = expr.trim().replace(/==/g, "===")
      .replace(/([\w.]+) is string/g, '(typeof $1 === "string")')
      .replace(/([\w.]+(?:\[0\])?) is mapping/g, 'isMapping($1)')
      .replace(/items is not mapping/g, '!isMapping(items)')
      .replace(/items is not string/g, '(typeof items !== "string")')
      .replace(/items is sequence/g, 'Array.isArray(items)')
      .replace(/items\|length/g, "items.length")
      .replace(/([\w.]+)\[(loop.index - 75|loop.index0)?:(loop.index0?)\]/g, (_, name, start, end) =>
        'Array.from(' + name + ').slice(' + (start || "0") + ', ' + end + ').join("")')
      .replace(/([\w.]+)\[-75:\]/g, 'Array.from($1).slice(-75).join("")')
      .replace(/^(.+) if (.+) else (.+)$/, '($2 ? $1 : $3)')
      .replace(/([\w.]+)\|trim\|length/g, "$1.trim().length")
      .replace(/([\w.]+)\[:(\d+)\]/g, 'Array.from($1).slice(0, $2).join("")')
      .replace(/\band\b/g, "&&");
    if (/[|~]|\bor\b|\bnot\b/.test(js.replace(/"[^"]*"/g, '""'))) throw new Error(`unsupported template construct: ${expr}`);
    return js;
  };
  const evaluate = (expr) => new Function("scope", `with (scope) { return (${toJs(expr)}); }`)({
    ...vars, isMapping: (x) => x !== null && typeof x === "object" && !Array.isArray(x),
  });
  let out = "";
  function run(from, to) {
    for (let i = from; i < to;) {
      const t = tokens[i];
      if (t.kind === "text") { out += t.value; i += 1; continue; }
      if (t.kind === "comment") { i += 1; continue; }
      if (t.kind === "output") { out += String(evaluate(inner(t.raw)) ?? ""); i += 1; continue; }
      const tag = inner(t.raw);
      const assignment = /^set (\w+) = (.+)$/.exec(tag);
      if (assignment) {
        assert.equal(from, 0, "assign only at top level");
        vars[assignment[1]] = evaluate(assignment[2]);
        i += 1;
        continue;
      }
      const loop = /^for _ in (.+)$/.exec(tag);
      if (loop) {
        const end = tokens.findIndex((t, j) => j > i && t.kind === "tag" && inner(t.raw) === "endfor");
        assert.ok(end > i);
        for (const index0 of Array.from(evaluate(loop[1])).keys()) {
          vars.loop = { index0, index: index0 + 1 };
          run(i + 1, end);
        }
        delete vars.loop;
        i = end + 1;
        continue;
      }
      if (!tag.startsWith("if ")) throw new Error(`unsupported tag: ${tag}`);
      let end = -1;
      const parts = [{ cond: tag.slice(3), from: i + 1 }];
      for (let j = i + 1, depth = 0; j < tokens.length; j += 1) {
        if (tokens[j].kind !== "tag") continue;
        const word = inner(tokens[j].raw).split(/\s+/)[0];
        if (word === "if") depth += 1;
        else if (word === "endif") { if (depth === 0) { end = j; break; } depth -= 1; }
        else if (depth === 0 && word === "elif") { parts.at(-1).to = j; parts.push({ cond: inner(tokens[j].raw).slice(5), from: j + 1 }); }
        else if (depth === 0 && word === "else") { parts.at(-1).to = j; parts.push({ cond: null, from: j + 1 }); }
      }
      assert.ok(end > i, "the if block is closed");
      parts.at(-1).to = end;
      const taken = parts.find((part) => part.cond === null || evaluate(part.cond));
      if (taken) run(taken.from, taken.to);
      i = end + 1;
    }
  }
  run(0, tokens.length);
  return out;
}

const runOf = { workspace: "old", project_ref: "acme-launch", template_artifact_id: "tmpl-1", tool_agent: "@cinatra-ai/plane-agent" };
const stored = { toolWorkspace: "old", externalId: "project-binding:acme-launch", projectRef: "acme-launch", templateArtifactId: "tmpl-1", toolAgent: "@cinatra-ai/plane-agent", projectManager: PM };
const check = (isNew, data, run = runOf) => renderTemplate(nodes.bind_check.template, { ...run, isNew, data });

// Every step reachable from one step.
function reachableFrom(first) {
  const seen = new Set();
  const queue = [first];
  while (queue.length > 0) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    queue.push(...toStep(id));
  }
  return seen;
}

test("the template and input check runs before the binding, and its refusal ends the run", () => {
  assert.deepEqual(toStep("read_template"), ["check_template"]);
  assert.deepEqual(toStep("check_template"), ["check_gate"]);
  assert.deepEqual(nodes.check_gate.mapping, { ok: "ok" });
  assert.deepEqual(toStep("check_gate", "ok"), ["work_day"]);
  assert.deepEqual(toStep("work_day"), ["read_binding"]);
  assert.deepEqual(toStep("check_gate", "default"), ["check_refused"]);
  assert.deepEqual(toStep("check_refused"), ["end"]);
  const refuse = nodes.check_refused;
  assert.equal(refuse.url, PASSTHROUGH);
  assert.equal(refuse.data.tool, "run_refuse");
  assert.deepEqual(refuse.data.input, { sentence: "{{ sentence }}" });
  assert.ok(fed("check_template", "check", "check_gate", "check"));
  assert.ok(fed("check_template", "check", "check_refused", "sentence"));
});

test("a first run refused by the check leaves no binding, and the next valid run binds", () => {
  // The refusal road never reaches the save, nor any step that asks a tool agent.
  const refused = reachableFrom("check_refused");
  for (const step of ["read_workspace", "bind_project", "bind_check", "read_project", "tick"]) {
    assert.ok(!refused.has(step), `a refused check reaches ${step}`);
  }
  // The save has one way in: the check answered exactly ok.
  const into = flow.control_flow_connections.filter((e) => e.to_node.$component_ref === "bind_project");
  assert.deepEqual(into.map((e) => [e.from_node.$component_ref, e.from_branch]), [["workspace_gate", "ok"]]);
  // No other step writes a binding, so a refused first run leaves none and the
  // next run that passes the check finds the record absent and writes it.
  const savers = Object.values(nodes).filter((n) => n.data?.input?.typeHint === BINDING_TYPE);
  assert.deepEqual(savers.map((n) => n.id), ["bind_project"]);
  assert.equal(nodes.bind_project.data.input.ifAbsent, true);
});

test("the check is a model step that asks no tool agent: it reads the agent list and its own run", () => {
  const step = nodes.check_template;
  assert.equal(step.url, "{{CINATRA_BASE_URL}}/api/llm-bridge");
  assert.deepEqual(step.metadata.cinatra.tools, ["agent_list", "agent_run_get", "agent_run_trigger_get"]);
  assert.equal(step.metadata.cinatra.riskClass, "read_only");
  assert.equal(step.metadata.cinatra.publishes, false);
  assert.deepEqual(step.outputs.map((o) => o.title), ["check", "run_day"]);
  for (const input of ["project_ref", "template_artifact_id", "anchor_date", "as_of", "cinatra_run_id", "request_round"]) {
    assert.ok(fed("start", input, "check_template", input), `start ${input} -> check_template`);
  }
  assert.ok(fed("read_template", "text", "check_template", "template_text"));
  assert.ok(fed("read_template", "truncated", "check_template", "truncated"));
  const recipe = skill.slice(skill.indexOf("### CHECK"));
  assert.match(recipe, /Do the check of the Check before you start section/);
  assert.match(recipe, /For every task that has a `worker`, check its agent with `agent_list` as rule 3 says/);
  assert.match(recipe, /\{"check": "ok", "run_day": "<the day of this run>"\}/);
  // A refusal names every declared output too, so the person gets its reason.
  assert.match(recipe, /\{"check": "<one line of at most 300 characters that names the first failure>", "run_day": ""\}/);
});

// Every input a prompt names, with the output that feeds it: from the text the
// model reads back to the step the value comes from. A label that shows another
// value, an input fed from the wrong output or from two, all change this list.
function promptInputs(step) {
  const lines = nodes[step].data.user.split("\n").filter((line) => line.startsWith("- "));
  const shown = lines.map((line) => {
    const named = /^- (\w+)(?: \([^)]*\))?: \{\{ (\w+) \}\}$/.exec(line);
    assert.ok(named, `${step}: a line that is not "- label: {{ input }}": ${line}`);
    const [, label, input] = named;
    const sources = flow.data_flow_connections
      .filter((e) => e.destination_node.$component_ref === step && e.destination_input === input)
      .map((e) => `${e.source_node.$component_ref}.${e.source_output}`);
    return [label, sources.join(" + ")];
  });
  assert.equal(new Set(shown.map(([label]) => label)).size, shown.length, `${step}: a label stands twice`);
  return Object.fromEntries(shown);
}

// Breaks if a label shows another value: with cinatra_run_id and
// template_artifact_id swapped, a run without a date looks up the wrong run.
test("each labelled input of a prompt shows the value of its own source", () => {
  assert.deepEqual(promptInputs("check_template"), {
    project_ref: "start.project_ref",
    template_artifact_id: "start.template_artifact_id",
    anchor_date: "start.anchor_date",
    as_of: "start.as_of",
    cinatra_run_id: "start.cinatra_run_id",
    request_round: "start.request_round",
    template_truncated: "read_template.truncated",
    template_text: "read_template.text",
  });
  assert.deepEqual(promptInputs("read_workspace"), {
    tool_agent: "start.tool_agent",
    project_ref: "start.project_ref",
    cinatra_run_id: "start.cinatra_run_id",
  });
  assert.deepEqual(promptInputs("read_project"), {
    tool_agent: "start.tool_agent",
    project_ref: "start.project_ref",
    template_artifact_id: "start.template_artifact_id",
    anchor_date: "start.anchor_date",
    as_of: "work_day.output",
    assignees: "start.assignees",
    request_round: "start.request_round",
    template_truncated: "read_template.truncated",
    template_text: "read_template.text",
  });
  assert.deepEqual(promptInputs("tick"), {
    tool_agent: "start.tool_agent",
    project_ref: "start.project_ref",
    as_of: "work_day.output",
    template_truncated: "read_template.truncated",
    project_status: "read_project.project_status",
    read_note: "read_project.read_note",
    items: "read_project.items",
    template_text: "read_template.text",
  });
  assert.match(nodes.tick.data.user, /for the day \{\{ as_of \}\}/);
});

// The values the check for the day of a run is given, taken along the flow's own
// edges, so a wrong edge gives the wrong day.
function dayTheStepsGet(step, outputs) {
  const valueAt = (node, input) => {
    const into = flow.data_flow_connections.filter(
      (e) => e.destination_node.$component_ref === node && e.destination_input === input,
    );
    assert.equal(into.length, 1, `${node}.${input} has one source`);
    const from = into[0].source_node.$component_ref;
    if (from !== "work_day") return outputs[from][into[0].source_output];
    assert.equal(into[0].source_output, "output");
    return workDay(valueAt("work_day", "as_of"), valueAt("work_day", "run_day"));
  };
  return valueAt(step, "as_of");
}

test("a repeated run without a date reaches the project with the day its check answered", () => {
  const outputs = (as_of, run_day) => ({
    start: { as_of, anchor_date: "2020-01-01", cinatra_run_id: "run-7" },
    check_template: { check: "ok", run_day },
  });
  for (const step of ["read_project", "tick"]) {
    assert.equal(dayTheStepsGet(step, outputs("", "2027-03-02")), "2027-03-02", step);
    assert.equal(dayTheStepsGet(step, outputs("", "2027-03-03")), "2027-03-03", step);
    assert.equal(dayTheStepsGet(step, outputs("2027-03-01", "2027-03-03")), "2027-03-01", step);
  }
});

const workDay = (as_of, run_day) => renderTemplate(nodes.work_day.template, { as_of, run_day });

// Breaks if a repeated run, whose inputs are a copy, works for the day of another run.
test("a given date is used unchanged, and a blank one becomes the day of the run", () => {
  assert.equal(nodes.work_day.component_type, "PluginTemplateNode");
  assert.equal(workDay("2027-03-01", ""), "2027-03-01");
  assert.equal(workDay("2027-03-01", "2027-05-09"), "2027-03-01");
  assert.equal(workDay("", "2027-03-02"), "2027-03-02");
  assert.equal(workDay("  ", "2027-03-03"), "2027-03-03");
  assert.ok(fed("start", "as_of", "work_day", "as_of"));
  assert.ok(fed("check_template", "run_day", "work_day", "run_day"));
  for (const step of ["read_project", "tick"]) {
    assert.ok(fed("work_day", "output", step, "as_of"), step);
    assert.ok(!fed("start", "as_of", step, "as_of"), step);
  }
});

test("the day of the run comes from the run's own start and time zone, never from a guess", () => {
  const start = skill.indexOf("## The day you work for");
  assert.ok(start >= 0);
  const text = skill.slice(start, skill.indexOf("## Check before you start"));
  assert.match(text, /`agent_run_get` with `runId` set to `cinatra_run_id`/);
  assert.match(text, /`startedAt` is the moment this run started, in UTC/);
  assert.match(text, /`agent_run_trigger_get` with the same `runId`/);
  assert.match(text, /When the answer is `null`, the run has no schedule: use UTC/);
  assert.match(text, /When a call answers an error or `startedAt` is empty, the check fails/);
  assert.match(text, /never guess it/);
});

// Breaks if the day is read off the UTC date: near midnight that is the day before or after.
test("the day of the run is the date of its start in the run's time zone, not in UTC", () => {
  const start = skill.indexOf("## The day you work for");
  const text = skill.slice(start, skill.indexOf("## Check before you start"));
  assert.match(text, /`timezone` is the time zone of the run/);
  assert.match(text, /The day is the calendar date of `startedAt` in that time zone, in the form YYYY-MM-DD/);
  const example = text.match(/For example, `([^`]+)` is the day `([^`]+)` in `([^`]+)`/);
  assert.ok(example, "the skill shows the conversion with an example");
  const [, startedAt, day, timeZone] = example;
  const dayIn = (zone) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(startedAt));
  assert.equal(day, dayIn(timeZone));
  assert.notEqual(day, dayIn("UTC"), "the example crosses midnight");
});

// Breaks if CHECK refuses a repeat that has no date, or never looks its day up: the
// date tests above read the conversion alone, not that CHECK uses it.
test("CHECK accepts a blank as_of and then finds the day of the run", () => {
  const rules = skill.slice(skill.indexOf("## Check before you start"), skill.indexOf("## Tools"));
  assert.match(rules, /Only in CHECK may `as_of` be blank: then the day of the run is found as The day you work for section says/);
  const recipe = skill.slice(skill.indexOf("### CHECK"), skill.indexOf("### WORKSPACE"));
  assert.match(recipe, /When `as_of` is blank, find the day of this run as The day you work for section says/);
});

test("read the stored binding before any workspace request", () => {
  const read = nodes.read_binding;
  assert.equal(read.component_type, "ApiNode");
  assert.equal(read.url, PASSTHROUGH);
  assert.equal(read.data.tool, "objects_list");
  assert.deepEqual(read.data.input, { type: BINDING_TYPE, externalIds: ["project-binding:{{ project_ref }}"] });
  assert.equal(read.data.agent_run_id, "{{ cinatra_run_id }}");
  assert.deepEqual(read.outputs.map(o => o.title), ["items"]);
  assert.ok(fed("start", "project_ref", "read_binding", "project_ref"));
  assert.ok(fed("start", "cinatra_run_id", "read_binding", "cinatra_run_id"));
  assert.deepEqual(toStep("read_binding"), ["agent_check"]);
  assert.equal(nodes.agent_check.component_type, "PluginTemplateNode");
  assert.ok(fed("read_binding", "items", "agent_check", "items"));
  for (const key of ["project_ref", "tool_agent"]) assert.ok(fed("start", key, "agent_check", key));
  assert.deepEqual(toStep("agent_check"), ["agent_gate"]);
  assert.ok(fed("agent_check", "output", "agent_gate", "check"));
  assert.deepEqual(nodes.agent_gate.mapping, { ok: "ok" });
  assert.deepEqual(toStep("agent_gate", "ok"), ["read_workspace"]);
  assert.deepEqual(toStep("agent_gate", "default"), ["agent_refused"]);
  assert.ok(fed("agent_check", "output", "agent_refused", "sentence"));
  assert.equal(nodes.agent_refused.data.tool, "run_refuse");
  assert.deepEqual(nodes.agent_refused.data.input, { sentence: "{{ sentence }}" });
  assert.deepEqual(toStep("agent_refused"), ["end"]);
});

function beforeWorkspace(items, tool_agent = runOf.tool_agent) {
  const result = renderTemplate(nodes.agent_check.template, { items, project_ref: runOf.project_ref, tool_agent });
  const [next] = toStep("agent_gate", nodes.agent_gate.mapping[result] ?? "default");
  if (result === "ok") assert.equal(next, "read_workspace");
  else assert.deepEqual([...reachableFrom(next)], ["agent_refused", "end"]);
  return result;
}

test("another tool agent is refused without starting it", () => {
  const other = "@cinatra-ai/jira-agent";
  const sentence = beforeWorkspace([{ data: stored }], other);
  assert.match(sentence, /^The project acme-launch is bound to .*; it never moves to another one\.$/);
  assert.equal(sentence, check(false, stored, { ...runOf, tool_agent: other }));
});

test("an absent binding or matching agent allows the workspace request", () => {
  assert.equal(beforeWorkspace([]), "ok");
  assert.equal(beforeWorkspace([{ data: stored }]), "ok");
});

test("a failed read or missing text tool agent stops before the workspace request", () => {
  for (const items of [null, {}, "", "[]", 42, [null], [{}], [{ data: {} }], [{ data: { toolAgent: 42 } }], [{ data: { toolAgent: " " } }]]) {
    assert.equal(beforeWorkspace(items), "The project binding could not be read. Nothing was changed.");
  }
});

test("workspace refusals distinguish long names with the same prefix", () => {
  const prefix = "🌐".repeat(100);
  for (const suffix of ["", prefix]) {
    const sentence = check(false, { ...stored, toolWorkspace: prefix + "A" + suffix }, { ...runOf, workspace: prefix + "B" + suffix });
    assert.match(sentence, /^This project belongs to the workspace .*A.*, but its tool now points to .*B.*\. Nothing was changed\.$/);
    assert.ok(sentence.length <= SENTENCE_MAX);
  }
});

test("the binding save comes after the workspace read and before setup", () => {
  assert.deepEqual(toStep("read_workspace"), ["workspace_check"]);
  assert.deepEqual(toStep("workspace_check"), ["workspace_gate"]);
  assert.deepEqual(toStep("workspace_gate", "ok"), ["bind_project"]);
  assert.deepEqual(toStep("bind_project"), ["bind_check"]);
  assert.deepEqual(toStep("bind_check"), ["bind_gate"]);
  assert.deepEqual(nodes.bind_gate.mapping, { ok: "ok" });
  assert.deepEqual(toStep("bind_gate", "ok"), ["read_project"]);
  assert.deepEqual(toStep("bind_gate", "default"), ["bind_refused"]);
  const into = flow.control_flow_connections.filter((e) => e.to_node.$component_ref === "read_project");
  assert.deepEqual(into.map((e) => e.from_node.$component_ref), ["bind_gate"], "read_project has no other way in");
});

test("every run saves the binding record only if it is absent, without a model", () => {
  const step = nodes.bind_project;
  assert.equal(step.component_type, "ApiNode");
  assert.equal(step.url, PASSTHROUGH);
  assert.equal(step.data.tool, "objects_save");
  assert.deepEqual(step.data.input, {
    typeHint: BINDING_TYPE,
    ifAbsent: true,
    rawData: {
      externalId: "project-binding:{{ project_ref }}",
      projectRef: "{{ project_ref }}",
      templateArtifactId: "{{ template_artifact_id }}",
      toolWorkspace: "{{ workspace }}",
      toolAgent: "{{ tool_agent }}",
      projectManager: PM,
    },
  });
  assert.equal(step.data.agent_run_id, "{{ cinatra_run_id }}");
  assert.equal(step.data.result_input_passthrough, undefined, "the answer is the stored record, not an echo of the input");
  assert.equal(step.metadata.cinatra.riskClass, "write");
  assert.equal(step.metadata.cinatra.publishes, false);
  assert.deepEqual(step.outputs.map((o) => o.title), ["isNew", "data"]);
  assert.deepEqual(step.outputs.find((o) => o.title === "data").default, {}, "a first save answers no data");
  for (const input of ["project_ref", "template_artifact_id", "tool_agent"]) {
    assert.ok(fed("start", input, "bind_project", input), `start ${input} -> bind_project`);
  }
});

test("the check passes the first save and a stored binding that equals the run's own", () => {
  assert.equal(check(true, {}), "ok");
  assert.equal(check(false, stored), "ok");
  for (const output of ["isNew", "data"]) assert.ok(fed("bind_project", output, "bind_check", output), `${output} -> bind_check`);
  for (const input of ["project_ref", "template_artifact_id", "tool_agent"]) {
    assert.ok(fed("start", input, "bind_check", input), `start ${input} -> bind_check`);
  }
  assert.ok(fed("bind_check", "output", "bind_gate", "check"));
});

test("the check refuses another template item, tool agent, project manager or project in one plain sentence", () => {
  for (const [what, data] of [
    ["template item", { ...stored, templateArtifactId: "tmpl-2" }],
    ["tool agent", { ...stored, toolAgent: "@cinatra-ai/jira-agent" }],
    ["project manager", { ...stored, projectManager: "@cinatra-ai/other-manager-agent" }],
    ["project", { ...stored, projectRef: "acme-other" }],
  ]) {
    const sentence = check(false, data);
    assert.notEqual(sentence, "ok", `another ${what} is refused`);
    assert.match(sentence, /^The project acme-launch is bound to /, what);
    assert.match(sentence, /; it never moves to another one\.$/, what);
    assert.ok(!/[\r\n]/.test(sentence), "one line");
  }
});

test("the refusal fits the bounds of a stated refusal at the largest values", () => {
  const big = "x".repeat(64);
  const workspace = "🌐".repeat(SENTENCE_MAX);
  const run = { workspace, project_ref: big, template_artifact_id: big, tool_agent: `@cinatra-ai/${"t".repeat(52)}` };
  const data = { ...stored, toolWorkspace: workspace, projectRef: big, templateArtifactId: big, toolAgent: run.tool_agent };
  const refusals = [
    [check(false, { ...data, projectManager: `@cinatra-ai/${"m".repeat(52)}` }, run), "The project "],
    [check(false, { ...data, toolWorkspace: "" }, run), "This project has no recorded workspace."],
    [check(false, { ...data, toolWorkspace: workspace + "1" }, run), "This project belongs to the workspace 🌐"],
    [renderTemplate(nodes.workspace_check.template, { workspace: "", summary: workspace }),
      "The workspace of the project tool could not be read. Nothing was changed. 🌐"],
  ];
  for (const [sentence, prefix] of refusals) {
    assert.ok(sentence.startsWith(prefix), sentence);
    assert.ok(sentence.length <= SENTENCE_MAX, `${prefix} (${sentence.length} characters)`);
  }
});

test("a refused binding fails the run with the check's sentence, through the stated refusal", () => {
  const step = nodes.bind_refused;
  assert.equal(step.component_type, "ApiNode");
  assert.equal(step.url, PASSTHROUGH);
  assert.equal(step.data.tool, "run_refuse");
  assert.deepEqual(step.data.input, { sentence: "{{ sentence }}" });
  assert.ok(fed("bind_check", "output", "bind_refused", "sentence"));
  assert.deepEqual(toStep("bind_refused"), ["end"]);
});

test("the skill states the binding, and that the project manager never gets past it", () => {
  assert.match(skill, /## The project binding/);
  assert.match(skill, /saves the project binding record only if it is absent/);
  assert.match(skill, /Only a run whose CHECK phase answered `ok` saves it/);
  assert.match(skill, /refuses the run before set-up/);
  assert.match(skill, /Never start a project again under another project reference to get past a binding: a person decides/);
});

test("each workspace read feeds the check, save and comparison", () => {
  for (const name of ["tool_agent", "project_ref", "cinatra_run_id"]) assert.ok(fed("start", name, "read_workspace", name));
  for (const id of ["workspace_check", "bind_project", "bind_check"]) {
    assert.ok(fed("read_workspace", "workspace", id, "workspace"));
  }
  assert.ok(fed("read_workspace", "summary", "workspace_check", "summary"));
  assert.equal(nodes.workspace_check.component_type, "PluginTemplateNode");
  assert.ok(fed("workspace_check", "output", "workspace_gate", "check"));
  assert.deepEqual(nodes.workspace_gate.mapping, { ok: "ok" });
  assert.deepEqual(toStep("workspace_gate", "default"), ["workspace_refused"]);
  assert.ok(fed("workspace_check", "output", "workspace_refused", "sentence"));
  assert.equal(nodes.workspace_refused.data.tool, "run_refuse");
  assert.deepEqual(toStep("workspace_refused"), ["end"]);
});

test("an unreadable workspace stops before saving and includes only a nonblank text summary", () => {
  const read = (workspace, summary) => renderTemplate(nodes.workspace_check.template, { workspace, summary });
  const reason = "The workspace of the project tool could not be read. Nothing was changed.";
  for (const value of ["", "  ", null, 42, {}]) {
    assert.equal(read(value, value), reason);
    assert.equal(read(value, "Access denied."), reason + " Access denied.");
  }
});

test("repeat setup reaches the setup request only in the recorded workspace", () => {
  for (const workspace of ["old", "new"]) {
    assert.equal(renderTemplate(nodes.workspace_check.template, { workspace, summary: null }), "ok");
    const result = check(false, stored, { ...runOf, workspace });
    const [next] = toStep("bind_gate", nodes.bind_gate.mapping[result] ?? "default");
    if (workspace === "old") {
      assert.equal(next, "read_project");
    } else {
      assert.equal(result, "This project belongs to the workspace old, but its tool now points to new. Nothing was changed.");
      assert.equal(next, "bind_refused");
      assert.ok(!reachableFrom(next).has("read_project"));
      assert.ok(!reachableFrom(next).has("tick"));
    }
  }
});

test("a partial record after saving fails the binding comparison", () => {
  assert.equal(check(false, { toolWorkspace: "old" }), "The project binding could not be read. Nothing was changed.");
});

test("a stored binding must already name its workspace", () => {
  const { toolWorkspace, ...missing } = stored;
  for (const data of [missing, {}, null, { ...stored, toolWorkspace: "  " }, { ...stored, toolWorkspace: 42 }]) {
    assert.equal(check(false, data), "This project has no recorded workspace. Nothing was changed.");
  }
});
