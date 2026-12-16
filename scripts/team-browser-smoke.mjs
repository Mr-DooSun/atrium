// Browser-level acceptance test for the disposable --hold-ui daemon only.
// Run after scripts/team-isolated-smoke.mjs <ref> --archive-rpc --hold-ui prints UI READY and UI HOME.
// Usage: ATRIUM_PLAYWRIGHT_DIR=/tmp/... node scripts/team-browser-smoke.mjs <url> <fixture-home> <artifact-dir>
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

const [uri, homeArg, artifactArg] = process.argv.slice(2);
if (!uri || !homeArg || !artifactArg || !process.env.ATRIUM_PLAYWRIGHT_DIR) {
  throw new Error("Specify the isolated fixture URL, UI HOME, artifact directory, and ATRIUM_PLAYWRIGHT_DIR.");
}
const origin = new URL(uri);
const home = await realpath(homeArg);
const temp = await realpath(tmpdir());
assert.equal(origin.protocol, "http:");
assert.equal(origin.hostname, "127.0.0.1");
assert.ok(origin.port && origin.port !== "6767");
assert.equal(origin.pathname, "/");
assert.equal(dirname(home), temp);
assert.match(basename(home), /^atrium-team-smoke-/);
const config = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
assert.equal(config.daemon.listen, origin.host);
assert.equal(config.daemon.relay.enabled, false);
assert.equal(config.agents.providers.claude.enabled, false);
assert.equal(config.agents.providers.codex.enabled, false);
assert.ok(config.agents.providers["fixture-a"].command.some(value => value.endsWith("team-echo-agent.cjs")));
assert.ok(config.agents.providers["fixture-b"].command.some(value => value.endsWith("team-echo-agent.cjs")));
const hostId = (await readFile(join(home, "server-id"), "utf8")).trim();
assert.ok(hostId);
const uiFixture = await readFile(join(home, "ui-fixture.json"), "utf8").then(JSON.parse).catch(() => null);
if (uiFixture?.archiveRpc !== true) {
  throw new Error("Browser smoke requires --archive-rpc --hold-ui to create an assigned Reviewer session. Restart the isolated harness with both flags and use the new UI READY URL and UI HOME.");
}
const out = resolve(artifactArg);
await mkdir(out, { recursive: true });
const require = createRequire(join(resolve(process.env.ATRIUM_PLAYWRIGHT_DIR), "package.json"));
const { chromium } = require("playwright-core");
const browser = await chromium.launch({
  executablePath: process.env.ATRIUM_CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: true,
});
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: "dark", locale: "ko-KR" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
const btn = name => page.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true });
const exactText = name => page.getByText(name, { exact: true }).filter({ visible: true });
const row = name => page.getByTestId("team-directory-row").filter({ hasText: name }).filter({ visible: true }).first();
const mapCard = name => page.getByTestId("team-map-card").filter({ hasText: name }).filter({ visible: true }).first();
const view = name => page.getByRole("tab", { name, exact: true }).click();
const visibleTestId = id => page.getByTestId(id).filter({ visible: true }).last();
const graph = visibleTestId("team-node-graph");
const shot = async name => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, name + ".png") });
  console.log("PASS:", name);
};
const directory = async () => {
  await btn("에이전트 팀").click();
  await page.getByRole("tab", { name: "목록", exact: true }).waitFor({ timeout: 20_000 });
  await view("목록");
  await row("fixture-ui-active").waitFor({ timeout: 20_000 });
  assert.ok(page.url().includes(hostId + "/plugin/atrium-dev/surface/team-directory"));
};
const openTeam = async name => {
  await row(name).getByRole("button", { name: new RegExp(name) }).first().click();
  await graph.waitFor({ timeout: 20_000 });
};
// Session details are a modal at narrow widths and a side panel beside the map on wide screens.
const closeModal = async () => {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  const close = page.locator("#overlay-root").getByRole("button", { name: "닫기", exact: true });
  if (await close.count()) await close.click();
  const panel = btn("상세 닫기");
  if (await panel.count()) await panel.first().click();
};
const send = async (role, message) => {
  await graph.getByRole("button", { name: role }).first().click();
  await page.getByRole("textbox", { name: "세션에 보낼 메시지", exact: true }).fill(message);
  await btn("메시지 보내기").click();
  await page.waitForTimeout(200);
  await closeModal();
};

try {
  await page.goto(origin.href);
  await btn("허용").click({ timeout: 25_000 });
  await btn("설정").click();
  await exactText("사이드바").first().click();
  await btn("보기: 기본 보기").click();
  await exactText("Atrium Dev").click();
  await btn("뒤로").click();
  await directory();
  const name = await row("Atrium UX browser fixture").count() ? "Atrium UX browser fixture " + Date.now().toString(36) : "Atrium UX browser fixture";
  await shot("01-directory");
  await page.getByRole("tab", { name: /종료됨/ }).click();
  // Secondary actions are in each row's ⋯ menu.
  await row("fixture-unmerged").getByRole("button", { name: /더 보기/ }).click();
  await page.getByRole("menuitem", { name: "워크트리 확인", exact: true }).click();
  await page.waitForTimeout(750);
  await shot("02-history-inspection");
  await page.getByRole("tab", { name: /현재 팀/ }).click();
  await openTeam("fixture-ui-active");
  await graph.getByRole("button", { name: /Reviewer/ }).click();
  // Only the opened details count: the map node shows the same task text.
  await page.locator('[data-testid="team-session-inspector"], #overlay-root').getByText("Review sample source", { exact: true }).filter({ visible: true }).first().waitFor();
  await shot("03-session-inspector");
  await closeModal();
  // Team actions other than the primary one are in the ⋯ menu named "팀 작업".
  await btn("팀 작업").click();
  await page.getByRole("menuitem", { name: "팀 일시 중단", exact: true }).click();
  await btn("팀 재개").waitFor({ timeout: 20_000 });
  await shot("04-paused");
  await btn("팀 재개").click();
  await btn("리드 대화 열기").waitFor({ timeout: 20_000 });
  await directory();
  await openTeam("fixture-ui-completion");
  await btn("완료 승인 및 종료").click();
  await shot("05-completion-confirmation");
  await btn("취소").click();
  await directory();
  await btn("새 팀").click();
  await page.getByRole("radio", { name: "fixture-repo", exact: true }).click();
  await shot("06-project-picker");
  await btn("팀 만들기").click();
  await visibleTestId("team-creation-progress").waitFor();
  await shot("07-goal");
  assert.equal(await btn("팀 구성 제안받기").isEnabled(), false);
  await page.getByRole("textbox", { name: "팀 목표", exact: true }).fill("Atrium UX browser fixture");
  if (name !== "Atrium UX browser fixture") {
    await btn("고급 설정").click();
    await page.getByRole("textbox", { name: "팀 이름", exact: true }).fill(name);
    await btn("고급 설정").click();
  }
  await visibleTestId("team-provider").getByRole("button").click();
  await exactText("fixture-a").click();
  await btn("팀 구성 제안받기").click();
  await shot("08-planning");
  const sidebarProgress = btn(name + " · 생성 중");
  const sidebarApproval = btn(name + " · 승인 대기");
  const projectHeader = btn(/^fixture-repo(?: ·|$)/);
  await sidebarProgress.waitFor();
  await projectHeader.click();
  await sidebarProgress.waitFor({ state: "hidden" });
  await btn(/^fixture-repo.*생성 중/).waitFor();
  await shot("08a-planning-sidebar-folded");
  await projectHeader.click();
  await sidebarProgress.waitFor();
  await btn("에이전트 팀").click();
  await view("맵");
  await mapCard(name).getByTestId("team-generating-spinner").waitFor();
  await mapCard(name).getByText("생성 중", { exact: true }).waitFor();
  await mapCard("fixture-ui-active").getByText("생성 완료", { exact: true }).waitFor();
  await shot("08b-planning-map");
  await page.setViewportSize({ width: 420, height: 900 });
  await mapCard(name).getByText("생성 중", { exact: true }).waitFor();
  await mapCard(name).scrollIntoViewIfNeeded();
  const cardBox = await mapCard(name).boundingBox();
  assert.ok(cardBox && cardBox.x >= 0 && cardBox.x + cardBox.width <= 420.5);
  await shot("08b-planning-map-compact");
  await view("목록");
  await row(name).getByTestId("team-generating-spinner").waitFor();
  await row(name).getByText(/생성 중/).waitFor();
  await shot("08c-planning-list-compact");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await sidebarApproval.waitFor({ timeout: 45_000 });
  await row(name).getByText("승인 대기", { exact: true }).waitFor();
  assert.equal(await row(name).getByTestId("team-generating-spinner").count(), 0);
  await sidebarApproval.click();
  const proposalOverview = visibleTestId("team-proposal-overview");
  await proposalOverview.getByText("Frontend engineer", { exact: true }).waitFor({ timeout: 45_000 });
  const box = await visibleTestId("team-creation-footer").boundingBox();
  assert.ok(box && box.y + box.height <= 1000.5);
  await shot("09-proposal");
  await page.setViewportSize({ width: 420, height: 900 });
  await page.waitForTimeout(500);
  const compactBox = await visibleTestId("team-creation-footer").boundingBox();
  assert.ok(compactBox && compactBox.y + compactBox.height <= 900.5);
  await shot("10-proposal-compact");
  await proposalOverview.getByRole("button", { name: /Reviewer ·/ }).click();
  await page.getByRole("textbox", { name: "지시 사항", exact: true }).fill("Review fixture work and verify the UI");
  assert.ok(!(await btn("팀 시작").count()) || !(await btn("팀 시작").isEnabled()), "Dirty proposal must not be approvable");
  await shot("11-role-edit");
  await btn("초안 저장").click();
  await btn("팀 시작").waitFor();
  await btn("팀 시작").click();
  await shot("12-approval-compact");
  await btn("팀 시작").last().click();
  await graph.waitFor({ timeout: 45_000 });
  await shot("13-team-started");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await sidebarApproval.waitFor({ state: "hidden" });
  await sidebarProgress.waitFor({ state: "hidden" });
  await page.waitForTimeout(500);
  for (const [message, role] of [["fixture ui reviewer", "Reviewer"], ["fixture ui designer", "Product designer"], ["fixture ui engineer", "Frontend engineer"]]) {
    await send(/팀장/, message);
    await graph.getByRole("button", { name: new RegExp(role) }).waitFor({ timeout: 20_000 });
  }
  await send(/Product designer/, "fixture ui nested");
  const reviewers = graph.getByRole("button", { name: /^Reviewer / });
  await reviewers.nth(1).waitFor({ timeout: 20_000 });
  const inspector = page.locator('[data-testid="team-session-inspector"], #overlay-root');
  for (const reviewer of await reviewers.all()) {
    await reviewer.click();
    const task = inspector.getByText("Verify nested delegation", { exact: true }).filter({ visible: true });
    if (await task.count()) break;
    await closeModal();
  }
  await inspector.getByText("Verify nested delegation", { exact: true }).filter({ visible: true }).waitFor();
  await closeModal();
  await shot("14-nested-map");
  await send(/Frontend engineer/, "fixture ui running");
  await graph.getByRole("button", { name: /Frontend engineer.*실행 중/ }).waitFor({ timeout: 15_000 });
  await shot("15-live-map");
  await graph.getByRole("button", { name: /Frontend engineer.*대기/ }).waitFor({ timeout: 20_000 });
  await shot("16-idle-map");
  await page.setViewportSize({ width: 420, height: 900 });
  await graph.scrollIntoViewIfNeeded();
  await shot("17-map-compact");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: "light" });
  await shot("18-map-light");
  assert.deepEqual(errors, [], "Browser console errors");
  console.log("PASS: Team browser smoke");
} catch (error) {
  await page.screenshot({ path: join(out, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
