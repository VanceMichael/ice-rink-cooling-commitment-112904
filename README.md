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
