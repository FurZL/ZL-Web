"""人机验证端点 — 滑块拼图验证码。

GET  /captcha/challenge → {token, bg_image, piece_image, y, width, height, piece_size, expires_in}
POST /captcha/verify    → {verification_token, expires_in}

验证通过后返回短时效 verification_token，
调用 OTP 发送接口时需附带此 token 以证明通过了人机验证。
"""

from __future__ import annotations

import asyncio
import base64
import io
import logging
import secrets
from datetime import timedelta

import httpx
from fastapi import APIRouter, Depends, HTTPException
from PIL import Image, ImageDraw
from pydantic import BaseModel

from app.api.deps import rate_limit
from app.api.response import ok
from app.core.redis import redis

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/captcha", tags=["captcha"])

CAPTCHA_TTL = timedelta(seconds=120)
VERIFY_TTL = timedelta(seconds=300)
TOLERANCE = 6  # 允许 ±6px 误差

WIDTH = 320
HEIGHT = 180
PIECE_SIZE = 42

BING_BGS = [
    "https://bing.com/th?id=OHR.SanMiguelAllende_ZH-CN1840507091_640x360.jpg",
    "https://cn.bing.com/th?id=OHR.AmazonianEcuador_ZH-CN9873999948_640x360.jpg",
    "https://bing.com/th?id=OHR.DalyanTombs_ZH-CN1519154607_640x360.jpg",
    "https://bing.com/th?id=OHR.TheGreatHeat2024_ZH-CN6033129823_640x360.jpg",
    "https://bing.com/th?id=OHR.HauntedEdinburgh_ZH-CN1461834159_640x360.jpg",
    "https://bing.com/th?id=OHR.BabySloth_ZH-CN8329403615_640x360.jpg",
    "https://bing.com/th?id=OHR.SantaPark_ZH-CN7444715899_640x360.jpg",
    "https://bing.com/th?id=OHR.MassapequaOwl_ZH-CN8747028921_640x360.jpg",
    "https://bing.com/th?id=OHR.SardiniaFlavia_ZH-CN6784449568_640x360.jpg",
    "https://bing.com/th?id=OHR.Antilles_ZH-CN8267285876_640x360.jpg",
]

# 简单内存缓存，避免每次请求都重新拉取 Bing 背景图
_BG_CACHE: dict[str, bytes] = {}


def _make_token() -> str:
    return secrets.token_urlsafe(24)


def _captcha_key(token: str) -> str:
    return f"captcha:{token}"


def _verify_key(token: str) -> str:
    return f"captcha_verified:{token}"


async def _fetch_bg_bytes() -> bytes | None:
    """尝试异步拉取一张 Bing 背景图（带内存缓存）；失败时返回 None 由本地兜底图替代。"""
    url = secrets.choice(BING_BGS)
    cached = _BG_CACHE.get(url)
    if cached is not None:
        return cached
    try:
        async with httpx.AsyncClient(timeout=2.5, follow_redirects=True) as client:
            resp = await client.get(url)
            if resp.status_code == 200 and resp.content:
                _BG_CACHE[url] = resp.content
                return resp.content
    except Exception as exc:
        logger.debug("Bing captcha background fetch failed (%s): %s", url, exc)
    return None


def _generate_fallback_bg(width: int, height: int) -> Image.Image:
    """当外部背景图拉取失败时，生成渐变 + 几何纹理的干净兜底底图。"""
    img = Image.new("RGB", (width, height))
    pixels = img.load()
    # 随机挑选两组柔和渐变色，避免每次图案完全相同
    palettes = [
        ((72, 85, 165), (148, 112, 210)),
        ((48, 128, 148), (112, 185, 168)),
        ((158, 92, 128), (222, 148, 116)),
        ((64, 108, 164), (116, 172, 218)),
    ]
    c1, c2 = secrets.choice(palettes)
    for y in range(height):
        ty = y / max(1, height - 1)
        for x in range(width):
            tx = x / max(1, width - 1)
            t = 0.6 * tx + 0.4 * ty
            r = int(c1[0] + (c2[0] - c1[0]) * t)
            g = int(c1[1] + (c2[1] - c1[1]) * t)
            b = int(c1[2] + (c2[2] - c1[2]) * t)
            pixels[x, y] = (r, g, b)

    overlay = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    for _ in range(7):
        cx = secrets.randbelow(width)
        cy = secrets.randbelow(height)
        rad = secrets.randbelow(45) + 20
        alpha = secrets.randbelow(35) + 20
        draw.ellipse(
            [cx - rad, cy - rad, cx + rad, cy + rad],
            fill=(255, 255, 255, alpha),
        )
    return Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")


def _render_puzzle_images(raw_bytes: bytes | None, gap_x: int, gap_y: int) -> tuple[str, str]:
    """在服务端渲染带缺口的背景图与滑块拼图，返回 (bg_data_uri, piece_data_uri)。"""
    base: Image.Image | None = None
    if raw_bytes:
        try:
            with Image.open(io.BytesIO(raw_bytes)) as opened:
                base = opened.convert("RGB").resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS)
        except Exception as exc:
            logger.debug("Failed to decode captcha background image: %s", exc)
            base = None

    if base is None:
        base = _generate_fallback_bg(WIDTH, HEIGHT)

    # 生成圆角拼图遮罩
    mask = Image.new("L", (PIECE_SIZE, PIECE_SIZE), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle([0, 0, PIECE_SIZE - 1, PIECE_SIZE - 1], radius=6, fill=255)

    # 裁剪滑块拼图并叠加白色高光描边
    piece = base.crop((gap_x, gap_y, gap_x + PIECE_SIZE, gap_y + PIECE_SIZE)).convert("RGBA")
    piece.putalpha(mask)
    piece_draw = ImageDraw.Draw(piece)
    piece_draw.rounded_rectangle(
        [0, 0, PIECE_SIZE - 1, PIECE_SIZE - 1],
        radius=6,
        outline=(255, 255, 255, 220),
        width=2,
    )

    # 在背景图上绘制半透明暗色缺口与浅色描边
    bg_rgba = base.convert("RGBA")
    hole = Image.new("RGBA", (PIECE_SIZE, PIECE_SIZE), (0, 0, 0, 150))
    bg_rgba.paste(hole, (gap_x, gap_y), mask)
    bg_draw = ImageDraw.Draw(bg_rgba)
    bg_draw.rounded_rectangle(
        [gap_x, gap_y, gap_x + PIECE_SIZE - 1, gap_y + PIECE_SIZE - 1],
        radius=6,
        outline=(255, 255, 255, 190),
        width=2,
    )

    bg_buf = io.BytesIO()
    bg_rgba.convert("RGB").save(bg_buf, format="JPEG", quality=82)
    bg_b64 = base64.b64encode(bg_buf.getvalue()).decode("ascii")

    piece_buf = io.BytesIO()
    piece.save(piece_buf, format="PNG")
    piece_b64 = base64.b64encode(piece_buf.getvalue()).decode("ascii")

    return f"data:image/jpeg;base64,{bg_b64}", f"data:image/png;base64,{piece_b64}"


@router.get("/challenge")
async def get_challenge(_: None = Depends(rate_limit("captcha_challenge", 30, 60))):
    """生成一次滑块验证挑战。缺口 x 坐标仅存于后端 Redis，不返回给前端。"""
    token = _make_token()
    gap_x = secrets.randbelow(180) + 40  # 40 ~ 219
    gap_y = secrets.randbelow(90) + 20   # 20 ~ 109

    raw_bytes = await _fetch_bg_bytes()
    bg_image, piece_image = await asyncio.to_thread(_render_puzzle_images, raw_bytes, gap_x, gap_y)

    await redis.set(_captcha_key(token), f"{gap_x},{gap_y}", ex=CAPTCHA_TTL)
    return ok({
        "token": token,
        "bg_image": bg_image,
        "piece_image": piece_image,
        "y": int(gap_y),
        "width": WIDTH,
        "height": HEIGHT,
        "piece_size": PIECE_SIZE,
        "expires_in": int(CAPTCHA_TTL.total_seconds()),
    })


class VerifyRequest(BaseModel):
    token: str
    x: int  # 用户滑动到的 x 坐标


@router.post("/verify")
async def verify_captcha(
    body: VerifyRequest,
    _: None = Depends(rate_limit("captcha_verify", 30, 60)),
):
    stored = await redis.getdel(_captcha_key(body.token))
    if stored is None:
        raise HTTPException(
            status_code=400,
            detail={"code": "CAPTCHA_EXPIRED", "message": "验证已过期，请刷新重试"},
        )

    gap_x = int(stored.split(",")[0])
    if abs(body.x - gap_x) > TOLERANCE:
        raise HTTPException(
            status_code=400,
            detail={"code": "CAPTCHA_FAILED", "message": "验证失败，请重试"},
        )

    verify_token = _make_token()
    await redis.set(_verify_key(verify_token), "1", ex=VERIFY_TTL)
    return ok({"verification_token": verify_token, "expires_in": int(VERIFY_TTL.total_seconds())})


async def check_verification_token(token: str) -> bool:
    """校验人机验证 token，成功则消耗掉（一次性）。"""
    if not token:
        return False
    key = _verify_key(token)
    return bool(await redis.getdel(key))
