import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the PM seat manifest declares the pm-work-store capability at requirement required (the seat predicate)", () => {
  // Mirror of the host's agentManifestDeclaresPmSeat (src/lib/
  // project-template-resolve.ts): the seat is conferred ONLY by a REQUIRED
  // pm-work-store consumes entry; optional does not confer it.
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const consumes = pkg.cinatra?.consumes;
  assert.ok(Array.isArray(consumes), "cinatra.consumes must be an array");
  const seat = consumes.find((c) => c?.primitive === "pm-work-store");
  assert.ok(seat, "the PM agent must consume pm-work-store");
  assert.equal(seat.requirement, "required");
  // Provider-neutral BY DESIGN: no worker/provider edges on the generic agent.
  assert.deepEqual(pkg.cinatra.dependencies, []);
});
