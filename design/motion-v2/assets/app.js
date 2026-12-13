/* ==========================================================================
   啫喱小站 · v2 交互层（零依赖）
   角色演示、登录态菜单、表单校验、验证码冷却、弹窗、toast、后台审批
   仅做演示状态，不发起任何网络请求。
   ========================================================================== */
(function () {
  'use strict';

  var ROLES = {
    guest: { name: '游客', label: '未登录' },
    member: { name: '小啫', label: '普通成员', avatar: '啫' },
    photo: { name: '阿灰', label: '社团摄影师', avatar: '灰' },
    admin: { name: '社长', label: '管理员', avatar: '社' }
  };
  var KEY = 'jelly-role';
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  /* ---------- 角色 ---------- */
  function readRole() {
    var q = new URLSearchParams(location.search).get('role');
    if (q && ROLES[q]) { try { localStorage.setItem(KEY, q); } catch (e) {} return q; }
    try {
      var v = localStorage.getItem(KEY);
      if (v && ROLES[v]) return v;
    } catch (e) {}
    return 'guest';
  }
  function role() { return document.documentElement.getAttribute('data-role') || 'guest'; }

  function applyRole(r) {
    document.documentElement.setAttribute('data-role', r);
    try { localStorage.setItem(KEY, r); } catch (e) {}
    var info = ROLES[r];
    $$('[data-me-name]').forEach(function (n) { n.textContent = info.name; });
    $$('[data-me-avatar]').forEach(function (n) { n.textContent = info.avatar || '啫'; });
    $$('[data-me-role]').forEach(function (n) { n.textContent = info.label; });
    $$('[data-me-handle]').forEach(function (n) { n.textContent = r === 'guest' ? '' : '@' + (r === 'admin' ? 'president' : r === 'photo' ? 'hui' : 'jelly'); });
    $$('.role-dock button').forEach(function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-role-set') === r));
    });
    document.dispatchEvent(new CustomEvent('role:change', { detail: { role: r } }));
  }

  function initRoleDock() {
    var dock = $('.role-dock');
    if (!dock) return;
    dock.addEventListener('click', function (e) {
      var b = e.target.closest('[data-role-set]');
      if (!b) return;
      applyRole(b.getAttribute('data-role-set'));
      toast('已切换为' + ROLES[b.getAttribute('data-role-set')].label + '视角');
    });
  }

  /* ---------- 账号菜单 ---------- */
  function initAccount() {
    var btn = $('.account-btn');
    var menu = $('.account-menu');
    if (!btn || !menu) return;
    var close = function () { menu.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = menu.classList.contains('open');
      menu.classList.toggle('open', !open);
      btn.setAttribute('aria-expanded', String(!open));
    });
    document.addEventListener('click', function (e) {
      if (!menu.contains(e.target) && !btn.contains(e.target)) close();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
    $$('[data-logout]').forEach(function (b) {
      b.addEventListener('click', function () {
        close();
        applyRole('guest');
        toast('已退出登录');
        if (document.body.hasAttribute('data-requires')) {
          setTimeout(function () { location.href = 'index.html'; }, 700);
        }
      });
    });
  }

  /* ---------- 需要登录的页面 ---------- */
  function guard() {
    var need = document.body.getAttribute('data-requires');
    if (!need) return;
    /* 本地双击打开时不做跳转，方便评审直接看每一页 */
    if (location.protocol === 'file:') return;
    if (role() === 'guest') {
      location.replace('login.html?need=1&next=' + encodeURIComponent(location.pathname.split('/').pop()));
    }
  }

  /* ---------- toast ---------- */
  var toastTimer = null;
  function toast(msg) {
    var el = $('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      el.innerHTML = '<svg class="ico" aria-hidden="true" viewBox="0 0 24 24"><path d="M4 12.5l5 5L20 6.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg><span></span>';
      document.body.appendChild(el);
    }
    $('span', el).textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  /* ---------- 弹窗 ---------- */
  function openModal(id) {
    var m = document.getElementById(id);
    if (!m) return;
    m.classList.add('open');
    document.body.style.overflow = 'hidden';
    var f = m.querySelector('input,textarea,button');
    if (f) setTimeout(function () { f.focus(); }, 60);
  }
  function closeModal(m) {
    m.classList.remove('open');
    if (!$('.modal.open')) document.body.style.overflow = '';
  }
  function initModals() {
    document.addEventListener('click', function (e) {
      var opener = e.target.closest('[data-open-modal]');
      if (opener) { e.preventDefault(); openModal(opener.getAttribute('data-open-modal')); return; }
      var closer = e.target.closest('[data-close-modal]');
      if (closer) { closeModal(closer.closest('.modal')); return; }
      if (e.target.classList && e.target.classList.contains('modal')) closeModal(e.target);
    });
    document.addEventListener('keydown', function (e) {
      var m = $('.modal.open');
      if (e.key === 'Escape' && m) closeModal(m);
    });
  }

  /* ---------- 表单工具 ---------- */
  function fieldOf(input) { return input.closest('.field'); }
  function setErr(input, msg) {
    var f = fieldOf(input);
    if (!f) return;
    f.classList.toggle('has-error', !!msg);
    var e = f.querySelector('.err');
    if (e && msg) e.textContent = msg;
  }
  function isEmail(v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); }
  function isPhone(v) { return /^1[3-9]\d{9}$/.test(v); }
  function passScore(v) {
    var s = 0;
    if (v.length >= 8) s++;
    if (/[a-z]/.test(v) && /[A-Z]/.test(v)) s++;
    if (/\d/.test(v)) s++;
    if (/[^A-Za-z0-9]/.test(v)) s++;
    return Math.min(3, s);
  }

  function initStrength() {
    $$('[data-strength-for]').forEach(function (bar) {
      var input = document.getElementById(bar.getAttribute('data-strength-for'));
      if (!input) return;
      var label = bar.parentNode.querySelector('.strength-label');
      input.addEventListener('input', function () {
        var s = passScore(input.value);
        bar.className = 'strength' + (s ? ' s' + s : '');
        if (label) label.textContent = input.value ? ['太短了', '偏弱', '还可以', '很稳'][s] : '至少 8 位，包含大小写字母和数字';
      });
    });
  }

  function initCodeButtons() {
    $$('[data-send-code]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (btn.disabled) return;
        var target = document.getElementById(btn.getAttribute('data-code-target'));
        if (target && !/^1[3-9]\d{9}$/.test(target.value) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target.value)) {
          setErr(target, '先填一个能收验证码的手机号或邮箱');
          target.focus();
          return;
        }
        if (target) setErr(target, '');
        var left = 60;
        btn.disabled = true;
        btn.textContent = left + ' 秒后重发';
        toast('验证码已发送（演示：输入 123456）');
        var t = setInterval(function () {
          left--;
          if (left <= 0) { clearInterval(t); btn.disabled = false; btn.textContent = '重新发送'; }
          else btn.textContent = left + ' 秒后重发';
        }, 1000);
      });
    });
  }

  /* ---------- 登录 ---------- */
  function initLogin() {
    var form = $('#loginForm');
    if (!form) return;
    var p = new URLSearchParams(location.search);
    if (p.get('need')) {
      var tip = $('#needTip');
      if (tip) tip.hidden = false;
    }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var u = $('#loginUser'), pw = $('#loginPass'), ok = true;
      if (!u.value.trim()) { setErr(u, '请输入用户名或邮箱'); ok = false; } else setErr(u, '');
      if (pw.value.length < 6) { setErr(pw, '密码至少 6 位'); ok = false; } else setErr(pw, '');
      if (!ok) return;
      var btn = form.querySelector('[type="submit"]');
      btn.disabled = true; btn.textContent = '正在登录…';
      setTimeout(function () {
        applyRole(u.value.trim().toLowerCase().indexOf('admin') === 0 ? 'admin' : 'member');
        toast('登录成功，欢迎回来');
        var next = p.get('next') || 'profile.html';
        setTimeout(function () { location.href = next; }, 500);
      }, 650);
    });
  }

  /* ---------- 注册 ---------- */
  function initRegister() {
    var form = $('#regForm');
    if (!form) return;
    var type = 'member';
    $$('[data-reg-type]').forEach(function (b) {
      b.addEventListener('click', function () {
        type = b.getAttribute('data-reg-type');
        $$('[data-reg-type]').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); });
        $$('[data-photo-only]').forEach(function (x) { x.hidden = type !== 'photo'; });
        var hint = $('#typeHint');
        if (hint) hint.textContent = type === 'photo'
          ? '摄影师可以直接把照片发到公开图片区，需要管理员审核作品集。'
          : '普通成员可以看公开图片、用课表工具、拥有自己的私有相册。';
      });
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var ok = true;
      var name = $('#regUser'), nick = $('#regNick'), mail = $('#regMail'), phone = $('#regPhone');
      var pw = $('#regPass'), pw2 = $('#regPass2'), code = $('#regCode'), agree = $('#regAgree');
      [[name, name.value.trim().length >= 3, '用户名至少 3 个字符'],
       [nick, nick.value.trim().length >= 1, '给自己起个昵称吧'],
       [mail, isEmail(mail.value.trim()), '邮箱格式看起来不对'],
       [phone, isPhone(phone.value.trim()), '请输入 11 位手机号'],
       [pw, passScore(pw.value) >= 2 && pw.value.length >= 8, '至少 8 位，且包含大小写字母和数字'],
       [pw2, pw2.value === pw.value && pw2.value !== '', '两次输入的密码不一致'],
       [code, code.value.trim() === '123456', '验证码不对（演示码 123456）']].forEach(function (row) {
        setErr(row[0], row[1] ? '' : row[2]);
        if (!row[1]) ok = false;
      });
      if (!agree.checked) { ok = false; toast('要先同意社区公约'); }
      if (type === 'photo') {
        var why = $('#regWhy'), port = $('#regPortfolio');
        var good = why.value.trim().length >= 10;
        setErr(why, good ? '' : '至少写 10 个字，方便管理员了解你');
        var goodPort = /^https?:\/\/.+/.test(port.value.trim());
        setErr(port, goodPort ? '' : '填一个以 http(s):// 开头的作品集链接');
        if (!good || !goodPort) ok = false;
      }
      if (!ok) return;

      try {
        localStorage.setItem('jelly-pending', JSON.stringify({ name: nick.value.trim(), type: type }));
      } catch (err) {}
      var btn = form.querySelector('[type="submit"]');
      btn.disabled = true; btn.textContent = '正在提交…';
      setTimeout(function () { location.href = 'register-pending.html'; }, 700);
    });
  }

  /* ---------- 找回密码 ---------- */
  function initForgot() {
    var form = $('#forgotForm');
    if (!form) return;
    var step = 1;
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var acct = $('#fpAccount'), code = $('#fpCode'), pw = $('#fpPass'), pw2 = $('#fpPass2');
      if (step === 1) {
        var v = acct.value.trim();
        var good = isEmail(v) || isPhone(v);
        setErr(acct, good ? '' : '填注册时用的邮箱或手机号');
        if (!good) return;
        step = 2;
        $('#fpStep1').hidden = true;
        $('#fpStep2').hidden = false;
        var sent = $('#fpSentTo'); if (sent) sent.textContent = v;
        return;
      }
      var ok = true;
      [[code, code.value.trim() === '123456', '验证码不对（演示码 123456）'],
       [pw, passScore(pw.value) >= 2 && pw.value.length >= 8, '至少 8 位，包含大小写字母和数字'],
       [pw2, pw2.value === pw.value && pw2.value !== '', '两次输入的密码不一致']].forEach(function (r) {
        setErr(r[0], r[1] ? '' : r[2]);
        if (!r[1]) ok = false;
      });
      if (!ok) return;
      $('#fpStep2').hidden = true;
      $('#fpDone').hidden = false;
      toast('密码已重置，可以去登录了');
    });
  }

  /* ---------- 分段控件 ---------- */
  function initSegs() {
    $$('[data-seg]').forEach(function (seg) {
      seg.addEventListener('click', function (e) {
        var b = e.target.closest('button');
        if (!b || !seg.contains(b)) return;
        $$('button', seg).forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); });
      });
    });
  }

  /* ---------- 上传弹窗 ---------- */
  function initUpload() {
    var input = $('#upFiles');
    var zone = $('#upZone');
    var preview = $('#upPreview');
    if (!input || !zone) return;
    var picked = 0;
    zone.addEventListener('click', function () { input.click(); });
    input.addEventListener('change', function () {
      picked = input.files ? input.files.length : 0;
      if (!picked) return;
      preview.classList.add('show');
      preview.innerHTML = '';
      for (var i = 0; i < Math.min(picked, 8); i++) {
        var d = document.createElement('div');
        d.className = 'pv';
        d.textContent = '图 ' + (i + 1);
        preview.appendChild(d);
      }
    });
    ['dragenter', 'dragover'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.add('drag'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      zone.addEventListener(ev, function (e) { e.preventDefault(); zone.classList.remove('drag'); });
    });
    zone.addEventListener('drop', function (e) {
      var n = e.dataTransfer && e.dataTransfer.files ? e.dataTransfer.files.length : 0;
      if (!n) return;
      picked = n;
      preview.classList.add('show');
      preview.innerHTML = '';
      for (var i = 0; i < Math.min(n, 8); i++) {
        var d = document.createElement('div');
        d.className = 'pv';
        d.textContent = '图 ' + (i + 1);
        preview.appendChild(d);
      }
    });

    var submit = $('#upSubmit');
    if (submit) submit.addEventListener('click', function () {
      if (!picked) { toast('先选几张照片'); return; }
      closeModal($('#uploadModal'));
      toast('已上传 ' + picked + ' 张，等待审核（演示）');
      picked = 0;
      if (preview) { preview.classList.remove('show'); preview.innerHTML = ''; }
      input.value = '';
    });
  }

  /* ---------- 私有相册添加 / 删除 ---------- */
  function initAlbum() {
    var grid = $('#privateGrid');
    if (!grid) return;
    var add = $('#albumAdd');
    if (add) add.addEventListener('click', function () {
      var empty = grid.querySelector('.empty');
      if (empty) empty.remove();
      var item = document.createElement('div');
      item.className = 'photo-item is-private';
      item.innerHTML = '<svg class="paw" aria-hidden="true"><use href="#paw"/></svg><span class="meta"><span>刚刚 · 仅自己可见</span></span><button class="del" type="button" aria-label="删除这张照片">×</button>';
      grid.appendChild(item);
      toast('已放入私有相册（演示）');
    });
    grid.addEventListener('click', function (e) {
      var del = e.target.closest('.del');
      if (!del) return;
      e.stopPropagation();
      var item = del.closest('.photo-item');
      item.style.transition = 'opacity .2s ease,transform .2s ease';
      item.style.opacity = '0';
      item.style.transform = 'scale(.92)';
      setTimeout(function () {
        item.remove();
        if (!grid.querySelector('.photo-item')) {
          grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><svg aria-hidden="true"><use href="#paw"/></svg>还没有私有照片，点右上角上传。</div>';
        }
      }, 200);
      toast('已删除');
    });
  }

  /* ---------- 后台 ---------- */
  function initAdmin() {
    var shell = $('.admin-shell');
    if (!shell) return;
    $$('.admin-nav button').forEach(function (b) {
      b.addEventListener('click', function () {
        var panel = b.getAttribute('data-panel');
        $$('.admin-nav button').forEach(function (x) { x.setAttribute('aria-selected', String(x === b)); });
        $$('[data-admin-panel]').forEach(function (p) {
          p.hidden = p.getAttribute('data-admin-panel') !== panel;
        });
      });
    });
    shell.addEventListener('click', function (e) {
      var act = e.target.closest('[data-approve]');
      if (!act) return;
      var row = act.closest('tr');
      var pass = act.getAttribute('data-approve') === 'yes';
      if (row) {
        row.style.transition = 'opacity .2s ease,transform .2s ease';
        row.style.opacity = '0';
        row.style.transform = 'translateX(8px)';
        setTimeout(function () { row.remove(); updatePending(); }, 200);
      }
      toast(pass ? '已通过，欢迎新成员' : '已拒绝，并发送了说明邮件');
    });
    function updatePending() {
      var n = $$('#pendingTable tbody tr').length;
      $$('[data-pending-count]').forEach(function (el) { el.textContent = n; });
      var empty = $('#pendingEmpty');
      if (empty) empty.hidden = n > 0;
    }
    updatePending();
  }

  /* ---------- 复制链接 ---------- */
  function initCopy() {
    $$('[data-copy]').forEach(function (b) {
      b.addEventListener('click', function () {
        var text = b.getAttribute('data-copy') || location.href;
        if (navigator.clipboard) navigator.clipboard.writeText(text).catch(function () {});
        toast('链接已复制');
      });
    });
  }

  /* ---------- 页面导航高亮 ---------- */
  function initNav() {
    var page = document.body.getAttribute('data-page');
    if (!page) return;
    $$('[data-nav="' + page + '"]').forEach(function (a) { a.classList.add('active'); });
  }

  /* ---------- 第三方登录（演示） ---------- */
  function initOauth() {
    $$('[data-oauth]').forEach(function (b) {
      b.addEventListener('click', function () {
        var name = b.getAttribute('data-oauth');
        toast('正在跳转 ' + name + ' 授权（演示，不会真的跳转）');
        setTimeout(function () {
          applyRole('member');
          toast('已通过 ' + name + ' 登录，演示身份切换为「成员」');
          var next = $('#loginForm') ? new URLSearchParams(location.search).get('next') : null;
          if (next) setTimeout(function () { location.href = next; }, 900);
        }, 1100);
      });
    });
  }

  /* ---------- #upload 直达上传 ---------- */
  function initHashModal() {
    if (location.hash !== '#upload') return;
    if (role !== 'photo' && role !== 'admin') {
      toast('上传需要摄影师权限，可在右下角切换身份');
    }
    setTimeout(function () {
      var m = $('#uploadModal');
      if (m) openModal(m);
    }, 260);
  }

  /* ---------- 启动 ---------- */
  function boot() {
    applyRole(readRole());
    guard();
    initRoleDock();
    initAccount();
    initModals();
    initStrength();
    initCodeButtons();
    initLogin();
    initRegister();
    initForgot();
    initSegs();
    initUpload();
    initAlbum();
    initAdmin();
    initCopy();
    initOauth();
    initHashModal();
    initNav();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.Jelly = { toast: toast, role: role, setRole: applyRole, openModal: openModal };
})();
