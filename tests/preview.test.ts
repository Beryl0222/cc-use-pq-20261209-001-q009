import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Catalog } from "../src/catalog.js";
import { load, samples, temp, place } from "./fixtures.js";
import { availability } from "../src/flows.js";
import { inventory, trace } from "../src/reports.js";
import { scanFile } from "../src/recovery.js";
import { proofList } from "../src/evidence.js";
import { authorizationReport, previewList, sampleDetail, sitePreview } from "../src/preview.js";
import { siteReport } from "../src/dispatch.js";
import { InputError } from "../src/markup.js";

function expectCode(fn: () => unknown, code: string) {
  assert.throws(fn, (error: unknown) => error instanceof InputError && error.code === code, code);
}

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const catalogArg = ["--catalog", "samples/catalog.json"];
const runCli = (...args: string[]) =>
  JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8" }));

function sampleTag(
  sku = "Atlas", locale = "zh", copies = 5, edition = 1, site = "sun",
  declaration = "Decl-1", title = "山河图册",
) {
  return `<sample sku="${sku}" language="${locale}" copies="${copies}" edition="${edition}" site="${site}" declaration="${declaration}">${title}</sample>`;
}

function lendTag(ticket = "Loan-1", copies = 3, site = "sun", locale = "zh", sku = "Atlas") {
  return `<lend sku="${sku}" language="${locale}" site="${site}" ticket="${ticket}" copies="${copies}"/>`;
}

function givebackTag(ticket = "Loan-1", copies = 1, site = "sun", locale = "zh", sku = "Atlas") {
  return `<giveback sku="${sku}" language="${locale}" site="${site}" ticket="${ticket}" copies="${copies}"/>`;
}

function authTag(id = "Auth-1", sku = "Atlas", locale = "zh", copies = 5, extra = "") {
  return `<authorize authorization="${id}" sku="${sku}" language="${locale}" copies="${copies}"${extra}/>`;
}

test("带独立声明的样刊只出现在预览清单，不进入正式库存、可发范围和站点占用", async () => {
  const { catalog } = await samples();
  const data = `<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag()}</batch>`;
  const ledger = load(data, catalog, 1);
  assert.equal(ledger.books().length, 0);
  assert.equal(ledger.tickets().length, 0);
  assert.equal(inventory(ledger, {}).length, 0);
  const row = previewList(ledger).entries[0];
  assert.ok(row);
  assert.deepEqual([row.samples, row.previewable, row.lent, row.returned], [5, 5, 0, 0]);
  assert.equal(row.declarations[0].id, "Decl-1");
  assert.equal(row.formal, null);
  const av = availability(ledger, "sun", "Atlas", "zh");
  assert.equal(av.sources.length, 0);
  assert.equal(av.possible, 0);
  const site = siteReport(ledger, "sun");
  assert.equal(site.summary.find(item => item.language === "zh")?.reservations, 0);
  const preview = sitePreview(ledger, "sun");
  assert.equal(preview.languages.find(item => item.language === "zh")?.previewable, 5);
});

test("样刊借出与归还给出可试看、试看中、已归还份数并保持守恒", async () => {
  const { catalog } = await samples();
  const data =
    `<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag()}</batch>` +
    `<batch source="donor" id="L1" edition="2" date="2026-12-02">${lendTag("Loan-1", 3)}</batch>` +
    `<batch source="donor" id="R1" edition="3" date="2026-12-03">${givebackTag("Loan-1", 1)}</batch>`;
  const ledger = load(data, catalog, 1);
  const row = previewList(ledger).entries[0];
  assert.deepEqual([row.samples, row.previewable, row.lent, row.returned], [5, 3, 2, 1]);
  assert.equal(row.samples, row.previewable + row.lent);
  const zh = sitePreview(ledger, "sun").languages.find(item => item.language === "zh")!;
  assert.deepEqual([zh.samples, zh.previewable, zh.lent, zh.returned], [5, 3, 2, 1]);
  assert.equal(ledger.loans()[0].returned, 1);
  // 复用正式 <return> 标签也能核销样刊借阅，且不触碰正式容量
  const reused = load(
    `<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag("Atlas", "zh", 2)}</batch>` +
    `<batch source="donor" id="L1" edition="2" date="2026-12-02">${lendTag("L2", 2)}</batch>` +
    `<batch source="donor" id="R1" edition="3" date="2026-12-03"><return sku="Atlas" language="zh" site="sun" ticket="L2" copies="2"/></batch>`,
    catalog,
  );
  assert.equal(previewList(reused).entries[0].returned, 2);
  assert.equal(reused.occupancy("sun", "zh"), 0);
});

test("样刊借阅和归还的余额、回执范围、编号与来源站点各自给出错误", async () => {
  const { catalog, definition } = await samples();
  const cases: Array<[string, string]> = [
    [`<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag()}</batch>` +
      `<batch source="donor" id="L1" edition="2" date="2026-12-02">${lendTag("L1", 6)}</batch>`, "sample_balance"],
    [`<batch source="donor" id="L1" edition="1" date="2026-12-01">${lendTag("L1", 1)}</batch>`, "sample_missing"],
    [`<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag()}</batch>` +
      `<batch source="donor" id="R1" edition="2" date="2026-12-02">${givebackTag("Ghost", 1)}</batch>`, "ticket_scope"],
    [`<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag("Atlas", "zh", 2)}</batch>` +
      `<batch source="donor" id="L1" edition="2" date="2026-12-02">${lendTag("L1", 2)}</batch>` +
      `<batch source="donor" id="R1" edition="3" date="2026-12-03">${givebackTag("L1", 3)}</batch>`, "ticket_balance"],
    [`<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag()}</batch>` +
      `<batch source="donor" id="L1" edition="2" date="2026-12-02">${lendTag("L1", 2)}</batch>` +
      `<batch source="donor" id="L2" edition="3" date="2026-12-03">${lendTag("L1", 1)}</batch>`, "ticket_exists"],
  ];
  for (const [data, code] of cases) {
    assert.throws(() => load(data, catalog, 3), (error: unknown) => {
      assert.ok(error instanceof Error && "code" in error);
      assert.equal((error as { code: string }).code, code, data.slice(0, 60));
      return true;
    });
  }
  const restricted = structuredClone(definition);
  restricted.sources[0].sites = ["sun"];
  const restrictedCatalog = new Catalog(restricted);
  expectCode(
    () => load(`<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag("Atlas", "zh", 1, 1, "river")}</batch>`,
      restrictedCatalog),
    "source_scope",
  );
});

test("完整授权把合格样刊纳入同一作品正式额度，中途归还的份数不重复计算", async () => {
  const { catalog } = await samples();
  const data =
    `<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag()}</batch>` +
    `<batch source="donor" id="L1" edition="2" date="2026-12-02">${lendTag("Loan-1", 3)}</batch>` +
    `<batch source="donor" id="R1" edition="3" date="2026-12-03">${givebackTag("Loan-1", 1)}</batch>` +
    `<batch source="donor" id="A1" edition="4" date="2026-12-04">${authTag("Auth-1", "Atlas", "zh", 5)}</batch>`;
  const ledger = load(data, catalog, 1);
  const stock = ledger.books().find(row => row.sku === "Atlas" && row.language === "zh")!;
  assert.ok(stock);
  // 5 份样刊（含中途已归还的 1 份）只纳入一次：正式额度恰好 5，不是 6
  assert.equal(stock.total, 5);
  assert.equal(stock.promoted, 5);
  assert.equal(stock.promotions.length, 1);
  assert.equal(stock.promotions[0].authorization, "Auth-1");
  assert.equal(stock.promotions[0].batch, "A1");
  const auth = ledger.authorizations()[0];
  assert.equal(auth.complete, true);
  assert.equal(auth.activated, true);
  assert.equal(auth.activation?.batch, "A1");
  const row = previewList(ledger).entries[0];
  assert.equal(row.formal?.total, 5);
  assert.equal(row.formal?.promoted, 5);
  assert.equal(row.activatedBy?.batch, "A1");
  assert.equal(row.authorizations[0].activatedBatch, "A1");
  // 授权后正式库存可被正常调拨，且仍受站点容量约束
  const after = load(data + `<batch source="donor" id="D1" edition="5" date="2026-12-05">` +
    `<send sku="Atlas" language="zh" site="sun" ticket="Formal-1" copies="4"/></batch>`, catalog);
  assert.equal(after.occupancy("sun", "zh"), 4);
  assert.equal(after.books()[0].dispatched, 4);
});

test("授权分片跨批到达时未收齐不动正式范围，收齐的那笔批次激活并留下出处", async () => {
  const { catalog } = await samples();
  const fragment1 = authTag("Auth-Garden", "Garden", "km", 2, ' part="1" parts="2" declaration="Decl-G"');
  const fragment2 = authTag("Auth-Garden", "Garden", "km", 1, ' part="2" parts="2" declaration="Decl-G"');
  const incomplete =
    `<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag("Garden", "km", 3, 1, "sun", "Decl-G", "小园")}</batch>` +
    `<batch source="donor" id="A1" edition="2" date="2026-12-02">${fragment1}</batch>`;
  const partial = load(incomplete, catalog, 1);
  assert.equal(partial.books().length, 0);
  const report = authorizationReport(partial);
  assert.equal(report.entries[0].state, "incomplete");
  assert.equal(report.summary.incomplete, 1);
  assert.equal(report.summary.activated, 0);
  const full = load(incomplete +
    `<batch source="donor" id="A2" edition="3" date="2026-12-03">${fragment2}</batch>`, catalog, 1);
  const stock = full.books().find(row => row.sku === "Garden")!;
  assert.equal(stock.total, 3);
  assert.equal(stock.promoted, 3);
  const auth = full.authorizations().find(row => row.authorization === "Auth-Garden")!;
  assert.equal(auth.complete, true);
  assert.equal(auth.fragments.length, 2);
  assert.equal(auth.activation?.batch, "A2");
  const back = trace(full, auth.activation!.bytes);
  assert.equal(back.authorizations[0]?.authorization, "Auth-Garden");
  assert.equal(back.authorizations[0]?.activated, true);
  const positions = authorizationReport(full).entries[0].fragments.map(f => f.part + "/" + f.parts);
  assert.deepEqual(positions, ["1/2", "2/2"]);
});

test("授权超额、分片冲突和授权编号跨作品复用都被拒绝", async () => {
  const { catalog } = await samples();
  const cases: Array<[string, string]> = [
    [`<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag("Atlas", "zh", 2)}</batch>` +
      `<batch source="donor" id="A1" edition="2" date="2026-12-02">${authTag("Auth-1", "Atlas", "zh", 5)}</batch>`,
      "authorization_quota"],
    [`<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag("Atlas", "zh", 5)}</batch>` +
      `<batch source="donor" id="A1" edition="2" date="2026-12-02">${authTag("Auth-1", "Atlas", "zh", 2, ' part="1" parts="2"')}</batch>` +
      `<batch source="donor" id="A2" edition="3" date="2026-12-03">${authTag("Auth-1", "Atlas", "zh", 3, ' part="1" parts="2"')}</batch>`,
      "authorization_conflict"],
    [`<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag("Atlas", "zh", 5)}</batch>` +
      `<batch source="donor" id="A1" edition="2" date="2026-12-02">${authTag("Auth-1", "Atlas", "zh", 5)}</batch>` +
      `<batch source="donor" id="A2" edition="3" date="2026-12-03">${authTag("Auth-1", "Bridge", "zh", 1)}</batch>`,
      "authorization_scope"],
  ];
  for (const [data, code] of cases) {
    assert.throws(() => load(data, catalog, 3), (error: unknown) => {
      assert.equal((error as { code: string }).code, code, code);
      return true;
    });
  }
});

test("同一箱内正式书目、样刊和未收齐授权一起提交，展示件待批不阻塞正式材料", async () => {
  const { catalog } = await samples();
  const data = `<batch source="donor" id="Mixed" edition="1" date="2026-12-01">` +
    `<book sku="Atlas" language="zh" copies="4" edition="1">山河图册</book>` +
    sampleTag("Atlas", "zh", 2, 1, "sun", "Decl-A", "山河图册") +
    authTag("Auth-Pending", "Bridge", "zh", 2, ' part="1" parts="2"') +
    `</batch>`;
  const ledger = load(data, catalog, 1);
  const formal = ledger.books();
  assert.equal(formal.length, 1);
  assert.equal(formal[0].sku, "Atlas");
  assert.equal(formal[0].total, 4);
  assert.equal(ledger.samples().length, 1);
  assert.equal(ledger.samples()[0].total, 2);
  assert.equal(ledger.authorizations()[0].complete, false);
  assert.equal(ledger.books().some(row => row.sku === "Bridge"), false);
});

test("样刊转正式后现场取件仍遵守站点总容量，授权重发和批次重放不改变范围", async () => {
  const { catalog } = await samples();
  const authBatch = `<batch source="donor" id="A1" edition="3" date="2026-12-03">${authTag("Auth-1", "Atlas", "zh", 5)}</batch>`;
  const base =
    `<batch source="donor" id="B1" edition="1" date="2026-12-01"><book sku="Atlas" language="zh" copies="10" edition="1">山河图册</book></batch>` +
    `<batch source="donor" id="S1" edition="2" date="2026-12-02">${sampleTag("Atlas", "zh", 5)}</batch>` +
    authBatch;
  expectCode(() => load(base +
    `<batch source="donor" id="D1" edition="4" date="2026-12-04"><send sku="Atlas" language="zh" site="sun" ticket="T-over" copies="7"/></batch>`,
    catalog), "site_capacity");
  const validDispatch =
    `<batch source="donor" id="D1" edition="4" date="2026-12-04"><send sku="Atlas" language="zh" site="sun" ticket="T-ok" copies="6"/></batch>`;
  const ok = load(base + validDispatch, catalog);
  assert.equal(ok.occupancy("sun", "zh"), 6);
  expectCode(() => load(base + validDispatch +
    `<batch source="donor" id="D2" edition="5" date="2026-12-05"><send sku="Atlas" language="zh" site="sun" ticket="T-more" copies="1"/></batch>`,
    catalog, 1), "site_capacity");
  // 完整授权批次原样重放：只记 duplicate，推广与额度不重复
  const replayed = load(base + authBatch, catalog, 1);
  const stock = replayed.books().find(row => row.sku === "Atlas")!;
  assert.equal(stock.total, 15);
  assert.equal(stock.promoted, 5);
  assert.equal(stock.promotions.length, 1);
  assert.deepEqual(replayed.history().map(row => row.outcome).slice(-2), ["accepted", "duplicate"]);
});

test("样刊原文、借阅动作和激活授权都能按字节范围回查", async () => {
  const { catalog } = await samples();
  const data =
    `<batch source="donor" id="S1" edition="1" date="2026-12-01">${sampleTag("Atlas", "zh", 5, 1, "sun", "Decl-1", "山河图册")}</batch>` +
    `<batch source="donor" id="L1" edition="2" date="2026-12-02">${lendTag("Loan-1", 3)}</batch>` +
    `<batch source="donor" id="R1" edition="3" date="2026-12-03">${givebackTag("Loan-1", 1)}</batch>` +
    `<batch source="donor" id="A1" edition="4" date="2026-12-04">${authTag("Auth-1", "Atlas", "zh", 5)}</batch>`;
  await temp(async dir => {
    const file = await place(dir, "preview.exchange", data);
    const report = await scanFile(file, catalog, 37);
    const detail = sampleDetail(report.ledger, { source: "donor", sku: "Atlas", language: "zh", site: "sun" });
    const evidence = await proofList(file, report, detail.references);
    const rawTexts = evidence.map(item => item.raw);
    assert.ok(rawTexts.includes("山河图册"));
    assert.ok(rawTexts.some(text => text.startsWith("<lend ")));
    assert.ok(rawTexts.some(text => text.startsWith("<giveback ")));
    assert.ok(rawTexts.some(text => text.startsWith('<authorize ')));
    const activation = report.ledger.authorizations()[0].activation!;
    const back = trace(report.ledger, activation.bytes);
    assert.equal(back.authorizations.length, 1);
    const loan = report.ledger.loans()[0];
    const loanSpan = { from: loan.proof.bytes.from, to: loan.actions[0].bytes.to };
    const loanTrace = trace(report.ledger, loanSpan);
    assert.equal(loanTrace.previewTickets[0]?.ticket, "Loan-1");
    assert.equal(loanTrace.previewTickets[0]?.operations.length, 2);
    const titleSpan = report.ledger.samples()[0].proof.bytes;
    const byTitle = trace(report.ledger, titleSpan);
    assert.equal(byTitle.samples[0]?.declaration, "Decl-1");
  });
});

test("预览场景样例材料经编码后可由全部新命令和既有站点命令读出一致结果", async () => {
  await temp(async dir => {
    const file = join(dir, "preview.exchange");
    const encoded = runCli("encode", ...catalogArg, "--material", "samples/preview-material.json", "--output", file);
    assert.equal(encoded.records, 9);
    const preview = runCli("preview", ...catalogArg, "--file", file);
    assert.deepEqual(preview.summary, {
      works: 3, declarations: 3, samples: 10, previewable: 7, lent: 3, returned: 2, authorized: 2,
    });
    const atlas = preview.entries.find((row: { sku: string }) => row.sku === "Atlas");
    assert.deepEqual([atlas.samples, atlas.previewable, atlas.lent, atlas.returned], [5, 3, 2, 1]);
    assert.equal(atlas.formal.total, 9);
    assert.equal(atlas.formal.promoted, 5);
    assert.equal(atlas.activatedBy.batch, "PAuthActivate");
    const site = runCli("site", ...catalogArg, "--file", file, "--id", "sun");
    const zh = site.preview.languages.find((row: { language: string }) => row.language === "zh");
    assert.deepEqual([zh.samples, zh.previewable, zh.lent, zh.returned, zh.distributable], [7, 5, 2, 1, 10]);
    const km = site.preview.languages.find((row: { language: string }) => row.language === "km");
    assert.deepEqual([km.samples, km.previewable, km.lent, km.returned, km.distributable], [3, 2, 1, 1, 3]);
    const auths = runCli("authorizations", ...catalogArg, "--file", file);
    assert.deepEqual(auths.summary, { authorizations: 3, complete: 2, incomplete: 1, activated: 2, granted: 8 });
    const bridge = auths.entries.find((row: { authorization: string }) => row.authorization === "Auth-Bridge");
    assert.equal(bridge.state, "incomplete");
    assert.equal(bridge.activated, false);
    const sample = runCli("sample", ...catalogArg, "--file", file, "--source", "donor", "--sku", "Garden", "--language", "km", "--site", "sun");
    assert.equal(sample.entries.length, 1);
    assert.ok(sample.evidence.length >= 4);
    assert.ok(sample.evidence.some((item: { raw: string }) => item.raw.includes("សួនគំរូ")));
    const help = runCli("--help");
    assert.ok(help.commands.includes("preview"));
    assert.ok(help.commands.includes("authorizations"));
  });
});
