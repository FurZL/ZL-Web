/* ==========================================================================
   啫喱小站 · 动效引擎（零依赖）
   只动 transform / opacity；全部动效在 prefers-reduced-motion 下关闭。
   ========================================================================== */
(function () {
  'use strict';

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  var finePointer = window.matchMedia('(hover:hover) and (pointer:fine)');
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  var lerp = function (a, b, n) { return a + (b - a) * n; };

  /* ---------- 页面入场 / 离场 ---------- */
  function initWipe() {
    var wipe = document.querySelector('[data-wipe]');
    if (!wipe || reduce.matches) return;
    wipe.classList.add('ready');
    window.setTimeout(function () { wipe.classList.add('gone'); }, 90);
    window.setTimeout(function () { wipe.classList.remove('ready'); }, 700);

    document.addEventListener('click', function (e) {
      var a = e.target.closest('a[href]');
      if (!a) return;
      var href = a.getAttribute('href');
      if (!href || href.charAt(0) === '#' || a.target === '_blank' || a.hasAttribute('download')) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      if (/^(https?:)?\/\//.test(href) && a.host !== location.host) return;
      if (!/\.html($|#|\?)/.test(href) && href.charAt(0) !== '/') return;
      e.preventDefault();
      wipe.classList.remove('gone');
      wipe.classList.add('cover', 'ready');
      window.setTimeout(function () { location.href = href; }, 380);
    });
  }

  /* ---------- 页头 ---------- */
  function initHeader() {
    var header = document.querySelector('.site-header');
    if (header) {
      var onScroll = function () {
        header.classList.toggle('is-scrolled', window.scrollY > 8);
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }

    var btn = document.querySelector('.menu-btn');
    var menu = document.querySelector('.mobile-menu');
    if (!btn || !menu) return;
    var close = function () {
      btn.setAttribute('aria-expanded', 'false');
      menu.classList.remove('open');
      document.body.classList.remove('menu-open');
    };
    btn.addEventListener('click', function () {
      var open = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!open));
      menu.classList.toggle('open', !open);
      document.body.classList.toggle('menu-open', !open);
    });
    menu.addEventListener('click', function (e) {
      if (e.target.closest('a')) close();
    });
    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') close();
    });
    window.addEventListener('resize', function () {
      if (window.innerWidth >= 900) close();
    });
  }

  /* ---------- 光标爪印 ---------- */
  function initCursor() {
    if (!finePointer.matches || reduce.matches) return;
    var el = document.querySelector('[data-cursor]');
    if (!el) return;
    var x = -100, y = -100, tx = -100, ty = -100, raf = null, shown = false;

    var tick = function () {
      x = lerp(x, tx, 0.18);
      y = lerp(y, ty, 0.18);
      var rot = clamp((tx - x) * 0.9, -24, 24) - 12;
      el.style.transform = 'translate3d(' + (x - 15) + 'px,' + (y - 15) + 'px,0) rotate(' + rot + 'deg)';
      if (Math.abs(tx - x) > 0.2 || Math.abs(ty - y) > 0.2) raf = requestAnimationFrame(tick);
      else { raf = null; }
    };
    var wake = function () {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    window.addEventListener('pointermove', function (e) {
      tx = e.clientX; ty = e.clientY;
      if (!shown) { el.classList.add('visible'); shown = true; x = tx; y = ty; }
      wake();
    }, { passive: true });
    document.addEventListener('pointerover', function (e) {
      el.classList.toggle('grow', !!e.target.closest('a,button,[data-tilt],.snap-card,.polaroid'));
    });
    document.addEventListener('pointerleave', function () {
      el.classList.remove('visible'); shown = false;
    });
  }

  /* ---------- 滚动揭示 ---------- */
  function initReveal() {
    var items = document.querySelectorAll('[data-reveal],.reveal-img');
    if (!items.length) return;
    if (reduce.matches || !('IntersectionObserver' in window)) {
      items.forEach(function (el) { el.classList.add('is-in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-in');
        io.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    items.forEach(function (el) { io.observe(el); });
  }

  /* ---------- 数字滚动 ---------- */
  function initCounters() {
    var nodes = document.querySelectorAll('[data-count]');
    if (!nodes.length) return;
    var run = function (el) {
      var target = parseFloat(el.getAttribute('data-count')) || 0;
      var suffix = el.getAttribute('data-suffix') || '';
      if (reduce.matches) { el.textContent = target + suffix; return; }
      var start = performance.now(), dur = 1100;
      var step = function (now) {
        var p = clamp((now - start) / dur, 0, 1);
        var eased = 1 - Math.pow(1 - p, 3);
        el.textContent = Math.round(target * eased) + suffix;
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { run(e.target); io.unobserve(e.target); }
      });
    }, { threshold: 0.6 });
    nodes.forEach(function (n) { io.observe(n); });
  }

  /* ---------- 磁吸按钮 ---------- */
  function initMagnetic() {
    if (!finePointer.matches || reduce.matches) return;
    document.querySelectorAll('[data-magnetic]').forEach(function (el) {
      el.classList.add('magnetic');
      var rect = null;
      el.addEventListener('pointerenter', function () { rect = el.getBoundingClientRect(); });
      el.addEventListener('pointermove', function (e) {
        if (!rect) rect = el.getBoundingClientRect();
        var dx = (e.clientX - (rect.left + rect.width / 2)) / rect.width;
        var dy = (e.clientY - (rect.top + rect.height / 2)) / rect.height;
        el.style.setProperty('--mx', clamp(dx * 10, -7, 7).toFixed(1) + 'px');
        el.style.setProperty('--my', clamp(dy * 8, -6, 6).toFixed(1) + 'px');
      });
      el.addEventListener('pointerleave', function () {
        rect = null;
        el.style.setProperty('--mx', '0px');
        el.style.setProperty('--my', '0px');
      });
    });
  }

  /* ---------- 3D 倾斜 ---------- */
  function initTilt() {
    if (!finePointer.matches || reduce.matches) return;
    document.querySelectorAll('[data-tilt]').forEach(function (el) {
      var max = parseFloat(el.getAttribute('data-tilt-max')) || 6;
      var frame = null, rx = 0, ry = 0, trx = 0, tryy = 0;
      var apply = function () {
        rx = lerp(rx, trx, 0.16); ry = lerp(ry, tryy, 0.16);
        el.style.transform = 'perspective(900px) rotateX(' + rx.toFixed(2) + 'deg) rotateY(' + ry.toFixed(2) + 'deg)';
        if (Math.abs(trx - rx) > 0.02 || Math.abs(tryy - ry) > 0.02) frame = requestAnimationFrame(apply);
        else frame = null;
      };
      el.addEventListener('pointermove', function (e) {
        var r = el.getBoundingClientRect();
        var dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
        var dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
        tryy = clamp(dx * max, -max, max);
        trx = clamp(-dy * max, -max, max);
        if (!frame) frame = requestAnimationFrame(apply);
      });
      el.addEventListener('pointerleave', function () {
        trx = 0; tryy = 0;
        if (!frame) frame = requestAnimationFrame(apply);
        window.setTimeout(function () { if (!frame) el.style.transform = ''; }, 500);
      });
    });
  }

  /* ---------- 首屏视差 ---------- */
  function initParallax() {
    if (!finePointer.matches || reduce.matches) return;
    var layers = document.querySelectorAll('[data-parallax]');
    if (!layers.length) return;
    var cx = 0, cy = 0, tx = 0, ty = 0, raf = null;
    var tick = function () {
      cx = lerp(cx, tx, 0.08); cy = lerp(cy, ty, 0.08);
      layers.forEach(function (el) {
        var d = parseFloat(el.getAttribute('data-parallax')) || 10;
        el.style.transform = 'translate3d(' + (cx * d).toFixed(2) + 'px,' + (cy * d).toFixed(2) + 'px,0)';
      });
      if (Math.abs(tx - cx) > 0.001 || Math.abs(ty - cy) > 0.001) raf = requestAnimationFrame(tick);
      else raf = null;
    };
    window.addEventListener('pointermove', function (e) {
      tx = (e.clientX / window.innerWidth - 0.5) * 2;
      ty = (e.clientY / window.innerHeight - 0.5) * 2;
      if (!raf) raf = requestAnimationFrame(tick);
    }, { passive: true });
  }

  /* ---------- 右侧滚动小爪 ---------- */
  function initScrollPaw() {
    var paw = document.querySelector('[data-scroll-paw]');
    if (!paw) return;
    var walker = paw.querySelector('.walker');
    var update = function () {
      var max = document.documentElement.scrollHeight - window.innerHeight;
      var p = max > 0 ? clamp(window.scrollY / max, 0, 1) : 0;
      walker.style.transform = 'translateY(' + (p * 54).toFixed(1) + 'px) rotate(' + (p * 20 - 10).toFixed(1) + 'deg)';
    };
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
  }

  /* ---------- 回到顶部 ---------- */
  function initToTop() {
    var btn = document.querySelector('[data-to-top]');
    if (!btn) return;
    var update = function () { btn.classList.toggle('show', window.scrollY > 600); };
    window.addEventListener('scroll', update, { passive: true });
    update();
    btn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: reduce.matches ? 'auto' : 'smooth' });
    });
  }

  /* ---------- 首页横向照片墙 ---------- */
  function initWall() {
    var pin = document.querySelector('[data-wall]');
    if (!pin) return;
    var track = pin.querySelector('.wall-track');
    if (!track) return;
    var mq = window.matchMedia('(min-width:1000px)');
    var update = function () {
      if (!mq.matches || reduce.matches) { track.style.transform = ''; return; }
      var rect = pin.getBoundingClientRect();
      var total = pin.offsetHeight - window.innerHeight;
      if (total <= 0) return;
      var p = clamp(-rect.top / total, 0, 1);
      var max = Math.max(0, track.scrollWidth - window.innerWidth + 48);
      track.style.transform = 'translate3d(' + (-p * max).toFixed(1) + 'px,0,0)';
    };
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    update();
  }

  /* ---------- 通用：滚动出现时暂停无限动画（省电） ---------- */
  function boot() {
    if (document.documentElement.classList.contains('js')) {
      initWipe();
    }
    initHeader();
    initCursor();
    initReveal();
    initCounters();
    initMagnetic();
    initTilt();
    initParallax();
    initScrollPaw();
    initToTop();
    initWall();
    window.dispatchEvent(new CustomEvent('site:ready'));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.SiteMotion = { reduce: reduce, clamp: clamp, lerp: lerp };
})();
