/* NBSweb dialog layer built on 7.css.
 *
 * - Background notifications / progress windows stack in the bottom-right,
 *   can be minimized to a tray button and restored.
 * - Modal prompts use the same window chrome, with a dim backdrop.
 * - Every dialog is draggable by its title bar.
 * - Native confirm() is intentionally left to the GML side (synchronous).
 */
(function () {
  "use strict";
  if (window.__nbsDialog) return;

  var stack = null;
  var tray = null;
  var trayText = null;
  var modalRoot = null;
  var zIndex = 90;
  var hidden = [];
  var modalOpen = false;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function installCss() {
    if (document.getElementById("nbs-dialog-css")) return;
    var style = document.createElement("style");
    style.id = "nbs-dialog-css";
    style.textContent =
      ".nbs-stack{position:fixed;right:14px;bottom:56px;z-index:70;display:flex;flex-direction:column;align-items:flex-end;gap:8px;max-height:70vh;overflow:auto;padding:2px;pointer-events:none}" +
      ".nbs-stack .window{width:min(360px,calc(100vw - 28px));position:relative !important;left:auto !important;top:auto !important;right:auto !important;bottom:auto !important;margin:0 !important;transform:none !important;opacity:1 !important;visibility:visible !important;pointer-events:auto;z-index:auto}" +
      ".nbs-stack .window.nbs-floating,.nbs-modal-backdrop .window.nbs-floating{position:fixed !important;margin:0 !important;transform:none !important;opacity:1 !important;visibility:visible !important;z-index:95}" +
      ".nbs-dialog.nbs-floating{position:fixed !important;margin:0 !important;transform:none !important;opacity:1 !important;visibility:visible !important;z-index:95}" +
      ".nbs-modal-backdrop{position:fixed;inset:0;z-index:92;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.28);backdrop-filter:none;pointer-events:auto}" +
      ".nbs-modal-backdrop .window{width:min(440px,calc(100vw - 32px));position:relative !important;left:auto !important;top:auto !important;margin:0 !important;transform:none !important;opacity:1 !important;visibility:visible !important;z-index:93}" +
      ".nbs-dialog,.nbs-dialog .window-body{color:#111}" +
      ".nbs-dialog .window-body{font:var(--w7-font);line-height:1.55;white-space:pre-wrap;word-break:break-word;max-height:52vh;overflow:auto}" +
      ".nbs-dialog .nbs-dialog-text{margin:0 0 8px}" +
      ".nbs-dialog .nbs-dialog-label{display:block;margin:0 0 6px}" +
      ".nbs-dialog input[type=text]{width:100%;box-sizing:border-box;margin:0 0 4px}" +
      ".nbs-dialog-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:10px}" +
      ".nbs-dialog-actions button{min-width:78px}" +
      ".nbs-dialog [role=progressbar]>div{transition:width .18s linear}" +
      ".nbs-progress-detail{color:#555;font-size:11px;margin-top:4px;white-space:pre-wrap;word-break:break-all;min-height:15px}" +
      ".nbs-progress-title{margin:0 0 6px}" +
      ".nbs-tray{position:fixed;right:14px;bottom:14px;z-index:94;display:none;min-width:96px}" +
      ".nbs-tray.show{display:block}" +
      ".nbs-dialog .title-bar-text{user-select:none}" +
      ".nbs-dialog .title-bar{cursor:default;touch-action:none;user-select:none}";
    document.head.appendChild(style);
  }

  function ensureRoots() {
    installCss();
    if (stack) return;
    stack = el("div", "nbs-stack");
    document.body.appendChild(stack);

    tray = el("button", "nbs-tray");
    tray.type = "button";
    trayText = el("span", "", "通知 0");
    tray.appendChild(trayText);
    tray.title = "显示已最小化的通知";
    tray.addEventListener("click", function () {
      var list = hidden.slice();
      hidden.length = 0;
      for (var i = 0; i < list.length; i++) {
        list[i].style.display = "";
        list[i].style.zIndex = String(++zIndex);
      }
      updateTray();
    });
    document.body.appendChild(tray);
  }

  function updateTray() {
    if (!tray) return;
    tray.classList.toggle("show", hidden.length > 0);
    trayText.textContent = "通知 " + hidden.length;
  }

  function minimize(win) {
    if (!win.parentNode || win.style.display === "none") return;
    win.style.display = "none";
    if (hidden.indexOf(win) < 0) hidden.push(win);
    updateTray();
  }

  function restore(win) {
    var i = hidden.indexOf(win);
    if (i >= 0) hidden.splice(i, 1);
    win.style.display = "";
    updateTray();
  }

  function closeWindow(win, onClose) {
    var i = hidden.indexOf(win);
    if (i >= 0) hidden.splice(i, 1);
    updateTray();
    if (win._nbsTimer) clearTimeout(win._nbsTimer);
    if (win.parentNode) win.parentNode.removeChild(win);
    var parent = win._nbsBackdrop;
    if (parent && parent.parentNode) parent.parentNode.removeChild(parent);
    if (onClose) onClose();
    if (win._nbsModal) {
      modalOpen = false;
      modalRoot = null;
      if (window.__nbsDialogKeys) {
        window.onkeydown = window.__nbsDialogKeys.down;
        window.onkeyup = window.__nbsDialogKeys.up;
        window.__nbsDialogKeys = null;
      }
    }
  }

  function attachDrag(win, handle) {
    handle.addEventListener("pointerdown", function (ev) {
      if (ev.button !== 0) return;
      if (ev.target && ev.target.closest && ev.target.closest("button,input,select,textarea,a")) return;

      var rect = win.getBoundingClientRect();
      // A stack child can be clipped or reflowed by the flex parent. Once the
      // user starts dragging, detach it and position it against the viewport.
      if (win.parentNode && win.parentNode.classList && win.parentNode.classList.contains("nbs-stack")) {
        document.body.appendChild(win);
      }
      win.classList.add("nbs-floating");
      win.style.width = rect.width + "px";
      // The stack/modal CSS pins left/top with !important; use inline
      // !important too, otherwise the drag is ignored and the window reflows.
      win.style.setProperty("left", rect.left + "px", "important");
      win.style.setProperty("top", rect.top + "px", "important");
      win.style.zIndex = String(++zIndex);

      var startX = ev.clientX;
      var startY = ev.clientY;
      var originX = rect.left;
      var originY = rect.top;
      var captured = false;
      function move(e) {
        var maxX = Math.max(0, window.innerWidth - rect.width);
        var maxY = Math.max(0, window.innerHeight - rect.height);
        win.style.setProperty("left", Math.max(0, Math.min(maxX, originX + e.clientX - startX)) + "px", "important");
        win.style.setProperty("top", Math.max(0, Math.min(maxY, originY + e.clientY - startY)) + "px", "important");
      }
      function up() {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        if (captured && handle.releasePointerCapture) {
          try { handle.releasePointerCapture(ev.pointerId); } catch (e) {}
        }
      }
      if (handle.setPointerCapture) {
        try {
          handle.setPointerCapture(ev.pointerId);
          captured = true;
        } catch (e) {}
      }
      if (captured) {
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", up, { once: true });
        handle.addEventListener("pointercancel", up, { once: true });
      } else {
        document.addEventListener("pointermove", move);
        document.addEventListener("pointerup", up, { once: true });
      }
      ev.preventDefault();
      ev.stopPropagation();
    });
  }

  function buildWindow(opts) {
    ensureRoots();
    var win = el("div", "window active nbs-dialog");
    win.setAttribute("role", "dialog");
    win.setAttribute("aria-label", opts.title || "NBSweb");
    if (opts.modal) win.classList.add("nbs-modal-window");
    // GameMaker listens on window.onkeydown and prevents the browser default,
    // which makes dialog inputs impossible to type into. Keep keyboard events
    // inside the dialog; the input's own default action still runs.
    ["keydown", "keyup", "keypress", "beforeinput", "input"].forEach(function (type) {
      win.addEventListener(type, function (ev) { ev.stopPropagation(); }, false);
    });

    var bar = el("div", "title-bar");
    var title = el("div", "title-bar-text", opts.title || "NBSweb");
    var controls = el("div", "title-bar-controls");
    if (opts.minimizable !== false) {
      var min = el("button");
      min.setAttribute("aria-label", "Minimize");
      min.title = "最小化";
      min.addEventListener("click", function (ev) {
        ev.stopPropagation();
        minimize(win);
      });
      controls.appendChild(min);
    }
    var close = el("button");
    close.setAttribute("aria-label", "Close");
    close.title = "关闭";
    close.addEventListener("click", function (ev) {
      ev.stopPropagation();
      if (opts.onCancel) opts.onCancel();
      closeWindow(win, opts.onClose);
    });
    controls.appendChild(close);
    bar.appendChild(title);
    bar.appendChild(controls);

    var body = el("div", "window-body has-space");
    body.appendChild(opts.content);
    win.appendChild(bar);
    win.appendChild(body);

    if (opts.footer) {
      // 7.css dialogs put their buttons in the body; a separate <footer>
      // adds another border and a large empty strip.
      var actions = el("div", "nbs-dialog-actions");
      actions.appendChild(opts.footer);
      body.appendChild(actions);
    }

    attachDrag(win, bar);
    win.addEventListener("pointerdown", function () {
      if (!win.classList.contains("nbs-floating")) win.style.zIndex = String(++zIndex);
    });

    return { win: win, body: body };
  }

  function makeButton(label, defaultButton) {
    var b = el("button", defaultButton ? "default" : "", label);
    b.type = "button";
    return b;
  }

  function openModal(opts) {
    ensureRoots();
    if (modalOpen) return null;
    modalOpen = true;
    // GameMaker swallows key events on window.onkeydown/up. Disable them while
    // a modal input is open; restore them when the dialog closes.
    if (!window.__nbsDialogKeys) {
      window.__nbsDialogKeys = { down: window.onkeydown, up: window.onkeyup };
      window.onkeydown = null;
      window.onkeyup = null;
    }
    var backdrop = el("div", "nbs-modal-backdrop");
    var built = buildWindow(opts);
    var win = built.win;
    win._nbsModal = true;
    win._nbsBackdrop = backdrop;
    backdrop.appendChild(win);
    document.body.appendChild(backdrop);
    modalRoot = backdrop;
    win.style.zIndex = String(++zIndex);
    return { win: win, body: built.body, backdrop: backdrop };
  }

  var api = {};

  api.alert = function (text, title, options) {
    options = options || {};
    ensureRoots();
    var content = el("div");
    var p = el("p", "nbs-dialog-text", String(text || ""));
    content.appendChild(p);

    var footer = null;
    if (options.actions && options.actions.length) {
      footer = document.createElement("div");
      for (var i = 0; i < options.actions.length; i++) {
        (function (action) {
          var b = makeButton(action.label || "确定", !!action.default);
          b.addEventListener("click", function () {
            if (action.onClick) action.onClick();
            closeWindow(win);
          });
          footer.appendChild(b);
        })(options.actions[i]);
      }
    }

    var built = buildWindow({
      title: title || "NBSweb",
      content: content,
      footer: footer,
      minimizable: !options.sticky,
      onClose: options.onClose
    });
    var win = built.win;
    stack.appendChild(win);
    if (options.sticky) {
      win.style.display = "";
    } else {
      var ms = options.autoHide === false ? 0 : options.autoHide || 8000;
      if (ms > 0) {
        win._nbsTimer = setTimeout(function () {
          minimize(win);
        }, ms);
      }
    }
    return {
      close: function () { closeWindow(win); },
      minimize: function () { minimize(win); },
      element: win
    };
  };

  api.notify = function (text, title, ms) {
    return api.alert(text, title || "NBSweb", { autoHide: ms || 6000 });
  };

  api.prompt = function (title, defaultValue, options) {
    options = options || {};
    var labelText = options.label || "文件名";
    var content = el("div");
    var label = el("label", "nbs-dialog-label", labelText);
    var input = document.createElement("input");
    input.type = "text";
    input.value = defaultValue || "";
    input.spellcheck = false;
    content.appendChild(label);
    content.appendChild(input);

    var footer = document.createElement("div");
    var cancel = makeButton(options.cancel || "取消");
    var ok = makeButton(options.ok || "确定", true);
    footer.appendChild(cancel);
    footer.appendChild(ok);

    return new Promise(function (resolve) {
      var settled = false;
      function finish(value) {
        if (settled) return;
        settled = true;
        if (win) win.removeEventListener("keydown", onKey);
        closeWindow(win);
        resolve(value);
      }
      function onKey(ev) {
        if (ev.key === "Escape") {
          ev.preventDefault();
          finish(null);
        } else if (ev.key === "Enter") {
          ev.preventDefault();
          var v = input.value.trim();
          finish(v ? v : null);
        }
      }

      var built = openModal({
        title: title || "保存文件",
        content: content,
        footer: footer,
        onCancel: function () { finish(null); }
      });
      if (!built) {
        resolve(null);
        return;
      }
      var win = built.win;
      ok.addEventListener("click", function () {
        var v = input.value.trim();
        finish(v ? v : null);
      });
      cancel.addEventListener("click", function () {
        finish(null);
      });
      win.addEventListener("keydown", onKey);
      setTimeout(function () {
        input.focus();
        input.select();
      }, 30);
    });
  };

  api.progress = function (title, label) {
    ensureRoots();
    var content = el("div");
    var head = el("p", "nbs-progress-title", label || "处理中…");
    var bar = el("div");
    bar.setAttribute("role", "progressbar");
    bar.classList.add("animate");
    bar.setAttribute("aria-valuemin", "0");
    bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", "0");
    var fill = el("div");
    fill.style.width = "0%";
    bar.appendChild(fill);
    var detail = el("div", "nbs-progress-detail", "");
    content.appendChild(head);
    content.appendChild(bar);
    content.appendChild(detail);

    var footer = document.createElement("div");
    var closeBtn = makeButton("关闭");
    footer.appendChild(closeBtn);

    var built = buildWindow({
      title: title || "导出",
      content: content,
      footer: footer,
      minimizable: true
    });
    var win = built.win;
    stack.appendChild(win);
    closeBtn.addEventListener("click", function () { closeWindow(win); });

    var api2 = {
      element: win,
      set: function (value, text) {
        var v = Math.max(0, Math.min(100, Number(value) || 0));
        fill.style.width = v + "%";
        bar.setAttribute("aria-valuenow", String(Math.round(v)));
        if (text !== undefined) detail.textContent = String(text);
      },
      title: function (text) {
        head.textContent = String(text);
      },
      done: function (text) {
        api2.set(100, text || "已完成");
        win.classList.remove("error");
      },
      fail: function (text) {
        win.classList.add("error");
        bar.classList.add("error");
        detail.textContent = String(text || "失败");
      },
      close: function () { closeWindow(win); },
      minimize: function () { minimize(win); }
    };
    return api2;
  };

  api.hideAll = function () {
    if (!stack) return;
    var wins = Array.prototype.slice.call(stack.children);
    for (var i = 0; i < wins.length; i++) minimize(wins[i]);
  };

  window.__nbsDialog = api;
})();
