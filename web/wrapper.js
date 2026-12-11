/* Post-build browser wrapper. No GameMaker source files are modified.
 *
 * Responsibilities:
 *  - render the canvas at the display's real device-pixel ratio
 *  - size the canvas to the browser viewport before GameMaker starts
 *  - decode bundled OGG instruments to raw PCM in the page
 *  - override the HTML5 audio-decode stub and buffer loader for temp.file
 *  - normalize backslash asset paths used by the desktop-oriented GML
 *  - show a loading screen while sounds are decoded
 *
 * DPR handling: GameMaker HTML5 does not scale its backing store itself.
 * NBS already has HiDPI support (window_scale, hi-res sprites/fonts), so we
 * expose the real devicePixelRatio to GML and give the canvas a buffer of
 * viewport * DPR. The CSS size stays at viewport size, which keeps mouse
 * mapping (runtime uses clientWidth / canvas.width) and logical layout intact.
 */
(function () {
  "use strict";

  document.title = "NBSweb";

  // The stock HTML5 template normally defines this global. Without it the
  // runtime resolves file_text_open_read()/load_text() against "html5game/",
  // so reading noteblockstudio/data/*.txt becomes a 404 ("Illegal file
  // handle"). Point it at the actual game folder used by this export.
  window.g_GameMakerHTML5Dir = "noteblockstudio/";

  // GameMaker's HTML5 buffer-sound path uses a very crude resampler when the
  // AudioContext rate differs from the sound rate. The GML passes 44100, so
  // force the context to 44100 and let the browser do high-quality output
  // resampling instead. Without this, 48 kHz devices produce crackle/static.
  (function forceAudioRate() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    function Wrapped(options) {
      try {
        return new AC(Object.assign({}, options || {}, { sampleRate: 44100 }));
      } catch (e) {
        return new AC(options);
      }
    }
    Wrapped.prototype = AC.prototype;
    window.AudioContext = Wrapped;
    if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;
  })();

  var canvas = null;
  var loading = null;
  var status = null;

  function makeLoading() {
    var style = document.createElement("style");
    style.textContent =
      "html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#171717;color:#ddd;font-family:'Segoe UI','Microsoft YaHei',system-ui,sans-serif}" +
      "#gm4html5_div_id{position:fixed;inset:0;background:#171717}" +
      // No 100vw/100vh here: that stretches a stale buffer on resize. The
      // wrapper sets exact px sizes (as inline !important) instead.
      "#canvas{display:block;outline:none;user-select:none;-webkit-user-select:none;touch-action:none}" +
      "#nbs-loading{position:fixed;inset:0;z-index:50;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;background:radial-gradient(circle at 50% 35%,#262626 0%,#141414 60%,#0d0d0d 100%);transition:opacity .35s ease}" +
      "#nbs-loading.nbs-hidden{opacity:0;pointer-events:none}" +
      "#nbs-loading .t{font-size:26px;font-weight:600;letter-spacing:.02em}" +
      "#nbs-loading .s{font-size:13px;color:#9a9a9a}" +
      "#nbs-loading .bar{width:260px;height:4px;border-radius:999px;background:#333;overflow:hidden}" +
      "#nbs-loading .bar>div{width:40%;height:100%;border-radius:inherit;background:linear-gradient(90deg,#7ee35a,#b8ff7a);animation:nbs-slide 1.25s ease-in-out infinite}" +
      "@keyframes nbs-slide{0%{transform:translateX(-110%)}50%{transform:translateX(90%)}100%{transform:translateX(260%)}}";
    document.head.appendChild(style);

    loading = document.createElement("div");
    loading.id = "nbs-loading";
    loading.innerHTML =
      '<div class="t">NBSweb</div>' +
      '<div class="s" id="nbs-loading-status">正在加载网页版…</div>' +
      '<div class="bar"><div></div></div>';
    document.body.appendChild(loading);
    status = document.getElementById("nbs-loading-status");
  }

  function setStatus(text) {
    if (status) status.textContent = text;
  }

  function ensureUiCss() {
    if (document.getElementById("nbs-ui-css")) return;
    var s = document.createElement("style");
    s.id = "nbs-ui-css";
    s.textContent =
      "#nbs-toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:80;max-width:min(560px,90vw);padding:12px 16px;border-radius:10px;background:#252525;border:1px solid #3a3a3a;color:#eee;font-size:13px;line-height:1.55;box-shadow:0 8px 28px rgba(0,0,0,.45);opacity:0;transition:opacity .2s ease;pointer-events:none}" +
      "#nbs-toast.show{opacity:1}" +
      "#nbs-fatal{position:fixed;left:12px;right:12px;bottom:12px;z-index:90;padding:10px 14px;border-radius:8px;background:#2b1b1b;border:1px solid #6b3b3b;color:#ffd9d9;font-size:12px;display:flex;gap:12px;align-items:center;justify-content:space-between}" +
      "#nbs-fatal button{background:#7a3030;border:0;color:#fff;border-radius:6px;padding:6px 10px;cursor:pointer}";
    document.head.appendChild(s);
  }

  function toast(text, ms) {
    if (window.__nbsDialog) {
      window.__nbsDialog.notify(String(text || ""), "NBSweb", ms || 6000);
      return;
    }
    ensureUiCss();
    var el = document.getElementById("nbs-toast");
    if (!el) {
      el = document.createElement("div");
      el.id = "nbs-toast";
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(el._nbsTimer);
    el._nbsTimer = setTimeout(function () { el.classList.remove("show"); }, ms || 4200);
  }
  window.__nbsToast = toast;

  window.__nbsUnsupported = function (kind) {
    var text =
      kind === "open"
        ? "网页版暂不支持打开文件。请使用桌面版，或等待后续的 Web 文件桥。"
        : "网页版暂不支持保存文件。请使用桌面版，或等待后续的 Web 文件桥。";
    if (window.__nbsDialog) window.__nbsDialog.alert(text, "NBSweb");
    else toast(text);
  };

  function copyText(text, done) {
    function fallback() {
      try {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = document.execCommand("copy");
        document.body.removeChild(ta);
        if (done) done(ok ? "已复制错误信息" : "复制失败，请手动选择错误文本");
      } catch (e) {
        if (done) done("复制失败，请手动选择错误文本");
      }
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          if (done) done("已复制错误信息");
        }).catch(fallback);
      } else {
        fallback();
      }
    } catch (e) {
      fallback();
    }
  }

  var lastFatalKey = "";
  var lastFatalAt = 0;
  function showFatal(message) {
    hideLoading();
    var value = String(message || "未知错误");
    // console.error + window.onerror can both report the same exception with
    // slightly different stack text.
    var key = value.slice(0, 220);
    if (key === lastFatalKey && Date.now() - lastFatalAt < 5000) return;
    lastFatalKey = key;
    lastFatalAt = Date.now();
    if (window.__nbsDialog) {
      window.__nbsDialog.alert("运行错误：" + value.slice(0, 900), "运行错误", {
        sticky: true,
        actions: [
          {
            label: "复制错误",
            onClick: function () {
              copyText(value, function (msg) { toast(msg); });
            }
          },
          { label: "重新加载", onClick: function () { location.reload(); } }
        ]
      });
      return;
    }
    ensureUiCss();
    var el = document.getElementById("nbs-fatal");
    if (!el) {
      el = document.createElement("div");
      el.id = "nbs-fatal";
      var span = document.createElement("span");
      span.id = "nbs-fatal-text";
      var copy = document.createElement("button");
      copy.textContent = "复制错误";
      copy.onclick = function () {
        var text = document.getElementById("nbs-fatal-text").textContent;
        var fallback = function () {
          try {
            var ta = document.createElement("textarea");
            ta.value = text;
            ta.style.position = "fixed";
            ta.style.left = "-9999px";
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            var ok = document.execCommand("copy");
            document.body.removeChild(ta);
            toast(ok ? "已复制错误信息" : "复制失败，请手动选择错误文本");
          } catch (e) {
            toast("复制失败，请手动选择错误文本");
          }
        };
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () {
              toast("已复制错误信息");
            }).catch(fallback);
          } else {
            fallback();
          }
        } catch (e) {
          fallback();
        }
      };
      var exportBtn = document.createElement("button");
      exportBtn.textContent = "导出当前歌曲 (.nbs)";
      exportBtn.onclick = function () {
        // Per-tab request. control_step on this tab consumes it and calls the
        // normal save/download path, including unsaved changes.
        window.__nbsExportRequested = true;
        toast("正在导出当前歌曲…");
        setTimeout(function () {
          if (window.__nbsExportRequested) {
            toast("导出请求未执行：游戏循环可能已停止。可先尝试“重新加载”。", 6500);
          }
        }, 3500);
      };
      var btn = document.createElement("button");
      btn.textContent = "重新加载";
      btn.onclick = function () { location.reload(); };
      el.appendChild(span);
      el.appendChild(exportBtn);
      el.appendChild(copy);
      el.appendChild(btn);
      document.body.appendChild(el);
    }
    var text = document.getElementById("nbs-fatal-text");
    var value = String(message || "未知错误");
    text.textContent = "运行错误：" + value.slice(0, 900);
    text.title = value;
  }

  // GameMaker's runtime catches many exceptions internally and only writes
  // them to the console. Surface those on the page too.
  (function () {
    if (console.__nbsWrapped) return;
    console.__nbsWrapped = true;
    var origError = console.error.bind(console);
    console.error = function () {
      try {
        var text = Array.prototype.map.call(arguments, function (x) {
          return x && x.stack ? x.stack : String(x);
        }).join(" ");
        if (/Unhandled Exception|unable to call function|is not a function|undefined is not/i.test(text)) {
          showFatal(text);
        }
      } catch (e) {}
      return origError.apply(null, arguments);
    };
  })();

  window.addEventListener("error", function (e) {
    if (e && (e.error || e.message)) showFatal(e.message || String(e.error));
  });
  window.addEventListener("unhandledrejection", function (e) {
    if (e && e.reason) showFatal(String(e.reason));
  });

  function hideLoading() {
    if (!loading) return;
    loading.classList.add("nbs-hidden");
    setTimeout(function () {
      if (loading && loading.parentNode) loading.parentNode.removeChild(loading);
    }, 450);
  }

  // NBS relayouts from window_width/window_height every frame (control_draw),
  // so the canvas buffer and CSS size must stay in sync. The buffer is sized
  // in device pixels; the CSS box stays in CSS pixels. GameMaker's update_window
  // then sees the new buffer size and rebuilds the application surface.
  var resizeTimer = null;
  function getRenderDpr() {
    var dpr = Number(window.devicePixelRatio) || 1;
    if (dpr < 1) dpr = 1;
    // GML rounds macOS scale to 2 or 1; match that so both sides agree.
    if (/Mac/i.test(navigator.platform || "")) dpr = dpr > 1.1 ? 2 : 1;
    // Render 1:1 with physical pixels. Supersampling forced the compositor to
    // resample every frame, which made 125-175% scaling look softer. The GML
    // side enables hi-res fonts/sprites for DPR > 1 instead.
    return dpr;
  }

  function canvasCssSize() {
    return {
      w: Math.max(320, Math.floor(window.innerWidth)),
      h: Math.max(240, Math.floor(window.innerHeight))
    };
  }

  function sizeCanvasToViewport() {
    canvas = canvas || document.getElementById("canvas");
    if (!canvas) return;
    var css = canvasCssSize();
    var dpr = getRenderDpr();
    var bw = Math.floor(css.w * dpr);
    var bh = Math.floor(css.h * dpr);
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    // !important prevents GameMaker's own inline window sizing from creating
    // a buffer/CSS mismatch (which would stretch or crop the UI).
    canvas.style.setProperty("width", css.w + "px", "important");
    canvas.style.setProperty("height", css.h + "px", "important");
    canvas.style.setProperty("position", "fixed", "important");
    canvas.style.setProperty("left", "0", "important");
    canvas.style.setProperty("top", "0", "important");
    canvas.style.setProperty("right", "auto", "important");
    canvas.style.setProperty("bottom", "auto", "important");
    canvas.style.setProperty("margin", "0", "important");
    canvas.style.setProperty("transform", "none", "important");
    canvas.style.setProperty("max-width", "none", "important");
    canvas.style.setProperty("max-height", "none", "important");
    // Buffer aspect and CSS aspect are the same; fill avoids fractional
    // rounding leaving a 1px letterbox line.
    canvas.style.setProperty("object-fit", "fill", "important");
    canvas.style.setProperty("object-position", "left top", "important");
    canvas.style.display = "block";
    // GML reads these committed values; do not expose every intermediate drag
    // size or update_window() will resize the surface on every frame.
    window.__nbsViewportW = css.w;
    window.__nbsViewportH = css.h;
    window.__nbsDpr = dpr;
    if (window.__nbsDebug) {
      window.__nbsDebug.renderScale = dpr;
      window.__nbsDebug.buffer = [bw, bh];
      window.__nbsDebug.viewport = [css.w, css.h];
    }
  }

  // Browser zoom changes devicePixelRatio without necessarily firing resize.
  // Re-arm a resolution media query on every change and resize the buffer.
  var dprQuery = null;
  function watchDpr() {
    if (!window.matchMedia) return;
    if (dprQuery) {
      if (dprQuery.removeEventListener) dprQuery.removeEventListener("change", onDprChange);
      else if (dprQuery.removeListener) dprQuery.removeListener(onDprChange);
    }
    try {
      dprQuery = window.matchMedia("(resolution: " + getRenderDpr() + "dppx)");
    } catch (e) {
      dprQuery = null;
      return;
    }
    if (dprQuery.addEventListener) dprQuery.addEventListener("change", onDprChange);
    else if (dprQuery.addListener) dprQuery.addListener(onDprChange);
  }

  function onDprChange() {
    setTimeout(sizeCanvasToViewport, 0);
    setTimeout(watchDpr, 0);
  }

  function preSize() {
    sizeCanvasToViewport();
    watchDpr();
    window.addEventListener("resize", function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(sizeCanvasToViewport, 120);
    });
    // A tab can be resized while hidden; once visible, make the next frame use
    // the current viewport instead of the stale size.
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) setTimeout(sizeCanvasToViewport, 0);
    });
    window.addEventListener("beforeunload", function (e) {
      if (!window.__nbsDirty) return;
      e.preventDefault();
      e.returnValue = "";
      return "";
    });
  }

  function normalizeUrl(url) {
    if (typeof url !== "string") return url;
    return url.replace(/\\/g, "/");
  }

  // The GML uses Windows separators when it thinks os_type is Windows. Browsers
  // do not normalize backslashes in XHR URLs, so do it here.
  (function patchXHR() {
    if (!window.XMLHttpRequest) return;
    var open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      args[1] = normalizeUrl(url);
      return open.apply(this, args);
    };
  })();

  // GameMaker's file_exists() uses a *synchronous* HEAD XHR. At startup it is
  // called for many bundled/fake paths; on a high-latency link every call
  // freezes the main thread for seconds. Answer those probes from the build
  // manifest instead of touching the network.
  var fileManifest = null;
  var fileManifestLower = null;
  var fileManifestReady = false;

  function normalizeFsPath(path) {
    var value = String(path || "");
    var hash = value.indexOf("#");
    if (hash >= 0) value = value.slice(0, hash);
    var query = value.indexOf("?");
    if (query >= 0) value = value.slice(0, query);
    value = value.replace(/\\/g, "/");
    var origin = /^[a-z]+:\/\/[^/]*\//i.exec(value);
    if (origin) value = value.slice(origin[0].length);
    value = value.replace(/^\.?\//, "").replace(/^\/+/, "");
    try {
      value = decodeURI(value);
    } catch (e) {}
    return value;
  }

  function nbsFileExists(path) {
    var value = normalizeFsPath(path);
    if (!value) return false;
    if (/\/(settings|settings_dev)\.ini$/i.test(value)) return true;
    var base = value.split("/").pop();
    if (base && pcmByName[base]) return true;
    if (!fileManifestReady) return false;
    if (fileManifest[value] !== undefined) return true;
    return fileManifestLower[value.toLowerCase()] !== undefined;
  }

  function loadFileManifest() {
    return fetch("files.json", { cache: "no-cache" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (list) {
        if (!Array.isArray(list)) return;
        fileManifest = Object.create(null);
        fileManifestLower = Object.create(null);
        for (var i = 0; i < list.length; i++) {
          var p = normalizeFsPath(list[i]);
          if (!p) continue;
          fileManifest[p] = 1;
          fileManifestLower[p.toLowerCase()] = 1;
        }
        fileManifestReady = true;
        if (window.__nbsDebug) window.__nbsDebug.files = list.length;
      })
      .catch(function () {});
  }

  (function patchSyncHead() {
    if (!window.XMLHttpRequest) return;
    var nativeOpen = XMLHttpRequest.prototype.open;
    var nativeSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url, async) {
      this.__nbsHead = String(method || "").toUpperCase() === "HEAD" && async === false;
      this.__nbsHeadUrl = url;
      return nativeOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      if (this.__nbsHead && fileManifestReady) {
        var exists = nbsFileExists(this.__nbsHeadUrl);
        try {
          Object.defineProperty(this, "status", { value: exists ? 200 : 404, configurable: true });
          Object.defineProperty(this, "readyState", { value: 4, configurable: true });
        } catch (e) {}
        return;
      }
      return nativeSend.apply(this, arguments);
    };
  })();

  // HTML5 browsers cap the number of live AudioContexts (Chrome ~6). Creating
  // one context per instrument made startup stall once that limit was hit.
  // Decode every instrument with a single shared context instead.
  var DECODE_RATE = 44100;
  var decodeCtx = null;

  function getDecodeContext() {
    if (decodeCtx) return decodeCtx;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      // wrapper's AudioContext shim forces 44100, so decodeAudioData already
      // resamples to the rate the GML expects.
      decodeCtx = new Ctx();
    } catch (e) {
      decodeCtx = null;
    }
    return decodeCtx;
  }

  function audioBufferToPcm(audioBuffer) {
    var frames = Math.max(1, Math.ceil(audioBuffer.duration * DECODE_RATE));
    var left = audioBuffer.getChannelData(0);
    var right = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : left;
    var bytes = new Uint8Array(frames * 4);
    var view = new DataView(bytes.buffer);
    for (var i = 0; i < frames; i++) {
      var l = Math.max(-1, Math.min(1, left[i]));
      var r = Math.max(-1, Math.min(1, right[i]));
      // The native GMaudioTools decoder writes signed 16-bit little-endian
      // PCM. postbuild.mjs fixes the runtime's extra "- 1.0" conversion.
      view.setInt16(i * 4, l < 0 ? l * 0x8000 : l * 0x7fff, true);
      view.setInt16(i * 4 + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    }
    return bytes;
  }

  // Only used if the browser ignored the requested 44100 context rate.
  function resampleToPcm(audioBuffer) {
    var Oac = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Oac) return Promise.resolve(null);
    var frames = Math.max(1, Math.ceil(audioBuffer.duration * DECODE_RATE));
    var offline = new Oac(2, frames, DECODE_RATE);
    var source = offline.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(offline.destination);
    source.start(0);
    return offline.startRendering().then(audioBufferToPcm);
  }

  function decodeToPcm(arrayBuffer) {
    var ctx = getDecodeContext();
    if (!ctx) return Promise.resolve(null);
    return ctx.decodeAudioData(arrayBuffer.slice(0)).then(function (audioBuffer) {
      if (Math.abs(audioBuffer.sampleRate - DECODE_RATE) < 1) return audioBufferToPcm(audioBuffer);
      return resampleToPcm(audioBuffer);
    }).catch(function (e) {
      console.warn("[NBS] sound decode failed:", e);
      return null;
    });
  }

  function withTimeout(promise, ms, fallback) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        resolve(fallback);
      }, ms);
      Promise.resolve(promise).then(function (value) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      }, function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(fallback);
      });
    });
  }

  var pcmByName = Object.create(null);
  // Offline audio export reads the decoded instrument PCM from the page.
  window.__nbsPcmByName = pcmByName;
  window.__nbsDebug = { decoded: 0, errors: [] };

  // HTML5 GameMaker returns `undefined` for unset array cells and for INI keys
  // that are missing. Desktop GML treats those as 0 / "" / false. Patching each
  // call site is a losing game, so coerce at the runtime boundary instead.
  function installUndefinedCompat() {
    if (window.__nbsUndefinedCompat) return;
    window.__nbsUndefinedCompat = true;
    var debug = window.__nbsDebug || (window.__nbsDebug = { decoded: 0, errors: [] });
    if (typeof debug.coerced !== "number") debug.coerced = 0;
    if (!debug.coercedSamples) debug.coercedSamples = [];
    var specs = [
      ["yyGetReal", 0],
      ["yyGetInt32", 0],
      ["yyGetInt64", 0],
      ["yyGetString", ""],
      ["yyGetBool", false]
    ];
    specs.forEach(function (spec) {
      var name = spec[0];
      var fallback = spec[1];
      var original = window[name];
      if (typeof original !== "function") return;
      window[name] = function (value) {
        if (value === undefined || value === null) {
          debug.coerced++;
          if (debug.coercedSamples.length < 8) {
            debug.coercedSamples.push({
              fn: name,
              stack: String((new Error()).stack || "")
            });
          }
          return fallback;
        }
        return original.apply(this, arguments);
      };
    });
    debug.undefinedCompat = true;
  }

  // Merge the shipped template into whatever settings already exist. Upstream
  // adds keys regularly; a missing key must not turn into `undefined` later.
  function parseIniSections(text) {
    var lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
    var sections = [];
    var byName = Object.create(null);
    var current = null;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
      if (header) {
        current = { name: header[1], end: i + 1, keys: Object.create(null), lines: [] };
        sections.push(current);
        byName[current.name] = current;
        continue;
      }
      if (!current) continue;
      current.end = i + 1;
      current.lines.push(line);
      var eq = line.indexOf("=");
      if (eq > 0 && !/^\s*[;#]/.test(line)) {
        current.keys[line.slice(0, eq).trim()] = line;
      }
    }
    return { lines: lines, sections: sections, byName: byName };
  }

  function mergeIni(existing, template) {
    if (!existing) return template;
    var have = parseIniSections(existing);
    var tpl = parseIniSections(template);
    var inserts = [];
    var append = [];
    for (var s = 0; s < tpl.sections.length; s++) {
      var ts = tpl.sections[s];
      var target = have.byName[ts.name];
      var missing = [];
      for (var l = 0; l < ts.lines.length; l++) {
        var line = ts.lines[l];
        var eq = line.indexOf("=");
        if (eq <= 0 || /^\s*[;#]/.test(line)) {
          if (!target) missing.push(line);
          continue;
        }
        var key = line.slice(0, eq).trim();
        if (target && target.keys[key] !== undefined) continue;
        missing.push(line);
      }
      if (!missing.length) continue;
      if (target) {
        inserts.push({ at: target.end, lines: missing.slice() });
      } else {
        append.push("[" + ts.name + "]");
        append = append.concat(missing);
      }
    }
    // Apply insertions bottom-up so earlier indices stay valid.
    inserts.sort(function (a, b) { return b.at - a.at; });
    for (var i = 0; i < inserts.length; i++) {
      have.lines.splice.apply(have.lines, [inserts[i].at, 0].concat(inserts[i].lines));
    }
    var out = have.lines.join("\n").replace(/\s+$/, "");
    if (append.length) out += (out ? "\n" : "") + append.join("\n");
    return out + "\n";
  }

  function ensureSettings() {
    try {
      return fetch("default-settings.ini", { cache: "no-store" })
        .then(function (r) { return r.ok ? r.text() : ""; })
        .then(function (template) {
          if (!template) return;
          var lastMerged = "";
          for (var i = 0; i < localStorage.length; i++) {
            var key = localStorage.key(i);
            if (!key || key.indexOf(".settings") < 0) continue;
            var value = localStorage.getItem(key) || "";
            var next = value ? mergeIni(value, template) : template;
            next = next.replace(/acrylic="1"/g, 'acrylic="0"');
            lastMerged = next;
            if (next !== value) localStorage.setItem(key, next);
          }
          var initial = lastMerged || template.replace(/acrylic="1"/g, 'acrylic="0"');
          for (var c = 0; c < 2; c++) {
            var canonical = c === 0
              ? "NoteBlockStudio.0.NoteBlockStudio.0.settings_dev.ini"
              : "NoteBlockStudio.0.NoteBlockStudio.0.settings.ini";
            if (localStorage.getItem(canonical) === null) {
              localStorage.setItem(canonical, initial);
            }
          }
        })
        .catch(function () {});
    } catch (e) {}
    return Promise.resolve();
  }

  function loadSounds() {
    var started = performance.now();
    return fetch("sounds.json", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (list) {
        if (!Array.isArray(list) || list.length === 0) return;
        var done = 0;
        setStatus("正在解码音色… 0/" + list.length);
        return Promise.all(list.map(function (item) {
          var job = fetch(encodeURI(normalizeUrl(item.path)), { cache: "force-cache" })
            .then(function (r) { return r.ok ? r.arrayBuffer() : null; })
            .then(function (buf) {
              if (!buf) return null;
              return decodeToPcm(buf);
            });
          return withTimeout(job, 12000, null).then(function (pcm) {
            if (pcm) {
              pcmByName[item.name] = pcm;
              window.__nbsDebug.decoded = Object.keys(pcmByName).length;
            } else {
              window.__nbsDebug.errors.push(item.name);
            }
            done++;
            setStatus("正在解码音色… " + done + "/" + list.length);
          }).catch(function () {});
        })).then(function () {
          window.__nbsDebug.soundsMs = Math.round(performance.now() - started);
        });
      })
      .catch(function () {});
  }

  // postbuild.mjs rewrites the generated HTML5 runtime to call these hooks.
  window.__nbsTakeSound = function (src) {
    var base = normalizeUrl(String(src)).split("/").pop();
    var pcm = pcmByName[base];
    if (!pcm) return -1;
    window.__nbsPcm = pcm;
    window.__nbsPcmPending = true;
    return 0;
  };
  window.__nbsSoundExists = function (path) {
    var base = normalizeUrl(String(path)).split("/").pop();
    return !!pcmByName[base];
  };

  // GameMaker loads every texture page during GameMaker_Init(), after the
  // "正在启动…" status is shown. On a slow link that phase takes most of the
  // startup time, so report how many pages have arrived instead of leaving
  // the loader looking stuck.
  var textureTotal = 0;
  var texturesLoaded = 0;
  var trackedTextures = Object.create(null);
  var imageHooked = false;
  var texturePhase = false;

  function updateTextureStatus() {
    if (!texturePhase) return;
    if (!textureTotal) {
      setStatus("正在加载资源… " + texturesLoaded);
    } else {
      setStatus("正在加载资源… " + Math.min(texturesLoaded, textureTotal) + "/" + textureTotal);
    }
  }

  function trackImage(img) {
    try {
      var descriptor = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
      if (!descriptor || !descriptor.set) return;
      Object.defineProperty(img, "src", {
        configurable: true,
        enumerable: true,
        get: function () {
          return descriptor.get.call(img);
        },
        set: function (value) {
          try {
            var url = String(value);
            if (/_texture_\d+\.(webp|png)$/i.test(url) && !trackedTextures[url]) {
              trackedTextures[url] = 1;
              texturePhase = true;
              updateTextureStatus();
              var done = function () {
                texturesLoaded++;
                updateTextureStatus();
              };
              img.addEventListener("load", done, { once: true });
              img.addEventListener("error", done, { once: true });
            }
          } catch (e) {}
          return descriptor.set.call(img, value);
        }
      });
    } catch (e) {}
  }

  function installImageTracker() {
    if (imageHooked) return;
    imageHooked = true;
    var NativeImage = window.Image;
    if (!NativeImage) return;
    function WrappedImage(w, h) {
      var img = w !== undefined ? new NativeImage(w, h) : new NativeImage();
      trackImage(img);
      return img;
    }
    WrappedImage.prototype = NativeImage.prototype;
    window.Image = WrappedImage;
  }

  function loadTextureManifest() {
    try {
      fetch("textures.json", { cache: "no-cache" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (list) {
          if (Array.isArray(list) && list.length) {
            textureTotal = list.length;
            updateTextureStatus();
          }
        })
        .catch(function () {});
    } catch (e) {}
  }

  function startGame() {
    var gm = window.GameMaker_Init;
    if (typeof gm !== "function") {
      console.error("[NBS] GameMaker_Init not found");
      return;
    }
    installUndefinedCompat();
    window.__nbsDebug.audioShim = window.__nbsPatched === true;
    window.__nbsDebug.audioFixed = window.__nbsAudioFixed === true;
    setStatus("正在启动…");
    // Keep the custom loading screen until GML draws its first frame. A fixed
    // timeout exposes GameMaker's own loading screen on slow first loads.
    window.__nbsGameReady = function () {
      hideLoading();
    };
    gm();
    // GameMaker may adjust the canvas to the application_surface size during
    // init. Force it back to the real viewport so CSS never scales the frame.
    setTimeout(sizeCanvasToViewport, 0);
    setTimeout(sizeCanvasToViewport, 300);
  }

  makeLoading();
  preSize();
  installImageTracker();
  loadTextureManifest();
  // Do not rewrite canvas.width/height on resize: that resets GameMaker's
  // WebGL surface and causes white screens. The game is sized once at startup.

  // The HTML normally assigns window.onload = GameMaker_Init. Cancel that and
  // start only after the OGG samples have been decoded.
  window.onload = null;
  window.addEventListener("load", function () {
    Promise.all([loadSounds(), ensureSettings(), loadFileManifest()]).then(startGame);
  });
})();
