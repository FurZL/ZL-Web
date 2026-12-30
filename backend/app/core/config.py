"""应用配置。

所有配置从环境变量读取，通过 pydantic-settings 校验。
敏感密钥不进 Git，生产由 systemd 的 EnvironmentFile 注入。
"""

from __future__ import annotations

from functools import lru_cache

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # 基础
    app_env: str = Field(default="development", alias="APP_ENV")
    preselection_sync_enabled: bool | None = Field(default=None, alias="PRESELECTION_SYNC_ENABLED")
    preselection_index_url: str = Field(
        default="https://jwc.zstu.edu.cn/", alias="PRESELECTION_INDEX_URL"
    )
    app_name: str = Field(default="Furry ZJUT", alias="APP_NAME")
    debug: bool = Field(default=False, alias="DEBUG")
    secret_key: str = Field(default="replace-me", alias="SECRET_KEY")
    api_v1_prefix: str = Field(default="/api/v1", alias="API_V1_PREFIX")

    # 数据库
    database_url: str = Field(
        default="postgresql+psycopg://furry_app:furry_dev_password@localhost:5432/furry_zjut",
        alias="DATABASE_URL",
    )
    db_pool_size: int = Field(default=5, alias="DB_POOL_SIZE")
    db_max_overflow: int = Field(default=2, alias="DB_MAX_OVERFLOW")

    # Redis
    redis_url: str = Field(default="redis://localhost:6379/0", alias="REDIS_URL")

    # 前端与 CORS
    frontend_origins: str = Field(
        default="http://localhost:5173", alias="FRONTEND_ORIGINS"
    )
    # Capacitor 原生 App 来源（允许原生壳走显式 body refresh，Web 浏览器仍强制 HttpOnly Cookie）
    native_app_origins: str = Field(
        default="https://app.furzl.cn,capacitor://localhost", alias="NATIVE_APP_ORIGINS"
    )
    # 原生 App 离线 ML-DSA-65 签名版本清单（服务端仅存放公开清单与签名，绝不保存私钥）
    app_release_manifest_json: str = Field(default="", alias="APP_RELEASE_MANIFEST_JSON")
    app_release_signature_b64: str = Field(default="", alias="APP_RELEASE_SIGNATURE_B64")
    app_release_manifest_file: str = Field(
        default="/opt/furry-zjut/shared/app-release.json", alias="APP_RELEASE_MANIFEST_FILE"
    )
    app_release_signature_file: str = Field(
        default="/opt/furry-zjut/shared/app-release.pqc.sig", alias="APP_RELEASE_SIGNATURE_FILE"
    )

    # WebAuthn / Passkeys（成员免密登录 + 可选管理员 MFA，默认不强制绑定）
    webauthn_rp_id: str = Field(default="furzl.cn", alias="WEBAUTHN_RP_ID")
    webauthn_rp_name: str = Field(default="啫喱小站", alias="WEBAUTHN_RP_NAME")
    webauthn_extra_origins: str = Field(
        default=(
            "https://furzl.cn,https://www.furzl.cn,"
            "android:apk-key-hash:zMaoNYqRtWXaXTeajJjozQ741XNmkiidnp68U13CGxI"
        ),
        alias="WEBAUTHN_EXTRA_ORIGINS",
    )
    admin_require_mfa: bool = Field(default=False, alias="ADMIN_REQUIRE_MFA")

    # 对象存储（本地测试与生产均使用腾讯云 COS；单桶，公开/私有靠前缀隔离）
    storage_provider: str = Field(default="cos", alias="STORAGE_PROVIDER")
    cos_secret_id: str | None = Field(default=None, alias="COS_SECRET_ID")
    cos_secret_key: str | None = Field(default=None, alias="COS_SECRET_KEY")
    cos_region: str | None = Field(default=None, alias="COS_REGION")
    cos_bucket: str | None = Field(default=None, alias="COS_BUCKET")
    public_asset_base_url: str = Field(
        default="https://img.example.com", alias="PUBLIC_ASSET_BASE_URL"
    )
    # 开发环境 COS 前缀：多人共用同一桶时用此隔离，避免文件冲突。
    # 例如 COS_DEV_PREFIX=dev-alice，则所有对象实际写入 dev-alice/public/... 下。
    # 数据库存储逻辑 key（不含此前缀），Provider 层透明追加。生产环境留空。
    cos_dev_prefix: str = Field(default="", alias="COS_DEV_PREFIX")

    private_url_ttl_seconds: int = Field(default=900, alias="PRIVATE_URL_TTL_SECONDS")
    public_api_base_url: str = Field(default="", alias="PUBLIC_API_BASE_URL")
    profile_media_use_cdn: bool = Field(default=False, alias="PROFILE_MEDIA_USE_CDN")
    profile_layout_max_blocks: int = Field(default=16, alias="PROFILE_LAYOUT_MAX_BLOCKS")

    # 邮件 / 短信 / 人机验证
    email_provider: str | None = Field(default=None, alias="EMAIL_PROVIDER")
    email_api_key: str | None = Field(default=None, alias="EMAIL_API_KEY")
    email_from: str | None = Field(default=None, alias="EMAIL_FROM")
    smtp_host: str | None = Field(default=None, alias="SMTP_HOST")
    smtp_port: int = Field(default=465, alias="SMTP_PORT")
    smtp_user: str | None = Field(default=None, alias="SMTP_USER")
    smtp_password: str | None = Field(default=None, alias="SMTP_PASSWORD")
    smtp_from: str | None = Field(default=None, alias="SMTP_FROM")
    smtp_use_ssl: bool = Field(default=True, alias="SMTP_USE_SSL")
    sms_provider: str | None = Field(default=None, alias="SMS_PROVIDER")
    # 阿里云短信
    sms_aliyun_access_key_id: str | None = Field(default=None, alias="SMS_ALIYUN_ACCESS_KEY_ID")
    sms_aliyun_access_key_secret: str | None = Field(default=None, alias="SMS_ALIYUN_ACCESS_KEY_SECRET")
    sms_aliyun_sign_name: str | None = Field(default=None, alias="SMS_ALIYUN_SIGN_NAME")
    sms_aliyun_template_code: str | None = Field(default=None, alias="SMS_ALIYUN_TEMPLATE_CODE")
    sms_aliyun_region: str | None = Field(default=None, alias="SMS_ALIYUN_REGION")
    sms_api_key: str | None = Field(default=None, alias="SMS_API_KEY")
    captcha_provider: str | None = Field(default=None, alias="CAPTCHA_PROVIDER")
    captcha_secret_key: str | None = Field(default=None, alias="CAPTCHA_SECRET_KEY")
    human_verification_provider: str | None = Field(
        default=None, alias="HUMAN_VERIFICATION_PROVIDER"
    )
    human_verification_secret_key: str | None = Field(
        default=None, alias="HUMAN_VERIFICATION_SECRET_KEY"
    )

    # 认证
    access_token_ttl_minutes: int = Field(default=15, alias="ACCESS_TOKEN_TTL_MINUTES")
    legacy_access_token_issued_before: int = Field(
        default=0, alias="LEGACY_ACCESS_TOKEN_ISSUED_BEFORE"
    )
    refresh_token_ttl_days: int = Field(default=7, alias="REFRESH_TOKEN_TTL_DAYS")
    auth_cookie_name: str = Field(default="refresh_token", alias="AUTH_COOKIE_NAME")
    auth_cookie_secure: bool = Field(default=False, alias="AUTH_COOKIE_SECURE")
    auth_cookie_samesite: str = Field(default="lax", alias="AUTH_COOKIE_SAMESITE")
    password_hash_scheme: str = Field(default="argon2", alias="PASSWORD_HASH_SCHEME")

    # 第三方登录（QQ / VDS）
    oauth_frontend_base_url: str = Field(
        default="http://localhost:5173", alias="OAUTH_FRONTEND_BASE_URL"
    )
    qq_app_id: str | None = Field(default=None, alias="QQ_APP_ID")
    qq_app_key: str | None = Field(default=None, alias="QQ_APP_KEY")
    qq_redirect_uri: str = Field(
        default="https://www.furzl.cn/oauth/qq", alias="QQ_REDIRECT_URI"
    )
    vds_base_url: str = Field(
        default="https://open-global.vdsentnet.com", alias="VDS_BASE_URL"
    )
    vds_authorize_url: str = Field(
        default="https://account.vds.pub/authorize", alias="VDS_AUTHORIZE_URL"
    )
    vds_app_id: str | None = Field(default=None, alias="VDS_APP_ID")
    vds_app_secret: str | None = Field(default=None, alias="VDS_APP_SECRET")
    vds_redirect_uri: str = Field(
        default="https://www.furzl.cn/oauth/vds", alias="VDS_REDIRECT_URI"
    )
    vds_scope: str = Field(
        default="openid email phone user:avatar", alias="VDS_SCOPE"
    )

    # 验证码（OTP）
    otp_ttl_seconds: int = Field(default=600, alias="OTP_TTL_SECONDS")
    otp_max_attempts: int = Field(default=5, alias="OTP_MAX_ATTEMPTS")
    # 开发模式：不真正发送邮件/短信，验证码返回在响应里（仅用于本地联调）
    otp_dev_mode: bool = Field(default=False, alias="OTP_DEV_MODE")
    otp_cooldown_seconds: int = Field(default=120, alias="OTP_COOLDOWN_SECONDS")

    # 上传
    upload_max_bytes: int = Field(default=52_428_800, alias="UPLOAD_MAX_BYTES")
    compressed_upload_max_bytes: int = Field(
        default=15_728_640, alias="COMPRESSED_UPLOAD_MAX_BYTES"
    )  # 默认轻度压缩模式上限 15MB；无损原图（仅摄影师/管理）使用 upload_max_bytes

    # 图片处理（后台兜底任务；键名仍沿用 display_{image_display_max_px}.webp / thumb_{image_thumb_max_px}.webp 以兼容历史老图）
    image_display_max_px: int = Field(default=2000, alias="IMAGE_DISPLAY_MAX_PX")
    image_thumb_max_px: int = Field(default=800, alias="IMAGE_THUMB_MAX_PX")
    image_display_encode_max_px: int = Field(
        default=1600, alias="IMAGE_DISPLAY_ENCODE_MAX_PX"
    )
    image_thumb_encode_max_px: int = Field(
        default=640, alias="IMAGE_THUMB_ENCODE_MAX_PX"
    )
    image_quality: int = Field(default=85, alias="IMAGE_QUALITY")
    image_display_quality: int = Field(default=78, alias="IMAGE_DISPLAY_QUALITY")
    image_thumb_quality: int = Field(default=74, alias="IMAGE_THUMB_QUALITY")
    image_max_pixels: int = Field(
        default=40_000_000, alias="IMAGE_MAX_PIXELS"
    )  # 防解压炸弹（约 40MP）
    image_worker_concurrency: int = Field(default=2, alias="IMAGE_WORKER_CONCURRENCY")
    image_worker_enabled: bool = Field(default=True, alias="IMAGE_WORKER_ENABLED")

    # 可观测性
    log_level: str = Field(default="INFO", alias="LOG_LEVEL")
    sentry_dsn: str | None = Field(default=None, alias="SENTRY_DSN")

    @field_validator("frontend_origins", mode="before")
    @classmethod
    def _split_origins(cls, value: str | list[str]) -> list[str] | str:
        # 也支持逗号分隔字符串；后续统一走 cors_origins 属性
        return value

    @property
    def native_origins(self) -> list[str]:
        return [o.strip() for o in self.native_app_origins.split(",") if o.strip()]

    @property
    def cors_origins(self) -> list[str]:
        base = (
            list(self.frontend_origins)
            if isinstance(self.frontend_origins, list)
            else [o.strip() for o in self.frontend_origins.split(",") if o.strip()]
        )
        for origin in self.native_origins:
            if origin not in base:
                base.append(origin)
        return base

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @model_validator(mode="after")
    def _validate_production_secrets(self) -> Settings:
        if self.is_production:
            if self.secret_key == "replace-me" or not self.secret_key.strip():
                raise ValueError("SECRET_KEY must be changed from default in production")
            if self.otp_dev_mode:
                raise ValueError("OTP_DEV_MODE must be False in production")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
