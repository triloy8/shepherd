// Isolated web-ui-host only. No lifecycle action reaches the host.
async page => {
  const button = name => page.getByRole("button", { name, exact: true });
  const writes = [];
  let previous = "a".repeat(40);
  const deployedCommit = "b".repeat(40);
  await page.route("**/api/host", route => route.fulfill({ json: {
    available: true, instanceId: "fixture", startedAt: new Date().toISOString(), runningCommit: deployedCommit,
    checkout: { deployedCommit, matchingRemoteRefs: ["origin/main"], rollbackCommit: previous, deploymentInProgress: false }
  } }));
  await page.route("**/api/host/actions", route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    return route.fulfill({ status: 202, json: { id: body.requestId, phase: "validating", action: body.action } });
  });
  await page.route("**/api/conversations", route => route.fulfill({ json: { conversations: [
    { id: "failed", threadId: "failed", project: "owner/finished", activity: "failed" },
    { id: "running", threadId: "running", project: "owner/active", activity: "running" }
  ] } }));
  await page.reload();
  await button("User · Control Centre").click();
  await button("Host controls").click();
  await button("Rollback").click();
  await button("Confirm rollback").waitFor();
  const blockers = page.locator(".centre-blockers button");
  await blockers.first().waitFor();
  if (await blockers.count() !== 1) throw Error("Completed work appeared as a blocker");
  previous = "c".repeat(40);
  await button("Refresh host status").click();
  await button("Confirm rollback").waitFor({ state: "hidden" });
  if (writes.length) throw Error("Unconfirmed rollback");
  await button("Rollback").click();
  const response = page.waitForResponse("**/api/host/actions");
  await button("Confirm rollback").click();
  await response;
  if (writes.length !== 1 || writes[0].action !== "rollback" || writes[0].commit !== previous ||
      writes[0].checkout !== deployedCommit || !writes[0].requestId) throw Error("Wrong rollback request");
  return "Active blockers, stale confirmation and exact rollback target passed";
}
