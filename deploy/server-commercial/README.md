# Haizhu Infinity Canvas · 企业商业封闭服务器版 (`server-commercial` / `@hzc/server-commercial`)

面向商业 SaaS 运营与企业内部统一算力分发的**封闭式商用服务器版**（与开放式服务端物理分包）：

- **强制账号登录与封闭密钥隔离**：普通用户无法查看或自建任何上游 Endpoint / API Key；所有模型调用统一走平台加密托管的上游密钥池（`platform.sqlite` AES-256-GCM 密封）。
- **默认进入独立创作工作台**：登录后默认呈现**生图工作台**与**视频工作台**，生成结果支持一键**「送入当前画布 / 新建画布精修」**无缝衔接无限画布。
- **内置算力积分账本 + 充值卡密 + 支付回调**：
  - 调用前按实际非缓存调用次数**原子预扣积分**（余额不足返回 `402` 并引导充值）。
  - 上游调用失败、取消或跳过时**自动全额退回预扣积分**（`run_refund`）。
  - 支持后台批量生成充值卡密（兑换码），用户顶栏点击积分胶囊即可自助核销并查看流水明细。
  - 预留 `POST /api/webhooks/payment`（请求头 `x-hzc-signature` HMAC-SHA256 验签 + `orderId` 幂等入账），可对接微信支付、支付宝、Stripe 等网关。
- **独立 `/admin` 企业管理后台**：
  - **概览与运营配置**：设置开放/封闭注册、新用户赠送积分、全站积分流水统计。
  - **平台模型密钥池**：添加/批量导入上游模型 API Key、连通性测试、设置单次调用积分定价与启停状态。
  - **用户与积分调额**：创建账号、启停/设管理员、手工增减算力积分并记录审计备注。
  - **充值卡密管理**：批量签发指定面额卡密、一键复制分发、核销追踪与未用卡密作废。
  - **平台预置素材包与预置 Skill**：上传 `.hzpack` 素材包与 `SKILL.md`，全站登录用户开箱即用且不可篡改。

## 方式一：解压即用（无需 Docker，需 Node.js 22.13+）

```sh
# 1. 启动商业版服务（本机调试默认允许 localhost）
HZC_ADMIN_EMAILS=admin@example.com ./start.sh

# 2. 公网/反代部署（必须指定 HZC_ALLOWED_HOSTS）
HZC_HOST=0.0.0.0 HZC_ALLOWED_HOSTS=studio.example.com HZC_ADMIN_EMAILS=admin@example.com ./start.sh

# 3. 命令行创建首个管理员账号（当 HZC_SIGNUP=closed 时尤其实用）
./start.sh admin create-user admin@example.com 'StrongPass#2026' --admin
```

## 方式二：Docker Compose 部署

```sh
cp .env.example .env
# 编辑 .env 配置 HZC_ALLOWED_HOSTS、HZC_ADMIN_EMAILS 与 HZC_PAYMENT_WEBHOOK_SECRET
docker compose up -d --build
```

## 第三方支付回调签名规范（`POST /api/webhooks/payment`）

当设置了环境变量 `HZC_PAYMENT_WEBHOOK_SECRET` 时，外部支付网关或收银台后端可在收款成功后回调：

- **URL**：`POST https://<你的域名>/api/webhooks/payment`
- **Headers**：
  - `Content-Type: application/json`
  - `X-HZC-Signature: sha256=<hex(HMAC_SHA256(HZC_PAYMENT_WEBHOOK_SECRET, rawRequestBody))>`
- **Body 示例**：
  ```json
  {
    "orderId": "pay_20261118_0001",
    "email": "creator@example.com",
    "credits": 500,
    "amountCents": 4900,
    "currency": "CNY",
    "provider": "wechatpay"
  }
  ```
  （也可传 `"userId": "u_..."` 代替 `"email"`；相同 `orderId` 重复回调幂等返回 `{ "ok": true, "duplicate": true, "balance": ... }`，绝不重复加分。）
