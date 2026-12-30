# EdgeOne Pages 部署说明

## 绑定与配置

1. 在 EdgeOne Pages 控制台新建项目，绑定 Git 仓库或上传构建产物。
2. 构建命令：`npm run build`；输出目录：`dist`。
3. 添加自定义域名 `www.example.com`，按控制台完成 DNS 验证与 HTTPS。

## SPA 路由回退

Vue Router 使用 `createWebHistory()`，需将未知前端路由回退到 `index.html`：

```text
/*  → /index.html   （仅前端站点）
```

不要将 API 域名配置成 SPA fallback。

### 静态文件直出（不可被 SPA 回退覆盖）

`npm run build` 会在 `dist/` 生成 `sitemap.xml` 和 `robots.txt`，并打包 `/.well-known/assetlinks.json`（Android Passkeys / Digital Asset Links 信任声明）、`/downloads/ZL-FUR-v1.0.3.apk`（正式签名 APK）与 `/downloads/furzl-school-helper.zip`（浏览器教务助手）。

默认站点地址为 `https://www.furzl.cn`。如果使用其他域名，构建前设置：

```dotenv
SITE_URL=https://www.furzl.cn
```

EdgeOne 上必须确保上述文件按静态文件原样返回，不能被 SPA fallback 覆盖成 `index.html`。部署后检查：

```bash
curl -I https://www.furzl.cn/sitemap.xml
curl -I https://www.furzl.cn/robots.txt
curl -I https://www.furzl.cn/.well-known/assetlinks.json
curl -I https://www.furzl.cn/downloads/ZL-FUR-v1.0.3.apk
```

上述路径均应返回 `200` 及对应真实 `Content-Type`（`application/xml`、`text/plain`、`application/json`、`application/vnd.android.package-archive`）；若返回 `text/html`，说明命中了 SPA 回退规则。

### HTTP 安全响应头建议

建议在 EdgeOne 控制台为 `www.furzl.cn` 响应规则统一追加：

- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- 与前端静态资源及 API/COS 域名匹配的 `Content-Security-Policy`

## 环境变量

生产构建前在控制台或 `.env.production` 配置：

```dotenv
VITE_API_BASE_URL=https://api.example.com/api/v1
```

`VITE_*` 只会进入浏览器构建产物，禁止放数据库密码、JWT Secret、COS Secret 等敏感信息。

后端生产环境设置 `APP_ENV=production` 后，`/docs`、`/redoc`、`/openapi.json` 会一并关闭，避免暴露接口清单。

## 发布流程

1. `npm ci`
2. `npm run build`，确认产物为 `dist/`
3. 先发布预览环境，验证路由、登录、上传、API CORS 和缓存
4. 正式发布后确认 HTTPS、缓存刷新和回滚能力
