import { z } from "zod";

/** 开发环境字段加密密钥（32 字节 hex）；生产必须显式覆盖，占位待接 KMS */
const DEV_FIELD_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

/** 环境变量启动时校验：缺配置直接失败，不等运行到一半才崩（后端规范 8 节） */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().default("postgres://restaurant:restaurant@127.0.0.1:5432/restaurant"),
  REDIS_URL: z.string().default("redis://127.0.0.1:6379"),
  JWT_SECRET: z.string().default("dev-only-secret"),
  /** access token 有效期（秒），默认 15 分钟 */
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(15 * 60),
  /** 种子脚本创建初始超级管理员时使用的初始密码（仅首次启动用） */
  SUPER_ADMIN_PASSWORD: z.string().min(8).default("Admin@123456"),
  /** 允许携带凭据（Cookie）跨域访问的前端源，多个用逗号分隔 */
  CORS_ORIGINS: z.string().default("http://localhost:5173,http://localhost:5175"),
  /**
   * 反向代理跳数：Express `trust proxy`。
   * 架构约定前面只有一层 Nginx（见《后端工程规范》§限流），默认 1；
   * 直连暴露（无代理）必须设 0，否则客户端可伪造 X-Forwarded-For 绕过限流；
   * CDN + 网关两层链路设 2。配错会让全局限流按代理 IP 计数（整站共用一个桶）。
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
  /** 登录防爆破：单 IP+工号在窗口期内的最大尝试次数 */
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  /** 登录防爆破限流开关（Redis 共享计数；可通过环境变量显式关闭做压测） */
  LOGIN_RATE_LIMIT_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  /** 数据库连接池显式配置：单实例最大连接数（需结合实例数与 PG max_connections 评估） */
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  /** 获取连接超时（毫秒） */
  DB_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  /** 空闲连接回收时间（毫秒） */
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
  /** 单条 SQL 超时（毫秒）；0 表示不限制 */
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().nonnegative().default(30_000),
  /** 桌码签名密钥（D11：qr_token = storeId + tableId + HMAC 签名，防篡改）；生产必填，可轮换 */
  QR_TOKEN_SECRET: z.string().min(16).default("dev-only-qr-secret"),
  /** 顾客游客令牌签名密钥（与员工 JWT_SECRET 隔离）；生产必填，禁止默认值 */
  GUEST_JWT_SECRET: z.string().min(16).default("dev-only-guest-secret"),
  /** 顾客会员账号令牌签名密钥（与员工/游客密钥隔离）；生产必填，禁止默认值 */
  CUSTOMER_MEMBER_JWT_SECRET: z.string().min(16).default("dev-only-member-secret"),
  /** 微信小程序 appid / secret（jscode2session）；不配置时微信登录接口返回未开放，不阻断其他功能 */
  WECHAT_MINI_APPID: z.string().optional(),
  WECHAT_MINI_SECRET: z.string().optional(),
  /**
   * 远程推送（Expo Push）总开关：开发/测试默认关闭（测试环境永不发真实网络请求），
   * 生产需显式 EXPO_PUSH_ENABLED=true；令牌未注册时只落站内通知，不影响业务。
   */
  EXPO_PUSH_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  /** Expo 推送服务访问令牌（Expo 项目开启 Push Security 时必填；未开启留空） */
  EXPO_PUSH_ACCESS_TOKEN: z.string().optional(),
  /** 顾客 H5 对外访问基地址（用于生成桌码绝对 URL：scanUrl = base + scanPath） */
  CONSUMER_APP_BASE_URL: z.string().url().default("http://localhost:5175"),
  /** 敏感字段（工资卡号）AES-256-GCM 加密密钥：32 字节 hex；生产必填，后续由 KMS 注入 */
  FIELD_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, "字段加密密钥须为 32 字节 hex")
    .default(DEV_FIELD_KEY),
  /** Agent 模型供应商（pi provider 名称） */
  AI_MODEL_PROVIDER: z.string().default("deepseek"),
  /** Agent 模型 ID */
  AI_MODEL_NAME: z.string().default("deepseek-v4-flash"),
  /** Agent 模型 API Key；生产必填，测试环境可空（注入 fake） */
  AI_MODEL_API_KEY: z.string().optional(),
  /** 门店群文字/图片消息保留天数（默认 90 天≈一个季度，定时任务清理过期消息与图片文件） */
  STORE_CHAT_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  /** 门店群防刷屏限流开关（独立于 NODE_ENV；测试/压测可显式关闭） */
  STORE_CHAT_RATE_LIMIT_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  /** 门店群每人每分钟文字消息上限（另有 10 秒突发上限，默认 6 条） */
  STORE_CHAT_TEXT_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),
  /** 门店群每人每分钟图片上限（另有 10 秒突发上限） */
  STORE_CHAT_IMAGE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  /** 门店群每人每分钟原图补传上限 */
  STORE_CHAT_ORIGINAL_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  /** 门店群语音对讲每人每分钟上限（Socket 通道，另有 10 秒突发上限） */
  STORE_CHAT_VOICE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(20),
  /** 门店群图片本地上传目录；缺省为 API 进程工作目录下 uploads/chat */
  CHAT_UPLOAD_DIR: z.string().optional(),
  /** 顾客接待聊天图片目录；缺省为 API 进程工作目录下 uploads/guest-chat */
  GUEST_CHAT_UPLOAD_DIR: z.string().optional(),
  /**
   * 顾客接待聊天域每日 sweep 定时（Asia/Shanghai；默认每天 04:00）。
   * 只清理 CLOSED/ABANDONED 或 DB 中已不存在的会话，OPEN/SETTLED 活跃桌台豁免。
   * 当前支持 `分 时 * * *`。
   */
  GUEST_CHAT_SWEEP_CRON: z.string().default("0 4 * * *"),
  /** 顾客扫码/登录/埋点公开接口限流开关（独立于 NODE_ENV；测试/压测可显式关闭） */
  CONSUMER_RATE_LIMIT_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  /** 顾客聊天限流总开关（独立于 NODE_ENV；测试/压测可显式关闭） */
  GUEST_CHAT_RATE_LIMIT_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  /** 单会话每日文本/图片消息条数上限（含顾客与员工；默认 1000） */
  GUEST_CHAT_SESSION_MSG_DAILY_LIMIT: z.coerce.number().int().nonnegative().default(1000),
  /** 单会话每日图片张数上限（顾客+员工共享；默认 50） */
  GUEST_CHAT_SESSION_MEDIA_DAILY_LIMIT: z.coerce.number().int().nonnegative().default(50),
  /** 单会话每日图片总字节上限（默认 100MB） */
  GUEST_CHAT_SESSION_MEDIA_DAILY_BYTES: z.coerce.number().int().nonnegative().default(100 * 1024 * 1024),
  /** 单店每日图片张数上限（默认 5000） */
  GUEST_CHAT_STORE_MEDIA_DAILY_LIMIT: z.coerce.number().int().nonnegative().default(5000),
  /** 单店每日图片总字节上限（默认 500MB） */
  GUEST_CHAT_STORE_MEDIA_DAILY_BYTES: z.coerce.number().int().nonnegative().default(500 * 1024 * 1024),
  /** 联系门店：同一 IP 每分钟最多新建咨询线程数（防单机脚本建线程；默认 5） */
  STORE_INQUIRY_CREATE_PER_MINUTE: z.coerce.number().int().positive().default(5),
  /** 联系门店：同一 IP 每小时最多新建咨询线程数（默认 30） */
  STORE_INQUIRY_CREATE_PER_HOUR: z.coerce.number().int().positive().default(30),
  /** 联系门店：单门店每日最多新建咨询线程数（兜底防刷线程占内存；默认 300） */
  STORE_INQUIRY_CREATE_PER_STORE_DAY: z.coerce.number().int().positive().default(300),
  /** 联系门店：同一 IP 跨线程 10 秒内最多发送消息数（默认 20） */
  STORE_INQUIRY_IP_SEND_BURST: z.coerce.number().int().positive().default(20),
  /** 联系门店：同一 IP 跨线程每分钟最多发送消息数（默认 60） */
  STORE_INQUIRY_IP_SEND_PER_MINUTE: z.coerce.number().int().positive().default(60),
  /** 联系门店：同一 IP 跨线程每分钟最多上传图片数（默认 15） */
  STORE_INQUIRY_IP_MEDIA_PER_MINUTE: z.coerce.number().int().positive().default(15),
  /** 联系门店：单门店每分钟最多接收顾客消息数（防多 IP 肉鸡集中刷屏员工收件箱；默认 120） */
  STORE_INQUIRY_STORE_SEND_PER_MINUTE: z.coerce.number().int().positive().default(120),
  /** 联系门店：单店推送窗口内最多推送次数（防批量咨询轰炸员工手机；默认 8） */
  STORE_INQUIRY_PUSH_STORE_BURST: z.coerce.number().int().positive().default(8),
  /** 联系门店：单店推送限流窗口（毫秒；默认 5 分钟） */
  STORE_INQUIRY_PUSH_STORE_WINDOW_MS: z.coerce.number().int().positive().default(5 * 60 * 1000),
  /** 媒体盘可用空间熔断比例（剩余空间低于 15% 拒绝新图片上传） */
  GUEST_CHAT_DISK_MIN_FREE_RATIO: z.coerce.number().min(0).max(1).default(0.15),
  /** 未绑定消息的 PENDING 媒体回收时长（毫秒，默认 30 分钟） */
  GUEST_CHAT_MEDIA_PENDING_TTL_MS: z.coerce.number().int().positive().default(30 * 60 * 1000),
  /** 顾客消息等待回复延迟推送（毫秒，默认 10 秒） */
  GUEST_CHAT_PUSH_DELAY_MS: z.coerce.number().int().positive().default(10_000),
  /** 等待升级提醒时长（毫秒，默认 2 分钟） */
  GUEST_CHAT_PUSH_ESCALATE_MS: z.coerce.number().int().positive().default(120_000),
  /** 同会话两次推送最小间隔（毫秒，默认 15 秒） */
  GUEST_CHAT_PUSH_THROTTLE_MS: z.coerce.number().int().positive().default(15_000),
  /** 群聊媒体签名 URL 有效期（秒，默认 10 分钟） */
  STORE_CHAT_MEDIA_SIGN_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  /** 群聊媒体签名密钥；生产必须覆盖默认开发值 */
  STORE_CHAT_MEDIA_SIGN_SECRET: z.string().min(16).default("dev-only-chat-media-sign-secret"),
  /** 媒体存储驱动：local=本地 uploads（开发/单机）；s3=S3/MinIO 私有桶（生产） */
  MEDIA_STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  MEDIA_S3_BUCKET: z.string().optional(),
  MEDIA_S3_REGION: z.string().default("us-east-1"),
  MEDIA_S3_ENDPOINT: z.string().optional(),
  MEDIA_S3_ACCESS_KEY_ID: z.string().optional(),
  MEDIA_S3_SECRET_ACCESS_KEY: z.string().optional(),
  MEDIA_S3_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("true")
    .transform((value) => value === "true"),
  /** PENDING 媒体回收定时扫描间隔（毫秒，默认 60 秒） */
  GUEST_CHAT_MEDIA_RECLAIM_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("环境变量校验失败：", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

// 生产环境安全底线：不允许使用默认 JWT 密钥
if (parsed.data.NODE_ENV === "production" && parsed.data.JWT_SECRET === "dev-only-secret") {
  console.error("生产环境必须显式配置 JWT_SECRET，禁止使用默认开发密钥");
  process.exit(1);
}
if (
  parsed.data.NODE_ENV === "production" &&
  parsed.data.SUPER_ADMIN_PASSWORD === "Admin@123456"
) {
  console.error("生产环境必须显式配置 SUPER_ADMIN_PASSWORD，禁止使用默认初始超管密码");
  process.exit(1);
}
if (parsed.data.NODE_ENV === "production" && parsed.data.QR_TOKEN_SECRET === "dev-only-qr-secret") {
  console.error("生产环境必须显式配置 QR_TOKEN_SECRET，禁止使用默认桌码签名密钥");
  process.exit(1);
}
if (parsed.data.NODE_ENV === "production" && parsed.data.GUEST_JWT_SECRET === "dev-only-guest-secret") {
  console.error("生产环境必须显式配置 GUEST_JWT_SECRET，禁止使用默认游客令牌密钥");
  process.exit(1);
}
if (
  parsed.data.NODE_ENV === "production" &&
  parsed.data.CUSTOMER_MEMBER_JWT_SECRET === "dev-only-member-secret"
) {
  console.error("生产环境必须显式配置 CUSTOMER_MEMBER_JWT_SECRET，禁止使用默认会员令牌密钥");
  process.exit(1);
}
if (parsed.data.NODE_ENV === "production" && parsed.data.FIELD_ENCRYPTION_KEY === DEV_FIELD_KEY) {
  console.error("生产环境必须显式配置 FIELD_ENCRYPTION_KEY，禁止使用默认开发密钥");
  process.exit(1);
}
// 生产环境 Agent 必须配置模型 Key，否则运行时才会失败——提前拦截
if (parsed.data.NODE_ENV === "production" && !parsed.data.AI_MODEL_API_KEY) {
  console.error("生产环境必须配置 AI_MODEL_API_KEY，否则 Agent 无法调用模型");
  process.exit(1);
}
if (
  parsed.data.NODE_ENV === "production" &&
  parsed.data.STORE_CHAT_MEDIA_SIGN_SECRET === "dev-only-chat-media-sign-secret"
) {
  console.error("生产环境必须显式配置 STORE_CHAT_MEDIA_SIGN_SECRET，禁止使用默认开发密钥");
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;

/** CORS 白名单（数组形式，供 cors 中间件使用） */
export const corsOrigins: string[] = env.CORS_ORIGINS.split(",")
  .map((s) => s.trim())
  .filter(Boolean);
