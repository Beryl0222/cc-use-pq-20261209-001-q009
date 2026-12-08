import {
  type Authorization,
  type Ledger,
  type PreviewTicket,
  type Promotion,
  type Reference,
  type SampleHold,
  stockId,
} from "./ledger.js";
import { requireInput } from "./markup.js";

export interface DeclarationRow {
  id: string;
  copies: number;
  edition: number;
  title: string;
  proof: Reference;
}

export interface AuthSummary {
  id: string;
  state: "complete" | "incomplete";
  copies: number;
  fragments: number;
  activated: boolean;
  activatedBatch: string | null;
  activation: Promotion | null;
}

export interface FormalPosition {
  total: number;
  dispatched: number;
  onHand: number;
  promoted: number;
}

export interface PreviewWorkRow {
  source: string;
  sku: string;
  language: string;
  site: string;
  title: string;
  edition: number;
  declarations: DeclarationRow[];
  samples: number;
  previewable: number;
  lent: number;
  returned: number;
  formal: FormalPosition | null;
  authorizations: AuthSummary[];
  activatedBy: Promotion | null;
  proof: Reference;
}

export interface PreviewFilter {
  site?: string;
  source?: string;
  language?: string;
}

interface WorkGroup {
  key: string;
  source: string;
  sku: string;
  language: string;
  site: string;
  holds: SampleHold[];
  loans: PreviewTicket[];
  auths: Authorization[];
}

const order = (left: string, right: string) => (left < right ? -1 : Number(left > right));

function groupWorks(ledger: Ledger, filter: PreviewFilter = {}): WorkGroup[] {
  if (filter.source) ledger.catalog.source(filter.source, 0);
  if (filter.site) requireInput(ledger.catalog.site(filter.site), "site", 0, "未登记的书屋");
  const groups = new Map<string, WorkGroup>();
  const ensure = (source: string, sku: string, language: string, site: string): WorkGroup => {
    const key = [source, sku, language, site].join("/");
    let group = groups.get(key);
    if (!group) {
      group = { key, source, sku, language, site, holds: [], loans: [], auths: [] };
      groups.set(key, group);
    }
    return group;
  };
  for (const hold of ledger.samples()) {
    if (filter.source && filter.source !== hold.source) continue;
    if (filter.site && filter.site !== hold.site) continue;
    if (filter.language && filter.language !== hold.language) continue;
    ensure(hold.source, hold.sku, hold.language, hold.site).holds.push(hold);
  }
  for (const loan of ledger.loans()) {
    if (filter.source && filter.source !== loan.source) continue;
    if (filter.site && filter.site !== loan.site) continue;
    if (filter.language && filter.language !== loan.language) continue;
    ensure(loan.source, loan.sku, loan.language, loan.site).loans.push(loan);
  }
  for (const auth of ledger.authorizations()) {
    if (filter.source && filter.source !== auth.source) continue;
    if (filter.language && filter.language !== auth.language) continue;
    // 授权是作品级记录，挂到该作品出现过样刊的每个站点分组上。
    for (const group of groups.values()) {
      if (group.source === auth.source && group.sku === auth.sku && group.language === auth.language) {
        group.auths.push(auth);
      }
    }
  }
  return [...groups.values()].sort((a, b) =>
    order(a.language, b.language) || order(a.source, b.source) || order(a.site, b.site) || order(a.sku, b.sku));
}

function authSummary(auth: Authorization): AuthSummary {
  return {
    id: auth.authorization,
    state: auth.complete ? "complete" : "incomplete",
    copies: auth.copies,
    fragments: auth.fragments.length,
    activated: auth.activated,
    activatedBatch: auth.activation?.batch ?? null,
    activation: auth.activation,
  };
}

function toRow(ledger: Ledger, group: WorkGroup): PreviewWorkRow {
  const samples = group.holds.reduce((count, row) => count + row.total, 0);
  const lent = group.loans.reduce((count, row) => count + (row.total - row.returned), 0);
  const returned = group.loans.reduce((count, row) => count + row.returned, 0);
  const stock = ledger.books().find(row =>
    row.source === group.source && row.sku === group.sku && row.language === group.language);
  const authorizations = group.auths
    .map(authSummary)
    .sort((a, b) => order(a.id, b.id));
  const activations = group.auths.map(auth => auth.activation).filter((item): item is Promotion => item !== null);
  const activatedBy = activations.sort((a, b) => order(a.batch, b.batch)).at(-1) ?? null;
  const latest = [...group.holds].sort((a, b) => b.edition - a.edition || order(a.declaration, b.declaration))[0];
  return {
    source: group.source,
    sku: group.sku,
    language: group.language,
    site: group.site,
    title: latest?.title ?? group.sku,
    edition: latest?.edition ?? 1,
    declarations: group.holds.map(hold => ({
      id: hold.declaration, copies: hold.total, edition: hold.edition, title: hold.title, proof: hold.proof,
    })).sort((a, b) => order(a.id, b.id)),
    samples,
    previewable: samples - lent,
    lent,
    returned,
    formal: stock ? {
      total: stock.total,
      dispatched: stock.dispatched,
      onHand: stock.total - stock.dispatched,
      promoted: stock.promoted,
    } : null,
    authorizations,
    activatedBy,
    proof: latest?.proof ?? group.auths[0]?.fragments[0]?.reference ?? {
      batch: "", source: group.source, bytes: { from: 0, to: 0 },
    },
  };
}

export function previewList(ledger: Ledger, filter: PreviewFilter = {}) {
  const entries = groupWorks(ledger, filter).map(group => toRow(ledger, group));
  const summary = entries.reduce((total, row) => ({
    works: total.works + 1,
    declarations: total.declarations + row.declarations.length,
    samples: total.samples + row.samples,
    previewable: total.previewable + row.previewable,
    lent: total.lent + row.lent,
    returned: total.returned + row.returned,
    authorized: total.authorized + row.authorizations.filter(item => item.activated).length,
  }), { works: 0, declarations: 0, samples: 0, previewable: 0, lent: 0, returned: 0, authorized: 0 });
  return { entries, summary };
}

export function sitePreview(ledger: Ledger, site: string) {
  const destination = ledger.catalog.site(site);
  requireInput(destination, "site", 0, "未登记的书屋");
  const rows = previewList(ledger, { site }).entries;
  const languages = [...destination.languages.entries()].sort(([a], [b]) => order(a, b)).map(([locale, limit]) => {
    const works = rows.filter(row => row.language === locale);
    const samples = works.reduce((n, row) => n + row.samples, 0);
    const previewable = works.reduce((n, row) => n + row.previewable, 0);
    const lent = works.reduce((n, row) => n + row.lent, 0);
    const returned = works.reduce((n, row) => n + row.returned, 0);
    const distributable = ledger.books()
      .filter(row => row.language === locale && ledger.catalog.source(row.source, 0).sites.has(site))
      .reduce((n, row) => n + row.total - row.dispatched, 0);
    const reservations = ledger.occupancy(site, locale);
    return {
      language: locale,
      capacityLimit: limit,
      capacityReserved: reservations,
      capacityRemaining: limit - reservations,
      samples,
      previewable,
      lent,
      returned,
      distributable,
    };
  });
  return { site, name: destination.name, languages, works: rows };
}

export function authorizationReport(ledger: Ledger, filter: { source?: string; authorization?: string } = {}) {
  if (filter.source) ledger.catalog.source(filter.source, 0);
  const entries = ledger.authorizations()
    .filter(auth => (!filter.source || auth.source === filter.source) &&
      (!filter.authorization || auth.authorization === filter.authorization))
    .sort((a, b) => order(a.source, b.source) || order(a.authorization, b.authorization))
    .map(auth => ({
      source: auth.source,
      authorization: auth.authorization,
      sku: auth.sku,
      language: auth.language,
      state: auth.complete ? "complete" : "incomplete",
      copies: auth.copies,
      fragments: auth.fragments.map(fragment => ({
        copies: fragment.copies,
        part: fragment.part,
        parts: fragment.parts,
        declaration: fragment.declaration,
        reference: fragment.reference,
      })),
      activated: auth.activated,
      activation: auth.activation,
    }));
  const summary = entries.reduce((total, row) => ({
    authorizations: total.authorizations + 1,
    complete: total.complete + (row.state === "complete" ? 1 : 0),
    incomplete: total.incomplete + (row.state === "incomplete" ? 1 : 0),
    activated: total.activated + (row.activated ? 1 : 0),
    granted: total.granted + (row.activated ? row.copies : 0),
  }), { authorizations: 0, complete: 0, incomplete: 0, activated: 0, granted: 0 });
  return { entries, summary };
}

export interface SampleDetailQuery {
  source: string;
  sku: string;
  language: string;
  site?: string;
}

export function sampleDetail(ledger: Ledger, query: SampleDetailQuery): { entries: PreviewWorkRow[]; references: Reference[] } {
  const filter: PreviewFilter = { source: query.source, language: query.language, site: query.site };
  const entries = previewList(ledger, filter).entries.filter(row => row.sku === query.sku);
  requireInput(entries.length > 0, "sample", 0, "找不到此来源、书号、语种及站点的带声明样刊");
  const references: Reference[] = [];
  const seen = new Set<string>();
  const push = (reference: Reference) => {
    const key = [reference.source, reference.batch, reference.bytes.from, reference.bytes.to].join("/");
    if (!seen.has(key)) {
      seen.add(key);
      references.push(reference);
    }
  };
  for (const row of entries) {
    for (const declaration of row.declarations) push(declaration.proof);
  }
  for (const loan of ledger.loans()) {
    if (loan.source === query.source && loan.sku === query.sku && loan.language === query.language &&
      (!query.site || loan.site === query.site)) {
      push(loan.proof);
      loan.actions.forEach(push);
    }
  }
  for (const auth of ledger.authorizations()) {
    if (auth.source === query.source && auth.sku === query.sku && auth.language === query.language) {
      auth.fragments.forEach(fragment => push(fragment.reference));
      if (auth.activation) push({ batch: auth.activation.batch, source: auth.activation.source, bytes: auth.activation.bytes });
    }
  }
  return { entries, references };
}

export function previewSummary(ledger: Ledger) {
  const rows = previewList(ledger).entries;
  const promoted = ledger.books().reduce((count, row) => count + row.promoted, 0);
  const auths = ledger.authorizations();
  return {
    cohorts: ledger.samples().length,
    works: rows.length,
    samples: rows.reduce((n, row) => n + row.samples, 0),
    previewable: rows.reduce((n, row) => n + row.previewable, 0),
    lent: rows.reduce((n, row) => n + row.lent, 0),
    returned: rows.reduce((n, row) => n + row.returned, 0),
    loans: ledger.loans().length,
    authorizations: auths.length,
    complete: auths.filter(auth => auth.complete).length,
    activated: auths.filter(auth => auth.activated).length,
    promoted,
  };
}

export { stockId };
