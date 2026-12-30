# `go-edge`（`zl-edge`）— 啫喱小站 Go 轻量边缘网关

零 CGO、单静态二进制的轻量 Go 边缘服务，用于把高并发、I/O 密集或匿名易刷流量从 2C2G 单 worker Python 主进程剥离，通过 Nginx 按路径灰度切流与一键回滚。

## 当前已实现路由（阶段 1～3）

| 方法 | 路径 | 职责 | 兼容说明 |
|---|---|---|---|
| `GET` | `/api/v1/captcha/challenge` | 服务端纯 Go 滑块拼图渲染 + Redis 存 `captcha:{token}`（TTL 120s） | 30/60s 按 IP 限流，不返回 `gap_x` |
| `POST` | `/api/v1/captcha/verify` | Redis `GETDEL` 原子一次校验 + 写 `captcha_verified:{token}`（TTL 300s） | 30/60s 限流，Python 登录/注册/OTP 无缝消费 |
| `GET` | `/api/v1/app/release` | 读取离线 `ML-DSA-65` 签名清单（`mtime+size` 内存热缓存，更新文件零重启生效） | 原样保留 `manifest_json` 字节 |
| `GET` | `/api/v1/profile/media/{image_id}/{variant}` | 私有相册 **32 KiB 零缓冲流式代理**（HKDF-SHA512 `jwt:profile_media` 票据验签 + PG 单次 JOIN 鉴权 + 公开布局白名单核对 + COS V5 签名直连流式透传 + 512B 魔数嗅探） | 替换 Python 整包缓冲（50 MB → 32 KiB），保留 `private, no-store` / `nosniff` / `no-referrer` |
| `GET`/`PUT`/`DELETE` | `/api/v1/educlient/preselection/selection/{term}` | 选课实时同步长轮询网关：**单条共享 Redis `PSUBSCRIBE course-selection:*` 内存广播扇出**（替代每连接 1 条 Redis 连接）+ `AES-256-GCM + AAD` 加解密 + PG 行锁串行 + 按用户限流与并发上限（单用户 8 / 总计 2000） | 与 Python 双向密文互通、共用 `ratelimit:*` 与 `course-selection:*` 频道 |
| `GET` | `/api/v1/health` / `/healthz` / `/readyz` | 存活与 Redis / PostgreSQL 连通性探针 | 供 systemd 与本地验收使用 |

## 独立图片处理后台 Worker（阶段 4：`cmd/zl-image-worker`）

将高 CPU/内存的图片缩放与 WebP（`quality=85, method=6`）编码从 Python 主 API 进程剥离为独立零 CGO 二进制，通过 PostgreSQL `image_processing_jobs` 租约队列（`FOR UPDATE SKIP LOCKED`）无缝接管：

- 同样复用 `/etc/furry-zjut/api.env`，使用 `github.com/gen2brain/webp`（基于 `wazero` 纯 Go WASM 运行官方 `libwebp`，服务器零 `libvips`/`cwebp` 依赖）。
- 处理前先调用 `image.DecodeConfig` 拦截超过 `IMAGE_MAX_PIXELS`（默认 40MP）的解压炸弹。
- 切换步骤：先在 `/etc/furry-zjut/api.env` 确认启动 [furry-zjut-image-worker.service](../deploy/systemd/furry-zjut-image-worker.service)（`Nice=10`、`CPUQuota=120%`、`MemoryMax=384M`），再将 Python API 的 `IMAGE_WORKER_ENABLED=false` 重启即可无缝移交，零任务丢失。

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

1. 直接复用 `/etc/furry-zjut/api.env`，无需复制密钥；默认监听 `127.0.0.1:8081`。
2. 上传 `bin/zl-edge` 至 `/opt/furry-zjut/edge/zl-edge` 并安装 [furry-zjut-edge.service](../deploy/systemd/furry-zjut-edge.service)。
3. 本地探活：`curl -fsS http://127.0.0.1:8081/readyz` 与 `/api/v1/app/release`。
4. 在 Nginx 中参考 [api.example.com.conf](../deploy/nginx/api.example.com.conf) 添加 `location ^~ /api/v1/captcha/` 与 `location = /api/v1/app/release` 转发到 `127.0.0.1:8081`；如需回滚，改回 `8000` 并 `nginx -s reload` 即可。
