/**
 * 全屏切换按钮（所有页面 / 所有平台共用）
 *
 * - 右下角半透明悬浮圆钮，点一下进入全屏，再点退出；
 * - 优先用标准 Fullscreen API，其次 -webkit- 前缀（旧 Safari / iPadOS）；
 * - iPhone Safari 不支持元素全屏，退化为「隐藏导航栏的伪全屏」并给一次提示；
 * - 大屏榜原有的 F 快捷键继续可用（它调用 window.VPFullscreen.toggle）。
 */
(function () {
  if (window.VPFullscreen) return;

  var root = document.documentElement;
  var doc = document;

  var ENTER_ICON =
    '<svg class="fs-icon-enter" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v2H6v4H4V4zm10 0h6v6h-2V6h-4V4zM4 14h2v4h4v2H4v-6zm14 0h2v6h-6v-2h4v-4z"/></svg>';
  var EXIT_ICON =
    '<svg class="fs-icon-exit" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h2v5H6V7h3V4zm4 0h2v3h3v2h-5V4zM6 15h5v5H9v-3H6v-2zm7 0h5v2h-3v3h-2v-5z"/></svg>';

  var el = doc.createElement("button");
  el.type = "button";
  el.className = "fs-toggle";
  el.setAttribute("aria-label", "切换全屏");
  el.title = "全屏 (F)";
  el.innerHTML = ENTER_ICON + EXIT_ICON;
  el.addEventListener("click", function (event) {
    event.preventDefault();
    event.stopPropagation();
    toggle();
  });

  function mount() {
    if (!el.isConnected) doc.body.appendChild(el);
    sync();
  }

  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", mount, { once: true });
  } else {
    mount();
  }

  function fsElement() {
    return doc.fullscreenElement || doc.webkitFullscreenElement || doc.msFullscreenElement || null;
  }

  function fakeOn() {
    return root.classList.contains("fs-fake");
  }

  function sync() {
    var on = Boolean(fsElement()) || fakeOn();
    el.classList.toggle("is-on", on);
    el.title = on ? "退出全屏 (F)" : "全屏 (F)";
    el.setAttribute("aria-label", on ? "退出全屏" : "进入全屏");
  }

  var toast = null;
  function showToast(text) {
    if (!toast) {
      toast = doc.createElement("div");
      toast.className = "fs-toast";
      doc.body.appendChild(toast);
    }
    toast.textContent = text;
    toast.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(function () {
      toast.classList.remove("show");
    }, 4200);
  }

  function enterFake() {
    root.classList.add("fs-fake");
    window.scrollTo(0, 0);
    sync();
    showToast("当前浏览器不支持网页全屏，已进入沉浸模式；iPhone 可在「分享 → 添加到主屏幕」后用全屏图标打开。");
  }

  function toggle() {
    if (fakeOn()) {
      root.classList.remove("fs-fake");
      sync();
      return;
    }
    if (fsElement()) {
      var exit = doc.exitFullscreen || doc.webkitExitFullscreen || doc.msExitFullscreen;
      if (exit) {
        var p = exit.call(doc);
        if (p && p.catch) p.catch(function () {});
      }
      return;
    }

    var request =
      root.requestFullscreen || root.webkitRequestFullscreen || root.msRequestFullscreen;
    if (typeof request !== "function") {
      enterFake();
      return;
    }

    var result;
    try {
      result = request.call(root, { navigationUI: "hide" });
    } catch (err) {
      try {
        result = request.call(root);
      } catch (err2) {
        enterFake();
        return;
      }
    }
    if (result && result.catch) {
      result.catch(function () {
        // 浏览器拒绝（例如 iOS Safari 的权限策略）时退化
        enterFake();
      });
    }
    // 有些内核既不返回 Promise 也不触发事件，兜底检查一次
    setTimeout(function () {
      if (!fsElement() && !fakeOn() && doc.webkitFullscreenEnabled === false) enterFake();
      sync();
    }, 400);
  }

  ["fullscreenchange", "webkitfullscreenchange", "MSFullscreenChange"].forEach(function (name) {
    doc.addEventListener(name, sync);
  });

  // 从全屏退出（比如按 Esc）时，清掉伪全屏标记
  doc.addEventListener("keydown", function (event) {
    if (event.key === "Escape" && fakeOn()) {
      root.classList.remove("fs-fake");
      sync();
    }
  });

  window.VPFullscreen = {
    toggle: toggle,
    isFullscreen: function () {
      return Boolean(fsElement()) || fakeOn();
    },
    sync: sync,
  };
})();
