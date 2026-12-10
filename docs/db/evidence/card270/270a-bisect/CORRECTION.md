# 二分结果更正（t06-assignment-recovery 用例 2）

`summary-d11.json` 把 `t06r`（用例 2）的首个坏提交记为 `e1437dea`（#265）。这是错的。

原因：`suites.json` 里 `t06r` 的用例名前缀 `checking a failed peer assignment keeps independent local choices` 同时匹配用例 1 和用例 2，`multi-bisect.mjs` 取第一条 `startsWith` 命中，于是把用例 1 的通过当成了 GOOD。由开发轮 r1 指出，编排者按各检查点原始 TAP 复核：

| 检查点（first-parent 序号） | 用例 2 | 用例 6 | 用例 7 |
| --- | --- | --- | --- |
| f76fffef（183） | ok | ok | ok |
| 67999466（184） | ok | ok | ok |
| 30eb2fc8（185，#192 卡 35A） | not ok | not ok | not ok |
| 77750205 / 4548e03b / fd301d66 | not ok | not ok | not ok |
| 89121df1（202）及之后至 4efae9e0、e1437dea | not ok | — | — |

结论：用例 2、6、7 都由 #192（`30eb2fc8`）引入，与 t20-staff-post200、wbint-t42-capability-fallback 同组。其余 10 个套件的判定用例名在各自套件内唯一，不受此问题影响。
