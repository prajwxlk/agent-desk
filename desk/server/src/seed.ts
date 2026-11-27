/**
 * Sample data from the design boards, written into Native through repo.ts.
 *
 * "Rebuild the pricing page" carries the full detail of design B1. The other
 * five cards are the rest of the Home board, with enough detail to open.
 * Sample records carry desk.sample, and `--reset` archives them.
 */
import type { DeskRepo, ItemRow } from "./native/repo.ts";

export type PricingState = "asking" | "working" | "finished";

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

export async function seedSampleData(repo: DeskRepo, opts: { pricingState?: PricingState; log?: (s: string) => void } = {}) {
  const log = opts.log ?? (() => {});
  const st: PricingState = opts.pricingState ?? "asking";
  await repo.ensureRoots();

  const existing = (await repo.listSessions()).filter((s) => s.sample);
  if (existing.length) {
    log(`Sample data already present (${existing.length} sessions). Use --reset to replace it.`);
    return { created: false };
  }

  // ---------------------------------------------------------------- projects
  const known = await repo.listProjects();
  const project = async (name: string, slug: string) =>
    known.find((p) => p.source === "sample" && p.name === name) ??
    repo.createProject({ name, path: `projects/${slug} (sample)`, source: "sample" });
  const rank = await project("RankHive", "rankhive");
  const bench = await project("native-benchmark", "native-benchmark");
  const site = await project("Portfolio site", "portfolio-site");
  log("projects: RankHive, native-benchmark, Portfolio site");

  // ---------------------------------------------------------------- notes
  await repo.createNote({ title: "How I like answers structured", body: "Lead with the decision. Then one line on why. Keep options to three.", scope: "all", sample: true });
  await repo.createNote({ title: "Pricing notes", body: "Prices are unchanged in this release. Starter $9, Pro $19, Team $49 a month. Annual is two months free.", scope: "project", projectId: rank.id, sample: true });
  await repo.createNote({ title: "Brand colours", body: "Ink #171717 on white. One accent only: the recommended plan's border.", scope: "project", projectId: rank.id, sample: true });
  await repo.createNote({ title: "Benchmark method", body: "Three runs per question. Report the median and the spread, never a single run.", scope: "project", projectId: bench.id, sample: true });

  // ---------------------------------------------------------------- c1: Rebuild the pricing page (B1)
  const pricingAgo = st === "asking" ? 40 : st === "working" ? 30 : 50;
  const pricing = await repo.createSession({
    projectId: rank.id,
    title: "Rebuild the pricing page",
    task: "Rebuild the pricing page so the three plans are easy to compare. Keep the prices as they are.",
    place: "worktree",
    cwd: "projects/rankhive/.claude/worktrees/pricing",
    lifecycle: st === "finished" ? "completed" : st === "asking" ? "blocked" : "in_progress",
    createdAt: ago(pricingAgo),
    sample: {
      state: st === "finished" ? "finished" : st === "working" ? "working" : "asking",
      activity:
        st === "working"
          ? ["Edit src/pricing/BillingToggle.tsx", "Bash npm test -- pricing", "Read src/pricing/plans.ts", "Edit src/pricing/PlanCard.tsx"]
          : undefined,
    },
    finishedAt: st === "finished" ? ago(4) : undefined,
    summary:
      st === "finished"
        ? "All four tasks are done and tests pass. Check the before and after on the right, then decide. It also fixed one thing you did not ask for and parked another."
        : undefined,
    prUrl: st === "finished" ? "https://github.com/rankhive/site/pull/221" : undefined,
    tests: st === "finished" ? "pass" : undefined,
  });
  await repo.setGoal(pricing.id, "Make the three plans comparable at a glance, so a visitor can pick one without scrolling.", [
    { text: "Plans sit side by side and share the same rows", met: true },
    { text: "The recommended plan is marked", met: true },
    { text: "The toggle works and remembers the choice", met: st === "finished" },
    { text: "The page reads well at phone width", met: st === "finished" },
  ]);
  const t1 = await repo.createItem({
    sessionId: pricing.id, origin: "asked", title: "Plan cards side by side", lifecycle: "completed", position: 1,
    files: ["src/pricing/PlanCard.tsx", "src/pricing/plans.ts", "src/pricing/Pricing.tsx"], visible: true,
  });
  await repo.createItem({
    sessionId: pricing.id, origin: "asked", title: "Shared feature rows", lifecycle: "completed", position: 2,
    files: ["src/pricing/FeatureRows.tsx", "src/pricing/plans.ts"], visible: true,
  });
  const toggle = await repo.createItem({
    sessionId: pricing.id, origin: "asked", title: "Monthly and annual toggle", position: 3, visible: true,
    lifecycle: st === "finished" ? "completed" : st === "working" ? "in_progress" : "blocked",
    files: st === "finished" ? ["src/pricing/BillingToggle.tsx", "src/pricing/Pricing.tsx"] : [],
    doing: "Building the monthly and annual toggle",
    approach: "It is adding a switch above the plan cards and wiring both sets of prices to it. Annual shows first, as you answered.",
  });
  const phone = await repo.createItem({
    sessionId: pricing.id, origin: "asked", title: "Phone layout", position: 4, visible: true,
    lifecycle: st === "finished" ? "completed" : "open",
    files: st === "finished" ? ["src/pricing/Pricing.module.css", "src/pricing/PlanCard.tsx"] : [],
  });
  await repo.createItem({
    sessionId: pricing.id, origin: "found", title: "Wrong price in the footer", lifecycle: "completed", fixed: true,
    found: "The footer said Pro costs $29. The plan card says $19.", did: "Changed the footer to $19. 1 file.", during: "Plan cards side by side",
    files: ["src/components/Footer.tsx"],
  });
  await repo.createItem({
    sessionId: pricing.id, origin: "found", title: "Old plan names in the FAQ", lifecycle: "open", fixed: false, during: "Plan cards side by side",
    goal: "Make the FAQ use the current plan names.",
    description: "Three answers still say Basic and Premium. It would update the wording and check the links to the pricing page.",
  });
  await repo.createItem({
    sessionId: pricing.id, origin: "suggested", title: "Add a phone-width test for the pricing page", lifecycle: "open",
    goal: "Catch layout breaks on small screens before release.",
    description: "It would add one browser test that loads the pricing page at phone width and checks that the three plans stack.",
  });
  await repo.createItem({
    sessionId: pricing.id, origin: "suggested", title: "Compare upgrade clicks before and after release", lifecycle: "open",
    goal: "Learn whether the new page gets more people to upgrade.",
    description: "It would chart upgrade clicks for the two weeks before and after release, from your analytics.",
  });
  const q = await repo.createQuestion(pricing.id, {
    question: "Show annual prices by default?",
    context: "The page opens on monthly prices today. Opening on annual shows the lower number first, but some visitors may feel misled when they switch.",
    options: [
      { title: "Default to annual", consequence: "Shows the lower number first.", recommended: true },
      { title: "Keep monthly", consequence: "No change for returning visitors." },
      { title: "Show me both first", consequence: "It captures both versions for you to compare." },
    ],
    changeId: toggle.id,
    askedAt: ago(st === "asking" ? 12 : 25),
  });
  if (st !== "asking") await repo.answerQuestion(q.id, "Default to annual");
  await repo.saveShot({ sessionId: pricing.id, changeId: t1.id, label: "Plan cards", when: "before", sample: "paragraphs" });
  await repo.saveShot({ sessionId: pricing.id, changeId: t1.id, label: "Plan cards", when: "after", sample: "cards" });
  await repo.saveShot({ sessionId: pricing.id, changeId: toggle.id, label: "Monthly and annual toggle", when: "before", sample: "cards" });
  if (st === "finished") {
    await repo.saveShot({ sessionId: pricing.id, changeId: toggle.id, label: "Monthly and annual toggle", when: "after", sample: "toggle" });
    await repo.saveShot({ sessionId: pricing.id, changeId: phone.id, label: "Phone layout", when: "before", sample: "phone-squeezed" });
    await repo.saveShot({ sessionId: pricing.id, changeId: phone.id, label: "Phone layout", when: "after", sample: "phone-stacked" });
  }
  await repo.createNote({ title: "Plan limits table", body: "Starter: 1 site, 500 keywords. Pro: 5 sites, 5,000 keywords. Team: 20 sites, 25,000 keywords.", scope: "session", sessionId: pricing.id, sample: true });
  log(`session: Rebuild the pricing page (${st})`);

  // ---------------------------------------------------------------- c2: cheaper model (needs you, cloud)
  const model = await repo.createSession({
    projectId: rank.id, title: "Switch the summariser to a cheaper model", place: "cloud", lifecycle: "blocked",
    task: "Find out whether the summariser can move to a cheaper model without losing accuracy, and switch if it can.",
    createdAt: ago(240), sample: { state: "asking" },
  });
  await repo.setGoal(model.id, "Cut summarising cost without losing accuracy.", [
    { text: "Both models answer the same 80 questions", met: true },
    { text: "Accuracy stays within one point", met: true },
    { text: "The summariser runs on the cheaper model", met: false },
  ]);
  await repo.createItem({ sessionId: model.id, origin: "asked", title: "Run the eval on 80 questions", lifecycle: "completed", position: 1, files: ["evals/summariser.ts"], visible: false });
  await repo.createItem({ sessionId: model.id, origin: "asked", title: "Chart both models side by side", lifecycle: "completed", position: 2, files: ["evals/report.md"], visible: false, note: "Eval chart ready" });
  const swap = await repo.createItem({ sessionId: model.id, origin: "asked", title: "Switch the model", lifecycle: "blocked", position: 3, visible: false });
  await repo.createQuestion(model.id, {
    question: "Switch now, or run a bigger eval first?",
    context: "On 80 questions the cheaper model scored 91% against 92% and costs a third as much. A bigger eval would take about two hours.",
    options: [
      { title: "Switch now", consequence: "Saves about two thirds of the cost from today.", recommended: true },
      { title: "Run 400 questions first", consequence: "About two hours. Switches only if accuracy holds." },
      { title: "Keep the current model", consequence: "No change. The eval stays for later." },
    ],
    changeId: swap.id,
    askedAt: ago(180),
  });

  // ---------------------------------------------------------------- c3: benchmark (needs you: permission)
  const benchS = await repo.createSession({
    projectId: bench.id, title: "Re-run the benchmark with 3 runs per question", place: "here", lifecycle: "in_progress",
    task: "Re-run the benchmark with three runs per question and report the spread.",
    createdAt: ago(4),
    sample: { state: "blocked", line: "Permission: wants to run a shell command. Approve it in Claude Code." },
  });
  await repo.setGoal(benchS.id, "Check whether the two-step gap is real or noise from one run per question.", [
    { text: "Every model has three runs per question", met: false },
    { text: "The report shows the median and the spread", met: false },
  ]);
  for (const [i, title, lc] of [
    [1, "Runs for model 1", "completed"],
    [2, "Runs for model 2", "completed"],
    [3, "Runs for models 3 to 5", "blocked"],
    [4, "Results table and chart", "open"],
  ] as const)
    await repo.createItem({ sessionId: benchS.id, origin: "asked", title, lifecycle: lc, position: i, visible: false });

  // ---------------------------------------------------------------- c4: signup email (running)
  const email = await repo.createSession({
    projectId: rank.id, title: "Fix the signup email on mobile", place: "worktree", lifecycle: "in_progress",
    task: "The welcome email is unreadable on phones. Fix it.",
    createdAt: ago(6),
    sample: { state: "working", activity: ["checking the layout at phone width", "Bash npm run email:preview", "Edit emails/welcome.mjml"] },
  });
  await repo.setGoal(email.id, "Make the welcome email readable on small screens.", [
    { text: "Text is at least 16 px on a phone", met: true },
    { text: "The button fits without scrolling sideways", met: true },
    { text: "Looks right in Gmail, Apple Mail and Outlook", met: false },
  ]);
  const emailItems: Array<[string, ItemRow["lifecycle"], string[]]> = [
    ["Find what breaks at phone width", "completed", []],
    ["Stack the header and the button", "completed", ["emails/welcome.mjml"]],
    ["Raise the body text size", "completed", ["emails/welcome.mjml", "emails/theme.mjml"]],
    ["Check the layout at phone width", "in_progress", []],
  ];
  let pos = 1;
  for (const [title, lc, files] of emailItems)
    await repo.createItem({ sessionId: email.id, origin: "asked", title, lifecycle: lc, files, position: pos++, visible: true, doing: lc === "in_progress" ? "Checking the email at phone width" : undefined, approach: lc === "in_progress" ? "It is opening the email preview at 375 px and comparing it with the before picture." : undefined });
  await repo.createItem({ sessionId: email.id, origin: "found", title: "Broken unsubscribe link", lifecycle: "completed", fixed: true, found: "The unsubscribe link pointed at the old domain.", did: "Fixed a broken unsubscribe link it found on the way. 1 file.", files: ["emails/footer.mjml"] });

  // ---------------------------------------------------------------- c5: case study (running, cloud)
  const caseS = await repo.createSession({
    projectId: site.id, title: "Add a case study page", place: "cloud", lifecycle: "in_progress",
    task: "Write up the benchmark project as a case study page.",
    createdAt: ago(20), sample: { state: "working", activity: ["drafting the page layout"] },
  });
  await repo.setGoal(caseS.id, "Write up the benchmark project as a case study.", [
    { text: "The page has a route and appears in the menu", met: true },
    { text: "It tells the story in under 600 words", met: false },
  ]);
  await repo.createItem({ sessionId: caseS.id, origin: "asked", title: "Create the page and its route", lifecycle: "completed", position: 1, files: ["app/work/benchmark/page.tsx"] });
  await repo.createItem({ sessionId: caseS.id, origin: "asked", title: "Draft the page layout", lifecycle: "in_progress", position: 2, doing: "Drafting the page layout", approach: "It is laying out the story from your notes: problem, method, result." });
  await repo.createItem({ sessionId: caseS.id, origin: "asked", title: "Write the copy", lifecycle: "open", position: 3 });

  // ---------------------------------------------------------------- c6: keyword import (review)
  const imp = await repo.createSession({
    projectId: rank.id, title: "Speed up keyword import", place: "worktree", lifecycle: "completed",
    task: "Large keyword files freeze the import page. Make import fast.",
    createdAt: ago(95), sample: { state: "finished" },
    finishedAt: ago(60), prUrl: "https://github.com/rankhive/site/pull/214", tests: "pass",
    summary: "All four tasks are done and tests pass. Import now streams the file in chunks, so a 200,000 row file loads without freezing the page.",
  });
  await repo.setGoal(imp.id, "Import large keyword files without the page freezing.", [
    { text: "A 200,000 row file imports without freezing", met: true },
    { text: "Progress shows while it imports", met: true },
  ]);
  const impItems: Array<[string, string[]]> = [
    ["Stream the file in chunks", ["src/import/stream.ts", "src/import/parse.ts"]],
    ["Show progress while importing", ["src/import/Progress.tsx"]],
    ["Move parsing off the main thread", ["src/import/worker.ts"]],
    ["Test with a 200,000 row file", ["tests/import.spec.ts"]],
  ];
  pos = 1;
  const impRows: ItemRow[] = [];
  for (const [title, files] of impItems) impRows.push(await repo.createItem({ sessionId: imp.id, origin: "asked", title, lifecycle: "completed", files, position: pos++, visible: title.startsWith("Show") || title.startsWith("Stream") }));
  await repo.saveShot({ sessionId: imp.id, changeId: impRows[0]!.id, label: "Import page", when: "before", sample: "paragraphs" });
  await repo.saveShot({ sessionId: imp.id, changeId: impRows[0]!.id, label: "Import page", when: "after", sample: "cards" });
  await repo.saveShot({ sessionId: imp.id, changeId: impRows[1]!.id, label: "Progress bar", when: "before", sample: "cards" });
  await repo.saveShot({ sessionId: imp.id, changeId: impRows[1]!.id, label: "Progress bar", when: "after", sample: "toggle" });

  log("sessions: 6 sample sessions written to Native");
  return { created: true, pricingId: pricing.id };
}
