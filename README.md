# 冰场各支路用量、场务窗口和营业合同

业务样本由合成记录组成，`records.json` 按收件来源分组，每条原始记录有 `id`。各组会保留晚到、部分确认或有争议的原始来件。

每个窗口按场馆当地时间 RFC 3339 取半开区间，冷量用整数份记 15 分钟现物耗量。总供给和各支路上限同时适用。合同优先层只在原承诺尚可实现时适用，`maintenance_min` 是该模块获批准开始修复后保留的最低冷量。已确认用量按实际开场分钟核算。有效总表扣除有证据的修复和被证实的支路量后，恰好一处营业支路缺表时可暂挂余量，缺表处超过一个则列为未结。停场按合同分钟补贴，金额均为分。

- `rinks` 包含 `id`, `branch`, `adjacent`, `maintenance_min`。
- `capacity` 包含 `id`, `start`, `end`, `total`, `branches`。
- `contracts` 包含 `id`, `tenant`, `needs`, `quantity`, `net_minutes`, `alternative`, `priority`, `rate`, `stopped`。
- `events` 包含 `id`, `rink`, `contract`, `action`, `at`。
- `meters` 包含 `id`, `capacity`, `meter`, `quantity`, `purpose`, `verified`, `replaces`。

使用 Node.js 22.23.4。`npm run records` 查看资料类别和数量，`npm run records -- rinks` 查看一组原始内容，`npm test` 检查记录编号及引用。

`requested_start` 是营业约定的开始时间，`approved_at` 为空表示尚未承诺。改场的分支耗量另见 `alternative_quantity`。场务指令的 `authorized_units` 是这一次修复已要求保留的冷量，未另给时适用冰面登记的 `maintenance_min`。`change_offer` 只提出窗口，`accept_shortened` 引用运营方实际接受的提议。`statements` 是会计已登记原账，订正回传带 `received` 时间。

合同的 `continues_after_interruption` 标明中断后能否继续接待，`shortened_by_consent` 表示运营方可以接受少于约定时长的改场。旧账保存会计当时记录的金额。

冷源班组可先报计划供量。新报量的 `reported` 是收到该报文的时间，`replaces` 指向同一供量窗口的旧报量。场务的 `stopped` 只描述本条记录所列冰面的实际停场。

## 经营服务

`src/` 是零外部依赖的 Node.js 服务（node:http），只承接合同、报量、现场回报与计量归集，不控制设备、不判断现场安全。

- `src/time.mjs`：半开区间、跨零点去重、按重合分钟摊分。
- `src/ledger.mjs`：原始来件校验与索引；`replaces` 链解析、引用完整性、改场合规（冰面可接受范围、连续时间窗、`shortened_by_consent`、`continues_after_interruption`）。
- `src/usage.mjs`：按冰面 FIFO 配对 open/stopped 与修复事件；联用合同只计各片同时开场分钟，单片仍开分钟保留；只有 `accept_shortened` 确认的窗口算改场履约。
- `src/capacity.mjs`：修复留量先保（`authorized_units`，缺省取 `maintenance_min`，未完工修复按最低留量挂账），总供给与支路上限同时校验；已承诺合同按 `priority` 排序，未承诺合同只做可接评估。
- `src/metering.mjs`：有效总表扣除有证据的修复量与已证实支路量；恰好一处营业支路缺表时暂挂余量并注明证据，缺表处超过一个列未结；修复冷量不计入租户营业量；支持账期截止视角（`asOf`）。
- `src/billing.mjs`：四类费用分列——`original_business`、`change_business`、`stopped_credit`（不可追罚的临时停场）、`no_cooling_credit`（面已预约却无可用冷量）；已关账保留原金额，订正只出差额。
- `src/service.mjs` / `src/server.mjs`：用例装配与 HTTP 入口。

### 接口

| 方法与路径 | 用途 |
| --- | --- |
| `GET /health` | 存活检查 |
| `GET /staff/windows` | 场务视角：各供量窗口总供给、修复必留、已承诺与可承诺余量（含支路） |
| `GET /staff/metering/:window?` | 计量归集、暂估与缺表解释 |
| `GET /tenants/:tenant/activities` | 运营人视角：可继续办的活动、原/替代方案可行性、自身费用责任 |
| `GET /bills` / `GET /bills/:contract` | 已承诺合同的分列账单 |
| `GET /reconciliations` | 已关账与当前计量视图的差额对账 |
| `GET /capacity-trail` | 计划报量与改报的证据链 |
| `POST /ingest` | 追加来件；整批校验通过才落账，坏数据不污染台账 |

启动：`npm start`（默认 8080，可用 `PORT` 覆盖）。测试：`npm test`。

### 样本口径（records.json）

- cap2 改报后 B 支路上限 7：修复必留 4 + CN1 摊量 3 恰好顶满；CN1 缺的 16 分钟按无可用冷量赔付（16 × 350 分）。
- CN2 在 RC 只兑现 30 分钟，25 分钟临时停场补贴（25 × 175 = 4375 分）；运营方确认的 RA 改场 30 分钟单独计营业费，合计 60 × 480 = 28800 分，与已关账 AC1 一致。
- cap2 计量：有效总表 RE5=26，减 B 修复 4、A 支路 10，唯一缺表的 C 支路暂估 12；结账时点仅见 RE1=24 时暂估 10，RE5 订正后差额 +2 份，旧账金额不动。
- CN3 未正式承诺不出账单；原冰面 RB 不可接，替代冰面 RC 可行，运营人可据此选择。
