# 多语书屋增补材料台

用本地命令接收合成的捐赠书目，核对指定来源是否可以投放、书屋实收及尚未到达份数，并按字节查回所引用的材料。示例里包含中文和高棉文图册。

```sh
npm ci
npm run build
npm start -- --help
npm test
npm run acceptance
```

## 从清单生成交换材料

```sh
npm start -- encode --catalog samples/catalog.json --material samples/material.json --output /tmp/books.exchange
npm start -- inspect --catalog samples/catalog.json --file /tmp/books.exchange --chunk 13
npm start -- compare --catalog samples/catalog.json --file /tmp/books.exchange --widths 1,57,4096
```

输入是受限的标记格式。一个材料包由若干 `batch` 依次组成，包含来源、批次号、递增版次与日期。每条 `book` 包含书号、语种、版次及份数，正文为书名，允许五种基本实体转义。调拨、点收和撤销尚未点收的部分分别用 `send`、`receive`、`return` 空标记，引用同一书号、语种、目的站和回执号。只在批次完整收尾后更新库存；批次尾前的 `cancel` 记取消回执。原始文字和范围是半开的 UTF-8 字节位置。

`inspect --partial yes` 保留坏材料之前已经正式收齐的状态和停止原因。通常读入失败会将诊断写到标准错误并返回状态码 2。生成材料与保存证明需要独立的新路径，以防覆盖既有文件。

## 查看可发范围和收件

所有查询需要 `--catalog` 和 `--file`。`site --id sun` 可查站点未收数量和容量。`tickets` 按站点、来源和回执排序，支持按 `--status` 筛选及用 `--after` 接续。可用 `plan --demand samples/demand.json` 看建议，以输入顺序分配余量；`reconcile --tally samples/tally.json` 按书架材料核对实收。建议和盘点报告是查询，实际变动通过新交换批次记录。

`book` 可回看当前书名的原文，`ticket` 返回正式调拨和相关动作的原始范围。`certify --selection samples/selection.json --save /tmp/books.proof` 保存供复算的证明，再用 `verify --certificate /tmp/books.proof` 检查所使用的材料及有效的库存与回执。证明的哈希用于检查一致性，证据源和登记仍应由值班员保管。

`trace` 按字节区间反查关联状态，`receipts` 按原接收顺序分页，`inventory` 查书目库存，`flows` 汇总各站点往返，`availability` 判断某目的地实际可收的书目份数，`window` 检查已登记版次中的缺口。

## 样刊预览与正式授权

活动宣传前捐赠方先送的样刊带独立声明，只登记为预览件，**不会**进入 `inventory`、`plan`、`availability` 等正式可发范围，也不占用站点正式容量；教师试看的借出与归还要单独留痕。正式材料仍用 `book`、`send`、`receive`、`return` 记录，与样刊可以放在同一个批次（同一箱）中，展示件等待授权不阻塞同箱正式材料收尾。

交换格式在原有标签外增加：

- `<sample sku language copies edition site declaration="声明编号">书名</sample>`：带独立声明的样刊入库，字节范围与书名原文像 `book` 一样保留证明；同义标签 `<preview>` 也可解析。
- `<lend sku language site ticket copies/>`：样刊借给教师试看，回执号按来源唯一，借出份数不能超过该站点同作品的可试看余量；`<loan>`、`<borrow>` 为同义标签。
- `<giveback .../>`：样刊归还，核销对应借出回执；也可以用正式 `<return>` 标签引用样刊借出回执。`<preview-return>`、`<loan-return>`、`<borrow-return>` 为同义标签。
- `<authorize authorization="授权编号" sku language copies [part="1" parts="2"] [declaration="声明编号"]/>`：正式授权记录。带 `part/parts` 的授权分片可以跨批次（也跨读取分块）到达，收齐前状态为 `incomplete`，不改变正式额度；收齐当批把合格（同来源、同书号、同语种，且声明匹配）的样刊一次性纳入同一作品的正式库存，累计推广份数不会超过已登记样刊，已归还的样刊仍属于同一批样刊队列，不会被第二次计入。`<authorization>`、`<grant>` 标签名和 `auth`、`id` 编号属性同样接受。

完整示例见 `samples/preview-material.json`（含分片授权、中途归还、正式与样刊同箱、未收齐授权和重复批次）：

```sh
npm start -- encode --catalog samples/catalog.json --material samples/preview-material.json --output /tmp/preview.exchange
npm start -- preview --catalog samples/catalog.json --file /tmp/preview.exchange
npm start -- site --catalog samples/catalog.json --file /tmp/preview.exchange --id sun
npm start -- authorizations --catalog samples/catalog.json --file /tmp/preview.exchange
npm start -- sample --catalog samples/catalog.json --file /tmp/preview.exchange --source donor --sku Atlas --language zh --site sun
```

`preview`（别名 `samples`）给出预览清单，每行含 `samples`（样刊总数）、`previewable`（当前可试看）、`lent`（试看中）、`returned`（累计已归还）、正式库存与推广数，以及 `activatedBy` / `authorizations[].activatedBatch`——即后续哪一笔授权（哪个批次的哪条记录）真正让份额可用。`site --id` 的结果新增 `preview.languages`，按语种给出 `distributable`（正式可发）、`previewable`（可试看）、`lent`、`returned` 与容量余量；正式取件的 `send` 仍逐项校验站点总容量。`sample` 像 `book` 一样按字节读回样刊书名、借出、归还和激活授权原文；`trace` 的结果新增 `samples`、`previewTickets`、`authorizations` 三组反查。

同一 `source/id` 批次内容哈希一致时只记 `duplicate`，已正式确认的箱不会重复入账；内容改变报 `batch_identity`。未收齐的授权和退回批次的重发都不会改变正式投放范围。`inspect` 报告新增 `preview` 汇总，`compare` 的指纹也覆盖样刊、预览回执与授权状态。
