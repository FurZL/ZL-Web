# `go-edge`（`zl-edge` / `zl-image-worker`）— 啫喱小站 Go 轻量边缘网关与图片 Worker

零 CGO、静态单二进制的 Go 边缘服务与独立图片转码 Worker，用于把高并发、I/O 密集、长轮询与高 CPU/内存负载从 2C2G 单 worker Python 主进程剥离，通过 Nginx 按路径与请求方法灰度切流与一键回滚。

## `zl-edge` 已实现路由（阶段 1～3 & 5）

| 阶段 | 方法 | 路径 | 职责 | 兼容说明 |
|---|---|---|---|---|
| 1 | `GET` / `POST` | `/api/v1/captcha/challenge`、`/verify` | 纯 Go 滑块拼图渲染 + Redis `GETDEL` 原子一次校验 | 30/60s 按 IP 限流，Python 登录/注册/OTP 无缝消费 |
| 1 | `GET` | `/api/v1/app/release` | 读取离线 `ML-DSA-65` 签名清单（`mtime+size` 热缓存） | 原样保留 `manifest_json` 字节 |
| 2 | `GET` | `/api/v1/profile/media/{image_id}/{variant}` | 私有相册 **32 KiB 零缓冲流式代理**（HKDF `jwt:profile_media` + PG 单次 JOIN + COS V5 签名直连 + 512B 魔数嗅探） | 替换 Python 整包缓冲（50 MB → 32 KiB） |
| 3 | `GET`/`PUT`/`DELETE` | `/api/v1/educlient/preselection/selection/{term}` | 选课实时同步长轮询：**单条共享 Redis `PSUBSCRIBE course-selection:*` 内存扇出** + `AES-256-GCM + AAD` + PG 行锁 | 与 Python 双向密文互通、单用户 8 / 总计 2000 并发上限 |
| 5a | `GET` | `/api/v1/educlient/preselection/catalog/{term}`、`/notices` | 选课大目录按 `(term, revision)` **零拷贝原始 JSON + 预压缩 gzip 内存缓存**（singleflight 合并并发击穿）+ 轮次窗口实时计算 | 消除选课高峰数 MB JSONB 反复反序列化/序列化风暴 |
| 5b | `GET` | `/api/v1/site/{public-config,footer,legal}`、`/club/{intro,stats}`、`/announcements/published`、`/pages/{slug}`、`/images/`、`/images/{id}` | 首屏高频公开只读接口（有界 256 项短 TTL 内存缓存 + `club:stats:v1` 共享 Redis 缓存 + 单次 JOIN 画廊查询） | 挡掉日常 70–80% 公开读请求，混合路径仅分流 `GET/HEAD/OPTIONS` |
| 5c | `POST` | `/api/v1/images/upload-{intent,complete}`、`/api/v1/profile/me/images/upload-{intent,complete}` | 图片直传签发与并发 COS `HEAD` + `Range 0-511` 魔数核验落库（摄影师/管理无损权限守卫、客户端 WebP 派生图核验通过直置 `ready` 并实时失效图库缓存，否则自动回退 Worker） | 复用 HTTPS 连接池 1 RTT 并发完成多对象核验，与 `zl-image-worker` / `media` / `publicread` 构成完整纯 Go 图片闭环 |
| 1/5 | `GET` | `/api/v1/health`、`/api/v1/ready`、`/healthz`、`/readyz` | 存活与 PostgreSQL / Redis 并发探活 | 与 Python `/api/v1/ready` 返回格式一致（200 / 503） |

## 独立图片处理后台 Worker（阶段 4：`cmd/zl-image-worker`）

将高 CPU/内存的图片缩放与 WebP（`quality=85, method=6`）编码从 Python 主 API 进程剥离为独立零 CGO 二进制，通过 PostgreSQL `image_processing_jobs` 租约队列（`FOR UPDATE SKIP LOCKED`）无缝接管：

- 同样复用 `/etc/furry-zjut/api.env`，使用 `github.com/gen2brain/webp`（基于 `wazero` 纯 Go WASM 运行官方 `libwebp`，服务器零 `libvips`/`cwebp` 依赖）。
- 处理前先调用 `image.DecodeConfig` 拦截超过 `IMAGE_MAX_PIXELS`（默认 40MP）的解压炸弹。
- 内置轻量巡检与漏单自愈（替代 `backend/scripts/reconcile_image_jobs.py`）：
  - **常驻后台自动巡检**：默认每 10 分钟（`IMAGE_WORKER_RECONCILE_INTERVAL_SECONDS=600`，设为 `0` 关闭）扫描超过 5 分钟保护期（`IMAGE_WORKER_RECONCILE_GRACE_SECONDS=300`）仍停留在 `pending/processing` 且缺少队列记录的孤儿图片并幂等补单。
  - **手动切换立即对账**：仅扫描 `./zl-image-worker -reconcile`；停旧 Worker 后立即补齐 `./zl-image-worker -reconcile -apply -old-workers-stopped`。
- 切换步骤：启动 [furry-zjut-image-worker.service](../deploy/systemd/furry-zjut-image-worker.service)（`Nice=10`、`CPUQuota=120%`、`MemoryMax=384M`），再将 Python API 的 `IMAGE_WORKER_ENABLED=false` 重启即可无缝移交，零任务丢失。

## 本地测试与交叉编译（Windows PowerShell）

```powershell
Set-Location go-edge
go test -v ./...

# 交叉编译线上 linux/amd64 静态单二进制（零服务器依赖）
$env:GOOS = 'linux'; $env:GOARCH = 'amd64'; $env:CGO_ENABLED = '0'
go build -trimpath -ldflags="-s -w" -o bin/zl-edge ./cmd/zl-edge
go build -trimpath -ldflags="-s -w" -o bin/zl-image-worker ./cmd/zl-image-worker
```

## 线上部署与灰度切换（`furzl`）

1. 直接复用 `/etc/furry-zjut/api.env`，无需复制密钥；`zl-edge` 默认监听 `127.0.0.1:8081`。
2. 上传 `bin/zl-edge` 与 `bin/zl-image-worker` 至 `/opt/furry-zjut/edge/` 并安装对应 systemd 单元（[furry-zjut-edge.service](../deploy/systemd/furry-zjut-edge.service) / [furry-zjut-image-worker.service](../deploy/systemd/furry-zjut-image-worker.service)）。
3. 本地探活：`curl -fsS http://127.0.0.1:8081/readyz` 与 `/api/v1/ready`、`/api/v1/site/public-config`、`/api/v1/app/release`。
4. 在 Nginx 中参考 [api.example.com.conf](../deploy/nginx/api.example.com.conf) 按路径灰度切流至 `127.0.0.1:8081`；如需回滚，改回 `8000` 并 `nginx -s reload` 即可。
