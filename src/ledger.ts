import { createHash } from "node:crypto";
import { type Batch, type Book, type Allocation, type Transfer,
  type SampleBook, type PreviewAllocation, type AuthorizationEntry } from "./exchange.js";
import { Catalog } from "./catalog.js";
import { requireInput, type Bytes } from "./markup.js";

export interface Reference {
  batch: string;
  source: string;
  bytes: Bytes;
}
export interface Stock {
  source: string;
  sku: string;
  language: string;
  title: string;
  edition: number;
  total: number;
  dispatched: number;
  promoted: number;
  promotions: Promotion[];
  proof: Reference;
}
export interface Ticket {
  source: string;
  ticket: string;
  site: string;
  sku: string;
  language: string;
  total: number;
  cancelled: number;
  received: number;
  proof: Reference;
  actions: Reference[];
}
export interface SampleHold {
  source: string;
  sku: string;
  language: string;
  site: string;
  declaration: string;
  title: string;
  edition: number;
  total: number;
  proof: Reference;
}
export interface PreviewTicket {
  source: string;
  ticket: string;
  site: string;
  sku: string;
  language: string;
  total: number;
  returned: number;
  proof: Reference;
  actions: Reference[];
}
export interface AuthFragment {
  reference: Reference;
  copies: number;
  part: number | null;
  parts: number | null;
  declaration: string | null;
}
export interface Promotion {
  authorization: string;
  source: string;
  batch: string;
  bytes: Bytes;
  copies: number;
  declarations: string[];
}
export interface Authorization {
  source: string;
  authorization: string;
  sku: string;
  language: string;
  fragments: AuthFragment[];
  copies: number;
  complete: boolean;
  activated: boolean;
  activation: Promotion | null;
}
export interface Receipt {
  source: string;
  batch: string;
  edition: number;
  outcome: "accepted" | "duplicate" | "cancelled";
  bytes: Bytes;
  digest: string;
}

type Data = {
  stock: Map<string,Stock>;
  tickets: Map<string,Ticket>;
  quota: Map<string,number>;
  samples: Map<string,SampleHold>;
  loans: Map<string,PreviewTicket>;
  authorizations: Map<string,Authorization>;
};

export const stockId = (source:string,sku:string,locale:string) => [source,sku,locale].join("/");
const ticketId = (source:string,ticket:string) => [source,ticket].join("/");
const quotaId = (site:string,locale:string) => [site,locale].join("/");
const sampleId = (source:string,sku:string,locale:string,site:string,declaration:string) =>
  [source,sku,locale,site,declaration].join("/");
const authId = (source:string,authorization:string) => [source,authorization].join("/");

function semantics(transfer: Transfer): string {
  const entries = transfer.entries.map(entry => {
    if (entry.kind === "book" || entry.kind === "sample") {
      const {bytes,titleBytes,...value} = entry;
      return value;
    }
    const {bytes,...value} = entry;
    return value;
  });
  return createHash("sha256").update(JSON.stringify({batch:transfer.batch,entries,cancelled:transfer.cancelled})).digest("hex");
}

function ref(batch: Batch, bytes: Bytes): Reference {
  return {batch:batch.id,source:batch.source,bytes};
}

class Change {
  readonly delta: Data = {
    stock:new Map(),tickets:new Map(),quota:new Map(),
    samples:new Map(),loans:new Map(),authorizations:new Map(),
  };
  private intake = 0;

  constructor(private readonly parent: Data, private readonly catalog: Catalog, private readonly batch: Batch) {}

  private stock(sku: string, locale: string): Stock | undefined {
    const id = stockId(this.batch.source,sku,locale);
    return this.delta.stock.get(id) ?? this.parent.stock.get(id);
  }

  private ticket(id: string): Ticket | undefined {
    const key = ticketId(this.batch.source,id);
    return this.delta.tickets.get(key) ?? this.parent.tickets.get(key);
  }

  private sampleHold(key: string): SampleHold | undefined {
    return this.delta.samples.get(key) ?? this.parent.samples.get(key);
  }

  private loan(id: string): PreviewTicket | undefined {
    const key = ticketId(this.batch.source,id);
    return this.delta.loans.get(key) ?? this.parent.loans.get(key);
  }

  private authorization(key: string): Authorization | undefined {
    return this.delta.authorizations.get(key) ?? this.parent.authorizations.get(key);
  }

  private effectiveSamples(): SampleHold[] {
    const merged = new Map<string,SampleHold>();
    for (const [key,row] of this.parent.samples) merged.set(key,row);
    for (const [key,row] of this.delta.samples) merged.set(key,row);
    return [...merged.values()];
  }

  private effectiveLoans(): PreviewTicket[] {
    const merged = new Map<string,PreviewTicket>();
    for (const [key,row] of this.parent.loans) merged.set(key,row);
    for (const [key,row] of this.delta.loans) merged.set(key,row);
    return [...merged.values()];
  }

  private samplePool(sku: string, locale: string, site: string): number {
    return this.effectiveSamples()
      .filter(row=>row.source===this.batch.source && row.sku===sku && row.language===locale && row.site===site)
      .reduce((count,row)=>count+row.total,0);
  }

  private loanOutstanding(sku: string, locale: string, site: string): number {
    return this.effectiveLoans()
      .filter(row=>row.source===this.batch.source && row.sku===sku && row.language===locale && row.site===site)
      .reduce((count,row)=>count+(row.total-row.returned),0);
  }

  private mark(site: string, locale: string, adjustment: number, at: number): void {
    const limit = this.catalog.deliver(this.catalog.source(this.batch.source,at),site,locale,at);
    const id = quotaId(site,locale);
    const next = (this.delta.quota.get(id) ?? this.parent.quota.get(id) ?? 0)+adjustment;
    requireInput(next >= 0 && next <= limit,"site_capacity",at,"本次材料超出接收点可收份数");
    this.delta.quota.set(id,next);
  }

  book(row: Book): void {
    const {source} = this.batch;
    const at = row.bytes.from;
    const owner = this.catalog.source(source,at);
    this.catalog.collect(owner,row.language,at);
    this.intake += row.copies;
    requireInput(this.intake <= owner.maximum,"source_capacity",at,"本批增补数量超出来源限制");
    const before = this.stock(row.sku,row.language);
    requireInput(!before || before.edition <= row.edition,"book_order",at,"书目版次不能倒退");
    requireInput(!before || before.edition !== row.edition || before.title === row.title,
      "book_identity",at,"相同书目版次的标题不一致");
    const total = (before?.total ?? 0)+row.copies;
    requireInput(total <= 1_000_000,"stock_capacity",at,"单一书目余额超出上限");
    this.delta.stock.set(stockId(source,row.sku,row.language),{
      source,sku:row.sku,language:row.language,title:row.title,edition:row.edition,total,
      dispatched:before?.dispatched ?? 0,promoted:before?.promoted ?? 0,promotions:before?.promotions ?? [],
      proof:ref(this.batch,row.titleBytes),
    });
  }

  sample(row: SampleBook): void {
    const {source} = this.batch;
    const at = row.bytes.from;
    const owner = this.catalog.source(source,at);
    this.catalog.deliver(owner,row.site,row.language,at);
    this.intake += row.copies;
    requireInput(this.intake <= owner.maximum,"source_capacity",at,"本批样刊与书目增补数量超出来源限制");
    const key = sampleId(source,row.sku,row.language,row.site,row.declaration);
    const before = this.sampleHold(key);
    requireInput(!before || before.edition <= row.edition,"book_order",at,"样刊版次不能倒退");
    requireInput(!before || before.edition !== row.edition || before.title === row.title,
      "book_identity",at,"相同样刊版次的标题不一致");
    const total = (before?.total ?? 0)+row.copies;
    requireInput(total <= 1_000_000,"stock_capacity",at,"单一样刊登记超出上限");
    this.delta.samples.set(key,{
      source,sku:row.sku,language:row.language,site:row.site,declaration:row.declaration,
      title:row.title,edition:row.edition,total,proof:ref(this.batch,row.titleBytes),
    });
  }

  private applyGiveback(row: PreviewAllocation | Allocation, loan: PreviewTicket, at: number): void {
    requireInput(loan.site === row.site && loan.sku === row.sku && loan.language === row.language,
      "ticket_scope",at,"样刊归还回执和样刊、站点或语种不一致");
    requireInput(loan.returned+row.copies <= loan.total,"ticket_balance",at,"归还份数多于尚未归还的借出份数");
    requireInput(loan.actions.length < 512,"ticket_history",at,"预览回执所含明细超过允许数量");
    this.delta.loans.set(ticketId(this.batch.source,loan.ticket),{
      ...loan,returned:loan.returned+row.copies,actions:[...loan.actions,ref(this.batch,row.bytes)],
    });
  }

  previewMovement(row: PreviewAllocation): void {
    const at = row.bytes.from;
    const {source} = this.batch;
    const owner = this.catalog.source(source,at);
    this.catalog.collect(owner,row.language,at);
    requireInput(owner.sites.has(row.site),"source_scope",at,"来源无权向此书屋寄送样刊");
    const key = ticketId(source,row.ticket);
    const before = this.loan(row.ticket);
    if (row.kind === "lend") {
      requireInput(!before && !this.ticket(row.ticket),"ticket_exists",at,"预览回执号已经使用");
      const pool = this.samplePool(row.sku,row.language,row.site);
      requireInput(pool > 0,"sample_missing",at,"找不到该作品在该站点的带声明样刊");
      const previewable = pool-this.loanOutstanding(row.sku,row.language,row.site);
      requireInput(row.copies <= previewable,"sample_balance",at,"可试看样刊份数不足");
      this.delta.loans.set(key,{source,ticket:row.ticket,site:row.site,sku:row.sku,language:row.language,
        total:row.copies,returned:0,proof:ref(this.batch,row.bytes),actions:[]});
      return;
    }
    requireInput(before,"ticket_scope",at,"找不到对应的样刊借出回执");
    this.applyGiveback(row,before,at);
  }

  private activate(auth: Authorization, completing: AuthorizationEntry): void {
    const at = completing.bytes.from;
    const sk = stockId(auth.source,auth.sku,auth.language);
    const current = this.stock(auth.sku,auth.language);
    const declared = new Set(auth.fragments.map(fragment=>fragment.declaration).filter((id): id is string=>id!==null));
    const qualifiedHolds = this.effectiveSamples().filter(row=>
      row.source===auth.source && row.sku===auth.sku && row.language===auth.language &&
      (declared.size===0 || declared.has(row.declaration)));
    const qualified = qualifiedHolds.reduce((count,row)=>count+row.total,0);
    const alreadyPromoted = current?.promoted ?? 0;
    requireInput(auth.copies >= 1,"authorization",at,"正式授权份数必须为正");
    requireInput(auth.copies <= qualified-alreadyPromoted,"authorization_quota",at,
      "正式授权份数超出尚未纳入正式额度的合格样刊");
    const declarations = [...new Set(qualifiedHolds.map(row=>row.declaration))].sort();
    const activation: Promotion = {
      authorization:auth.authorization,source:auth.source,batch:this.batch.id,
      bytes:completing.bytes,copies:auth.copies,declarations,
    };
    const title = current?.title ?? qualifiedHolds.map(row=>row.title).sort()[0] ?? auth.sku;
    const edition = current?.edition ?? Math.max(0,...qualifiedHolds.map(row=>row.edition));
    this.delta.stock.set(sk,{
      source:auth.source,sku:auth.sku,language:auth.language,title,edition,
      total:(current?.total ?? 0)+auth.copies,
      dispatched:current?.dispatched ?? 0,
      promoted:alreadyPromoted+auth.copies,
      promotions:[...(current?.promotions ?? []),activation],
      proof:current?.proof ?? {batch:this.batch.id,source:auth.source,bytes:completing.bytes},
    });
    auth.activated = true;
    auth.activation = activation;
  }

  authorize(row: AuthorizationEntry): void {
    const at = row.bytes.from;
    const {source} = this.batch;
    const owner = this.catalog.source(source,at);
    this.catalog.collect(owner,row.language,at);
    const key = authId(source,row.authorization);
    const before = this.authorization(key);
    if (before) {
      requireInput(before.sku===row.sku && before.language===row.language,
        "authorization_scope",at,"同一授权编号对应不同作品");
    }
    const fragments = before ? [...before.fragments] : [];
    const duplicate = fragments.find(fragment=>
      row.part===null ? fragment.part===null : fragment.part===row.part);
    if (duplicate) {
      requireInput(duplicate.copies===row.copies && duplicate.parts===row.parts &&
        (duplicate.declaration ?? null)===(row.declaration ?? null),
        "authorization_conflict",at,"同一授权分片的内容不一致");
    } else {
      fragments.push({reference:ref(this.batch,row.bytes),copies:row.copies,
        part:row.part,parts:row.parts,declaration:row.declaration});
    }
    const copies = fragments.reduce((count,fragment)=>count+fragment.copies,0);
    let complete: boolean;
    if (row.parts===null && fragments.every(fragment=>fragment.part===null)) {
      complete = fragments.length===1;
    } else {
      const received = new Set(fragments.map(fragment=>fragment.part).filter((part): part is number=>part!==null));
      const totalParts = row.parts ?? fragments.find(fragment=>fragment.parts!==null)?.parts ?? 0;
      complete = totalParts>0 && Array.from({length:totalParts},(_,index)=>index+1).every(part=>received.has(part));
    }
    complete = complete || (before?.complete ?? false);
    const auth: Authorization = {
      source,authorization:row.authorization,sku:row.sku,language:row.language,
      fragments,copies,complete,activated:before?.activated ?? false,activation:before?.activation ?? null,
    };
    this.delta.authorizations.set(key,auth);
    if (complete && !auth.activated) this.activate(auth,row);
  }

  allocation(row: Allocation): void {
    const at = row.bytes.from;
    const reference = ref(this.batch,row.bytes);
    const before = this.ticket(row.ticket);
    const id = ticketId(this.batch.source,row.ticket);
    const sk = stockId(this.batch.source,row.sku,row.language);
    if (row.kind === "send") {
      const item = this.stock(row.sku,row.language);
      requireInput(item,"stock_missing",at,"找不到该来源的书目库存");
      requireInput(!before,"ticket_exists",at,"调拨回执号已经使用");
      requireInput(!this.loan(row.ticket),"ticket_exists",at,"回执号已经用于样刊借阅");
      requireInput(item.total-item.dispatched >= row.copies,"insufficient",at,"可发份数不足");
      this.mark(row.site,row.language,row.copies,at);
      this.delta.stock.set(sk,{...item,dispatched:item.dispatched+row.copies});
      this.delta.tickets.set(id,{source:this.batch.source,ticket:row.ticket,site:row.site,sku:row.sku,language:row.language,
        total:row.copies,cancelled:0,received:0,proof:reference,actions:[]});
      return;
    }
    if (!before && row.kind === "return") {
      const loan = this.loan(row.ticket);
      if (loan) {
        this.applyGiveback(row,loan,at);
        return;
      }
    }
    const item = this.stock(row.sku,row.language);
    requireInput(item,"stock_missing",at,"找不到该来源的书目库存");
    requireInput(before && before.site === row.site && before.sku === row.sku && before.language === row.language,
      "ticket_scope",at,"回执和书目、站点或语种不一致");
    const pending = before.total-before.cancelled-before.received;
    requireInput(pending >= row.copies,"ticket_balance",at,"处理份数多于尚未点收份数");
    requireInput(before.actions.length < 512,"ticket_history",at,"回执所含明细超过允许数量");
    const after = {...before,actions:[...before.actions,reference]};
    if (row.kind === "return") {
      this.mark(row.site,row.language,-row.copies,at);
      this.delta.stock.set(sk,{...item,dispatched:item.dispatched-row.copies});
      after.cancelled += row.copies;
    } else {
      this.catalog.deliver(this.catalog.source(this.batch.source,at),row.site,row.language,at);
      after.received += row.copies;
    }
    this.delta.tickets.set(id,after);
  }
}

export class Ledger {
  private readonly data: Data = {
    stock:new Map(),tickets:new Map(),quota:new Map(),
    samples:new Map(),loans:new Map(),authorizations:new Map(),
  };
  private readonly known = new Map<string,string>();
  private readonly recent = new Map<string,{edition:number;date:string}>();
  private readonly receipts: Receipt[] = [];

  constructor(readonly catalog: Catalog) {}

  books(): Stock[] {
    return [...this.data.stock.values()];
  }

  tickets(): Ticket[] {
    return [...this.data.tickets.values()];
  }

  samples(): SampleHold[] {
    return [...this.data.samples.values()];
  }

  loans(): PreviewTicket[] {
    return [...this.data.loans.values()];
  }

  authorizations(): Authorization[] {
    return [...this.data.authorizations.values()];
  }

  history(): Receipt[] {
    return [...this.receipts];
  }

  occupancy(site: string, locale: string): number {
    return this.data.quota.get(quotaId(site,locale)) ?? 0;
  }

  accept(transfer: Transfer): void {
    const {batch,bytes} = transfer;
    const {id,source,edition,date} = batch;
    const at = bytes.from;
    requireInput(this.receipts.length < 4000,"ledger_capacity",at,"单次交换的批次收据超过上限");
    this.catalog.source(source,at);
    const hash = semantics(transfer);
    const key = [source,id].join("/");
    const previous = this.known.get(key);
    if (previous !== undefined) {
      requireInput(previous === hash,"batch_identity",at,"同一批次编号的内容发生改变");
      this.receipts.push({source,batch:id,edition,bytes,outcome:"duplicate",digest:hash});
      return;
    }
    const recent = this.recent.get(source);
    requireInput(!recent || (recent.edition < edition && recent.date <= date),"batch_order",at,"来源批次版次或日期倒退");
    if (!transfer.cancelled) {
      const transaction = new Change(this.data,this.catalog,batch);
      for (const row of transfer.entries) {
        switch (row.kind) {
          case "book": transaction.book(row); break;
          case "sample": transaction.sample(row); break;
          case "authorize": transaction.authorize(row); break;
          case "lend":
          case "giveback": transaction.previewMovement(row); break;
          case "send":
          case "return":
          case "receive": transaction.allocation(row); break;
        }
      }
      const {stock,tickets,quota,samples,loans,authorizations} = transaction.delta;
      const newStock = [...stock.keys()].filter(key=>!this.data.stock.has(key)).length;
      const newTickets = [...tickets.keys()].filter(key=>!this.data.tickets.has(key)).length;
      const newSamples = [...samples.keys()].filter(key=>!this.data.samples.has(key)).length;
      const newLoans = [...loans.keys()].filter(key=>!this.data.loans.has(key)).length;
      const newAuths = [...authorizations.keys()].filter(key=>!this.data.authorizations.has(key)).length;
      requireInput(this.data.stock.size+newStock <= 12000 && this.data.tickets.size+newTickets <= 24000 &&
        this.data.samples.size+newSamples <= 12000 && this.data.loans.size+newLoans <= 24000 &&
        this.data.authorizations.size+newAuths <= 12000,
        "ledger_capacity",at,"相异书目、样刊、回执或授权数超过允许范围");
      for (const [id,row] of stock) this.data.stock.set(id,row);
      for (const [id,row] of tickets) this.data.tickets.set(id,row);
      for (const [id,value] of quota) this.data.quota.set(id,value);
      for (const [id,row] of samples) this.data.samples.set(id,row);
      for (const [id,row] of loans) this.data.loans.set(id,row);
      for (const [id,row] of authorizations) this.data.authorizations.set(id,row);
    }
    this.known.set(key,hash);
    this.recent.set(source,{edition,date});
    this.receipts.push({source,batch:id,edition,bytes,outcome:transfer.cancelled?"cancelled":"accepted",digest:hash});
  }
}
