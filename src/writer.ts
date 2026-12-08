import { date,identifier,language,whole,Exchange } from "./exchange.js";
import { Catalog } from "./catalog.js";
import { Ledger } from "./ledger.js";
import { requireInput,Scanner } from "./markup.js";

interface Book {
  kind:"book";
  sku:string;
  language:string;
  title:string;
  copies:number;
  edition:number;
}

interface Sample {
  kind:"sample";
  sku:string;
  language:string;
  title:string;
  copies:number;
  edition:number;
  site:string;
  declaration:string;
}

interface Movement {
  kind:"send" | "return" | "receive" | "lend" | "giveback";
  sku:string;
  language:string;
  copies:number;
  site:string;
  ticket:string;
}

interface Authorization {
  kind:"authorize";
  authorization:string;
  sku:string;
  language:string;
  copies:number;
  part?:number;
  parts?:number;
  declaration?:string;
}

type Entry = Book | Sample | Movement | Authorization;

interface Record {
  source:string;
  id:string;
  date:string;
  edition:number;
  entries:Entry[];
  cancelled:boolean;
}

function object(value:unknown,keys:string[],index:number):{[key:string]:unknown} {
  requireInput(value && typeof value==="object" && !Array.isArray(value),"encoding",index,"材料必须是对象");
  const row=value as {[key:string]:unknown};
  requireInput(Object.keys(row).length===keys.length && keys.every(key=>Object.hasOwn(row,key)),
    "encoding",index,"字段与当前材料格式不符");
  return row;
}

function entry(value: unknown,index:number):Entry {
  const base=value as {kind?:unknown} | undefined;
  const rawType=base?.kind;
  const type=rawType==="preview" ? "sample" : rawType==="borrow" ? "lend" :
    rawType==="authorization" || rawType==="grant" ? "authorize" : rawType;
  requireInput(type==="book" || type==="send" || type==="return" || type==="receive" ||
    type==="sample" || type==="lend" || type==="giveback" || type==="authorize",
    "kind",index,"材料记录类型无效");
  if(type==="book"){
    const row=object(value,["kind","sku","language","title","copies","edition"],index);
    const title=row.title;
    requireInput(typeof title==="string" && title.trim() && Array.from(title).length<=280 &&
      !/[\u0000-\u001f\uD800-\uDFFF]/u.test(title),"title",index,"书名字数或字符无效");
    return {kind:type,sku:identifier(row.sku,"sku",index), language:language(row.language,index),
      title:title.normalize("NFC"),copies:whole(row.copies,1,3000,"copies",index),
      edition:whole(row.edition,1,9999,"edition",index)};
  }
  if(type==="sample"){
    const row=object(value,["kind","sku","language","title","copies","edition","site","declaration"],index);
    const title=row.title;
    requireInput(typeof title==="string" && title.trim() && Array.from(title).length<=280 &&
      !/[\u0000-\u001f\uD800-\uDFFF]/u.test(title),"title",index,"样刊书名字数或字符无效");
    return {kind:type,sku:identifier(row.sku,"sku",index),language:language(row.language,index),
      title:title.normalize("NFC"),copies:whole(row.copies,1,3000,"copies",index),
      edition:whole(row.edition,1,9999,"edition",index),
      site:identifier(row.site,"site",index),declaration:identifier(row.declaration,"declaration",index)};
  }
  if(type==="authorize"){
    const row=value as {[key:string]:unknown};
    const allowed=["kind","authorization","auth","id","sku","language","copies","part","parts","declaration"];
    const hasId=["authorization","auth","id"].some(key=>Object.hasOwn(row,key));
    requireInput(value && typeof value==="object" && !Array.isArray(value) && hasId &&
      ["sku","language","copies"].every(key=>Object.hasOwn(row,key)) &&
      Object.keys(row).every(key=>allowed.includes(key)),
      "encoding",index,"授权记录字段与格式不符");
    const idValue=row.authorization ?? row.auth ?? row.id;
    const result:Authorization={kind:type,authorization:identifier(idValue,"authorization",index),
      sku:identifier(row.sku,"sku",index),language:language(row.language,index),copies:whole(row.copies,1,3000,"copies",index)};
    if(row.part!==undefined || row.parts!==undefined) {
      requireInput(row.part!==undefined && row.parts!==undefined,"encoding",index,"授权分片必须同时给出 part 与 parts");
      result.part=whole(row.part,1,9999,"part",index);
      result.parts=whole(row.parts,1,9999,"parts",index);
      requireInput(result.part<=result.parts,"encoding",index,"授权分片序号超出总数");
    }
    if(row.declaration!==undefined) result.declaration=identifier(row.declaration,"declaration",index);
    return result;
  }
  const row=object(value,["kind","sku","language","copies","site","ticket"],index);
  return {kind:type,sku:identifier(row.sku,"sku",index),language:language(row.language,index),
    copies:whole(row.copies,1,3000,"copies",index),site:identifier(row.site,"site",index),ticket:identifier(row.ticket,"ticket",index)};
}

function parseBatch(value:unknown,index:number):Record {
  const row=object(value,["source","id","date","edition","entries","cancelled"],index);
  requireInput(typeof row.cancelled==="boolean" && Array.isArray(row.entries) && row.entries.length<=2048,
    "encoding",index,"批次记录容量或收尾标识不正确");
  return {source:identifier(row.source,"source",index),id:identifier(row.id,"batch",index),
    date:date(row.date,index),edition:whole(row.edition,1,9999999,"edition",index),
    entries:row.entries.map((item:unknown,entryIndex:number)=>entry(item,index*100000+entryIndex)),cancelled:row.cancelled};
}

function escape(text:string) {
  return text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&apos;");
}

function serialize(row:Entry) {
  const common=' sku="'+row.sku+'" language="'+row.language+'" copies="'+row.copies+'"';
  if(row.kind==="book") return "<book"+common+' edition="'+row.edition+'">'+escape(row.title)+"</book>";
  if(row.kind==="sample") return "<sample"+common+' edition="'+row.edition+'" site="'+row.site+
    '" declaration="'+row.declaration+'">'+escape(row.title)+"</sample>";
  if(row.kind==="authorize") {
    let text="<authorize authorization=\""+row.authorization+"\""+common;
    if(row.part!==undefined && row.parts!==undefined) text+=' part="'+row.part+'" parts="'+row.parts+'"';
    if(row.declaration) text+=' declaration="'+row.declaration+'"';
    return text+"/>";
  }
  return "<"+row.kind+common+' site="'+row.site+'" ticket="'+row.ticket+'"/>';
}

export function exportMaterials(input:unknown,catalog:Catalog) {
  requireInput(Array.isArray(input) && input.length>=1 && input.length<=4000,
    "encoding",0,"请选择1到4000笔书目批次");
  const scanner=new Scanner();
  const ledger=new Ledger(catalog);
  const exchange=new Exchange(transfer=>ledger.accept(transfer));
  const bytes:Buffer[]=[];
  let size=0;
  for(const [index,value] of input.entries()) {
    const batch=parseBatch(value,index);
    const encoded=['<batch source="'+batch.source+'" id="'+batch.id+'" edition="'+batch.edition+'" date="'+batch.date+'">\n',
      ...batch.entries.map(row=>serialize(row)+"\n"),batch.cancelled?"<cancel/>\n":"","</batch>\n"].join("");
    const block=Buffer.from(encoded);
    size+=block.length;
    requireInput(size<=16*1024*1024,"encoding",index,"生成的交换原件超过容量");
    scanner.push(block,token=>exchange.step(token));
    bytes.push(block);
  }
  scanner.finish(token=>exchange.step(token));
  exchange.finish(scanner.at);
  return {data:Buffer.concat(bytes,size),records:ledger.history().length};
}
