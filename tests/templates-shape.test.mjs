// Shape checks for the project templates under templates/. The shared extension
// conformance check reads only the package root, so these tests read the real
// template JSON and its paired package.json directly. No validator is imported.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATES = join(HERE, "..", "templates");
const FORMAT_VERSION = "cinatra.ai/project-template@1";

const readJson = (...parts) => JSON.parse(readFileSync(join(TEMPLATES, ...parts), "utf8"));
const loadTemplate = (name) => readJson(name, "cinatra", "project-template.json");
const loadManifest = (name) => readJson(name, "package.json");

test("every template parses, carries the exact format tag and matches its own package dependencies", () => {
  const names = readdirSync(TEMPLATES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  assert.ok(names.length > 0, "templates/ must hold at least one template");
  for (const name of names) {
    const t = loadTemplate(name);
    assert.equal(t.formatVersion, FORMAT_VERSION, `${name}: formatVersion`);
    const deps = loadManifest(name).cinatra.dependencies;
    for (const task of t.tasks.filter((x) => x.worker)) {
      const edge = deps.find((d) => d.packageName === task.worker.packageName);
      assert.ok(edge, `${name}: worker ${task.worker.packageName} must be a dependency of its package`);
      assert.deepEqual(
        edge.versionConstraint,
        task.worker.versionConstraint,
        `${name}: version of ${task.worker.packageName}`,
      );
    }
  }
});

test("the release-announcement BPMN re-cut shape: four tasks, the exact dependency chain, the exact day offsets", () => {
  const t = loadTemplate("release-announcement");
  assert.equal(t.id, "release-announcement");
  assert.equal(t.anchor.id, "target");
  assert.deepEqual(
    t.tasks.map((x) => x.id),
    ["kickoff", "blog", "legal", "announce"],
  );
  const byId = new Map(t.tasks.map((x) => [x.id, x]));
  assert.deepEqual(byId.get("kickoff").dependsOn ?? [], []);
  assert.deepEqual(byId.get("blog").dependsOn, ["kickoff"]);
  assert.deepEqual(byId.get("legal").dependsOn, ["blog"]);
  assert.deepEqual(byId.get("announce").dependsOn, ["legal"]);
  // P14D/P7D/P3D before + PT1H after (day granularity) -> -14/-7/-3/0.
  assert.equal(byId.get("kickoff").schedule.dueOffsetDays, -14);
  assert.equal(byId.get("blog").schedule.dueOffsetDays, -7);
  assert.equal(byId.get("legal").schedule.dueOffsetDays, -3);
  assert.equal(byId.get("announce").schedule.dueOffsetDays, 0);
  // Exactly ONE worker binding (the launch blog), role-keyed.
  const workers = t.tasks.filter((x) => x.worker);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].worker.role, "launch-blog-writer");
  assert.equal(workers[0].worker.packageName, "@cinatra-ai/blog-pipeline-agent");
  // Exactly ONE approval gate (legal), organization-level.
  const approvals = t.tasks.filter((x) => x.approval);
  assert.deepEqual(approvals.map((x) => x.id), ["legal"]);
  assert.equal(approvals[0].approval.id, "legal-signoff");
});

test("the blog-content BPMN re-cut shape: four tasks, the exact dependency chain, no calendar schedule", () => {
  const t = loadTemplate("blog-content");
  assert.equal(t.id, "blog-content");
  assert.equal(t.anchor.id, "target");
  assert.deepEqual(
    t.tasks.map((x) => x.id),
    ["review", "draft", "publish", "notify"],
  );
  const byId = new Map(t.tasks.map((x) => [x.id, x]));
  assert.deepEqual(byId.get("review").dependsOn ?? [], []);
  assert.deepEqual(byId.get("draft").dependsOn, ["review"]);
  assert.deepEqual(byId.get("publish").dependsOn, ["draft"]);
  assert.deepEqual(byId.get("notify").dependsOn, ["publish"]);
  // Event/dependency-gated, not calendar: no task carries a schedule.
  for (const task of t.tasks) assert.equal(task.schedule, undefined, `${task.id} must carry no schedule`);
  // Exactly ONE approval gate (review), organization-level, gating everything.
  const approvals = t.tasks.filter((x) => x.approval);
  assert.deepEqual(approvals.map((x) => x.id), ["review"]);
  assert.equal(approvals[0].approval.id, "publish-review");
  assert.equal(approvals[0].approval.assigneeRole, "organization");
  // Exactly ONE worker binding (the WordPress draft), role-keyed, BEHIND review.
  const workers = t.tasks.filter((x) => x.worker);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].id, "draft");
  assert.equal(workers[0].worker.role, "wordpress-draft-writer");
  assert.equal(workers[0].worker.packageName, "@cinatra-ai/blog-wordpress-publish-agent");
  assert.deepEqual(workers[0].dependsOn, ["review"]);
});
