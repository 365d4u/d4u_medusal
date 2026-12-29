---
name: d4u-pay
description: 用 d4u CLI 开具本人手工美元收款账单、查询状态与实付、获取或生成收款短链、重发邮件邀请及作废未付账单。
---

使用 d4u 0.16.0 或以上版本，先执行 `d4u whoami` 确认账号具备 `pay-cli-read`、`pay-cli-create` 或 `pay-cli-manage` 权限。所有命令均支持 `--json`（stdout 仅输出单个 JSON，诊断信息输出到 stderr）。Agent 调用建议设置 `D4U_ACTOR_MODE=ai` 便于审计标注。

## 六大核心命令

```sh
# 1. 开具单行手工账单（美元文本，100 与 100.00 均为 USD 100.00 = 10000 分）
d4u pay create --title "Custom Pendant Deposit" --amount 100.00 --email a@b.com --note "Pendant deposit" --short --json

# 2. 多行清单预演与开单（items.json 仅收数组：[{"title":"Pendant","unit_price":"80.00","quantity":1}]）
d4u pay create --file items.json --email a@b.com --dry-run
d4u pay create --file items.json --email a@b.com --short --json

# 3. 列表查询（仅本人手工账单，邮箱脱敏且不批量出链；--status 支持 unpaid|paid|void）
d4u pay list --status unpaid --email a@b.com --q Pendant --limit 20 --json

# 4. 账单详情（接受正整数或 INV- 前缀，禁用模糊匹配）
d4u pay get INV-123456 --json

# 5. 获取付款链接（默认仅长链走读；--short 需 pay-cli-create，可由 config pay.short 控制默认，--no-short 覆盖）
d4u pay link INV-123456
d4u pay link INV-123456 --short --json

# 6. 重发邮件邀请（沿用账单原邮箱，禁止临时换邮箱）与作废未付账单（必须显式 --yes）
d4u pay resend INV-123456 --json
d4u pay void INV-123456 --yes --json
```

## 必须遵守的安全与业务纪律

1. **金额与输入规范**：金额统一美元十进制字符串（拒绝科学计数法、千分位逗号、负数、零及超过两位小数，单张总额不超过 USD 1,000,000.00）。单项模式（`--title` + `--amount`）与 `--file items.json` 互斥；`items.json` 只允许 `title`、`unit_price`、`quantity` 三字段。禁止传入 `target_order_id`、`metadata`、`no_ocean_limit`、`provider` 或自定义短链参数。
2. **客户可见文案防泄密（Item 934）**：`--title` 和 `--note` 会直接展示在客户账单页与账单邮件中，**严禁写入内部编号**（如 `CO_...`、`CC_...` 或内部 UUID）。
3. **高额与作废显式确认门禁**：总额**严格超过 USD 2,000.00** 的创建，或任何 `void` 操作，服务端均要求显式传入 `--yes`（或 `--confirm`），缺确认返回 `409 CONFIRM_REQUIRED`。Agent 与脚本**严禁在未获人工确认时自动补 `--yes`**。
4. **幂等键与故障恢复纪律**：
   - `create` 与 `resend` 默认自动生成 RFC UUID 幂等键，脚本建议预先持久化并传 `--idempotency-key <uuid>`；断连或超时重试**必须沿用原身份、原键、原参数**，异参会返回 `409 IDEMPOTENCY_CONFLICT`。
   - 开单成功但返回 `warnings: ["SHORT_UNAVAILABLE"]` 时退出码仍为 `0`：**严禁换新键重开账单**，只需分享返回的长链或补跑 `d4u pay link <bill_no> --short`。
   - `void` **绝不自动重试**；若遇网络超时或 `VOID_UNCERTAIN`，必须先执行 `d4u pay get <bill_no>` 核对终态，禁止盲目重跑。
5. **邮件状态与 Comms Center 开关说明**：输出明确区分 `not_requested`（未填邮箱）、`disabled`（邮件开关关闭）、`pending_confirm`（`--dry-run` 预演）与 `queued`（已入队）。**`queued` 仅表示已写入出箱，不代表已送达客户**；若后台 Comms Center 关闭了 `invoice` 邮件模板，出箱会被置为 `suppressed`（`TEMPLATE_DISABLED`）。
6. **权限隔离与全角色禁区**：三个权限均为 CLI-only（不开放运营台网页登录），`pay-cli-create` 与 `pay-cli-manage` 各自隐含 `pay-cli-read` 且互不隐含。所有人（含超级管理员）仅能查询和操作本人创建的普通人工账单；`d4u pay` 不提供退款、手工标已付、扣款、回调模拟或支付限额豁免入口，不自动复制剪贴板或外发聊天消息。
