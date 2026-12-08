import { requireInput, type Bytes, type Token } from "./markup.js";

export interface Batch {
  source: string;
  id: string;
  edition: number;
  date: string;
}

export interface Book {
  kind: "book";
  sku: string;
  language: string;
  title: string;
  copies: number;
  edition: number;
  bytes: Bytes;
  titleBytes: Bytes;
}

export interface Allocation {
  kind: "send" | "return" | "receive";
  sku: string;
  language: string;
  site: string;
  ticket: string;
  copies: number;
  bytes: Bytes;
}

export interface SampleBook {
  kind: "sample";
  sku: string;
  language: string;
  title: string;
  copies: number;
  edition: number;
  site: string;
  declaration: string;
  bytes: Bytes;
  titleBytes: Bytes;
}

export interface PreviewAllocation {
  kind: "lend" | "giveback";
  sku: string;
  language: string;
  site: string;
  ticket: string;
  copies: number;
  bytes: Bytes;
}

export interface AuthorizationEntry {
  kind: "authorize";
  authorization: string;
  sku: string;
  language: string;
  copies: number;
  part: number | null;
  parts: number | null;
  declaration: string | null;
  bytes: Bytes;
}

export type Entry = Book | Allocation | SampleBook | PreviewAllocation | AuthorizationEntry;

export interface Transfer {
  batch: Batch;
  entries: Entry[];
  bytes: Bytes;
  cancelled: boolean;
}

export function identifier(value: unknown, name: string, at: number): string {
  requireInput(typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(value),name,at,"编号不符合约定");
  return value;
}

export function whole(value: unknown, min: number, max: number, name: string, at: number): number {
  requireInput(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max,
    name,at,"数值超出允许范围");
  return value;
}

function quantity(value: string, min: number, max: number, name: string, at: number): number {
  requireInput(/^(0|[1-9][0-9]{0,7})$/.test(value),name,at,"数量需要规范的整数");
  return whole(Number(value),min,max,name,at);
}

export function date(value: unknown, at: number): string {
  requireInput(typeof value === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value),
    "date",at,"需要年月日");
  const day = Date.parse(value);
  requireInput(Number.isFinite(day) && new Date(day).toISOString().slice(0,10) === value,
    "date",at,"日期无效");
  return value;
}

export function language(value: unknown, at: number): string {
  requireInput(typeof value === "string" && /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(value),
    "language",at,"语种需使用固定简码");
  return value;
}

function shape(token: Token, expected: string[]): Record<string,string> {
  const all = Object.keys(token.fields);
  requireInput(all.length === expected.length && expected.every(key => Object.hasOwn(token.fields,key)),
    "fields",token.bytes.from,"书目标签的字段与交换约定不符");
  return token.fields;
}

function batchFrom(token: Token): Batch {
  const row = shape(token,["source","id","edition","date"]);
  const at = token.bytes.from;
  return {source:identifier(row.source,"source",at),id:identifier(row.id,"batch",at),
    edition:quantity(row.edition,1,9_999_999,"edition",at),date:date(row.date,at)};
}

function allocation(token: Token, kind: Allocation["kind"]): Allocation {
  const row = shape(token,["sku","language","site","ticket","copies"]);
  const at = token.bytes.from;
  return {kind, sku:identifier(row.sku,"sku",at),language:language(row.language,at),
    site:identifier(row.site,"site",at),ticket:identifier(row.ticket,"ticket",at),
    copies:quantity(row.copies,1,3000,"copies",at),bytes:token.bytes};
}

function previewAllocation(token: Token, kind: PreviewAllocation["kind"]): PreviewAllocation {
  const row = shape(token,["sku","language","site","ticket","copies"]);
  const at = token.bytes.from;
  return {kind, sku:identifier(row.sku,"sku",at),language:language(row.language,at),
    site:identifier(row.site,"site",at),ticket:identifier(row.ticket,"ticket",at),
    copies:quantity(row.copies,1,3000,"copies",at),bytes:token.bytes};
}

const AUTH_FIELDS = ["authorization","auth","id","sku","language","copies","part","index","seq","parts","blocks","declaration"];

function authorizationEntry(token: Token): AuthorizationEntry {
  const at = token.bytes.from;
  const row = token.fields;
  const unknown = Object.keys(row).filter(key=>!AUTH_FIELDS.includes(key));
  requireInput(unknown.length===0,"fields",at,"授权标签的字段与交换约定不符");
  const idText = row.authorization ?? row.auth ?? row.id;
  requireInput(typeof idText === "string" && idText.length>0,"authorization",at,"授权记录缺少授权编号");
  if (row.authorization && row.auth) {
    requireInput(row.authorization===row.auth,"authorization",at,"同一授权使用了不一致的编号");
  }
  if ((row.authorization || row.auth) && row.id) {
    requireInput((row.authorization ?? row.auth)===row.id,"authorization",at,"同一授权使用了不一致的编号");
  }
  const authorization = identifier(idText,"authorization",at);
  const sku = identifier(row.sku ?? "","sku",at);
  const locale = language(row.language ?? "",at);
  const copies = quantity(row.copies ?? "",1,3000,"copies",at);
  const partText = row.part ?? row.index ?? row.seq;
  const partsText = row.parts ?? row.blocks;
  let part: number | null = null;
  let parts: number | null = null;
  if (partText !== undefined || partsText !== undefined) {
    requireInput(partText !== undefined && partsText !== undefined,"authorization_part",at,"授权分片必须同时给出序号和总数");
    part = quantity(partText,1,9999,"part",at);
    parts = quantity(partsText,1,9999,"parts",at);
    requireInput(part <= parts,"authorization_part",at,"授权分片序号超出分片总数");
  }
  let declaration: string | null = null;
  if (row.declaration !== undefined) declaration = identifier(row.declaration,"declaration",at);
  return {kind:"authorize",authorization,sku,language:locale,copies,part,parts,declaration,bytes:token.bytes};
}

interface Opening {
  batch: Batch;
  entries: Transfer["entries"];
  from: number;
  cancelled: boolean;
}

interface Title {
  sku: string;
  language: string;
  copies: number;
  edition: number;
  start: Bytes;
  value: string;
  valueBytes: Bytes | null;
}

interface SampleDraft extends Title {
  site: string;
  declaration: string;
}

export class Exchange {
  private open: Opening | null = null;
  private book: Title | null = null;
  private sample: SampleDraft | null = null;

  constructor(private readonly accept: (item: Transfer)=>void) {}

  private beginBook(token: Token) {
    const row = shape(token,["sku","language","copies","edition"]);
    const at = token.bytes.from;
    this.book = {sku:identifier(row.sku,"sku",at),language:language(row.language,at),
      copies:quantity(row.copies,1,3000,"copies",at),edition:quantity(row.edition,1,9999,"book_edition",at),
      start:token.bytes,value:"",valueBytes:null};
  }

  private beginSample(token: Token) {
    const at = token.bytes.from;
    const row = token.fields;
    const allowed = ["sku","language","copies","edition","site","declaration","decl"];
    requireInput(Object.keys(row).length>=6 && Object.keys(row).every(key=>allowed.includes(key)) &&
      ["sku","language","copies","edition","site"].every(key=>Object.hasOwn(row,key)) &&
      (Object.hasOwn(row,"declaration") || Object.hasOwn(row,"decl")),
      "fields",at,"样刊标签的字段与交换约定不符");
    const declarationText = row.declaration ?? row.decl ?? "";
    this.sample = {sku:identifier(row.sku,"sku",at),language:language(row.language,at),
      copies:quantity(row.copies,1,3000,"copies",at),edition:quantity(row.edition,1,9999,"book_edition",at),
      site:identifier(row.site,"site",at),declaration:identifier(declarationText,"declaration",at),
      start:token.bytes,value:"",valueBytes:null};
  }

  private record(item: Transfer["entries"][number]) {
    const batch = this.open;
    requireInput(batch && !batch.cancelled,"closed",item.bytes.from,"批次已经撤回");
    requireInput(batch.entries.length < 2048,"entry_limit",item.bytes.from,"单批书目超过上限");
    batch.entries.push(item);
  }

  private title(token: Token): void {
    const item = this.book!;
    const at = token.bytes.from;
    if (token.kind === "text") {
      requireInput(!item.valueBytes && Array.from(token.value).length <= 280,"title_limit",at,"书名超出允许长度");
      item.valueBytes = token.bytes;
      item.value = token.value.normalize("NFC");
      return;
    }
    requireInput(token.kind === "close" && token.name === "book","title",at,"书名内不能嵌入其他标记");
    requireInput(item.valueBytes && item.value.trim() && !/[\r\n\t]/.test(item.value),"title",at,"书名为空或跨行");
    this.record({kind:"book",sku:item.sku,language:item.language,copies:item.copies,edition:item.edition,title:item.value,
      bytes:{from:item.start.from,to:token.bytes.to}, titleBytes:item.valueBytes});
    this.book = null;
  }

  private sampleTitle(token: Token): void {
    const item = this.sample!;
    const at = token.bytes.from;
    if (token.kind === "text") {
      requireInput(!item.valueBytes && Array.from(token.value).length <= 280,"title_limit",at,"样刊书名超出允许长度");
      item.valueBytes = token.bytes;
      item.value = token.value.normalize("NFC");
      return;
    }
    requireInput(token.kind === "close" && (token.name === "sample" || token.name === "preview"),
      "title",at,"样刊书名内不能嵌入其他标记");
    requireInput(item.valueBytes && item.value.trim() && !/[\r\n\t]/.test(item.value),"title",at,"样刊书名为空或跨行");
    this.record({kind:"sample",sku:item.sku,language:item.language,copies:item.copies,edition:item.edition,
      site:item.site,declaration:item.declaration,title:item.value,
      bytes:{from:item.start.from,to:token.bytes.to}, titleBytes:item.valueBytes});
    this.sample = null;
  }

  step(token: Token): void {
    const at = token.bytes.from;
    if (this.book) {
      this.title(token);
      return;
    }
    if (this.sample) {
      this.sampleTitle(token);
      return;
    }
    if (token.kind === "text") {
      requireInput(/^[\r\n\t ]*$/.test(token.value),"text",at,"只有书名可携带正文");
      return;
    }
    if (token.kind === "open" && token.name === "batch") {
      requireInput(!this.open,"overlap",at,"当前批次尚未收尾");
      this.open = {batch:batchFrom(token),entries:[],from:at,cancelled:false};
      return;
    }
    const current = this.open;
    requireInput(current,"batch",at,"书目记录应在批次内");
    if (token.kind === "close" && token.name === "batch") {
      this.accept({batch:current.batch,entries:current.entries,cancelled:current.cancelled,
        bytes:{from:current.from,to:token.bytes.to}});
      this.open = null;
      return;
    }
    requireInput(!current.cancelled,"cancelled",at,"撤回后不能追加书目");
    if (token.kind === "empty" && token.name === "cancel") {
      shape(token,[]);
      current.cancelled = true;
      return;
    }
    if (token.kind === "open" && (token.name === "book")) {
      this.beginBook(token);
      return;
    }
    if (token.kind === "open" && (token.name === "sample" || token.name === "preview")) {
      this.beginSample(token);
      return;
    }
    if (token.kind === "empty" && (token.name === "lend" || token.name === "loan" || token.name === "borrow")) {
      this.record(previewAllocation(token,"lend"));
      return;
    }
    if (token.kind === "empty" && (token.name === "giveback" || token.name === "preview-return" ||
      token.name === "loan-return" || token.name === "borrow-return")) {
      this.record(previewAllocation(token,"giveback"));
      return;
    }
    if (token.kind === "empty" && (token.name === "authorize" || token.name === "authorization" || token.name === "grant")) {
      this.record(authorizationEntry(token));
      return;
    }
    requireInput(token.kind === "empty" && (token.name === "send" || token.name === "return" || token.name === "receive"),
      "record",at,"交换材料内出现未知的书目记录");
    this.record(allocation(token,token.name));
  }

  finish(at: number): void {
    requireInput(!this.open && !this.book && !this.sample,"open_batch",at,"最后一批材料没有完整收尾");
  }
}
