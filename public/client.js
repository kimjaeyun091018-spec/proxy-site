// 프록시로 연 페이지에 들어가는 스크립트.
// 사이트의 JavaScript가 직접 보내는 요청(fetch, XHR, 동적 <script>/<img> 등)도
// 프록시를 거치도록 주소를 바꿔 준다.
(function () {
  if (window.__proxyClientLoaded) return;
  window.__proxyClientLoaded = true;

  var P = "/proxy/";
  var ORIGIN = location.origin;
  var SKIP = /^(data:|blob:|javascript:|about:|mailto:|tel:|#)/i;

  // 지금 보고 있는 원래 사이트 주소
  function current() {
    var p = location.pathname + location.search + location.hash;
    if (p.indexOf(P) === 0) return p.slice(P.length).replace(/^(https?):\/(?!\/)/i, "$1://");
    return document.documentElement.getAttribute("data-proxy-base") || "about:blank";
  }

  function px(u) {
    if (u == null) return u;
    if (typeof u === "object" && u.href) u = u.href;
    u = String(u).trim();
    if (!u || SKIP.test(u)) return u;
    if (u.indexOf(P) === 0 || u.indexOf(ORIGIN + P) === 0) return u;
    try {
      var a = new URL(u, current());
      if (a.protocol !== "http:" && a.protocol !== "https:") return u;
      // 프록시 서버 자신의 주소로 계산된 경우 → 원래 사이트 주소로 되돌림
      if (a.origin === ORIGIN) a = new URL(a.pathname + a.search + a.hash, current());
      return P + a.href;
    } catch (e) {
      return u;
    }
  }
  window.__proxyUrl = px;

  function pxSrcset(v) {
    if (v == null) return v;
    return String(v).split(",").map(function (part) {
      var bits = part.trim().split(/\s+/);
      bits[0] = px(bits[0]);
      return bits.join(" ");
    }).join(", ");
  }

  function pxCss(css) {
    if (!css || css.indexOf("url(") < 0 && css.indexOf("@import") < 0) return css;
    return String(css)
      .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, function (m, q, u) { return "url(" + q + px(u) + q + ")"; })
      .replace(/@import\s+(['"])([^'"]+)\1/gi, function (m, q, u) { return "@import " + q + px(u) + q; });
  }

  // HTML 문자열 안의 주소 (innerHTML 등으로 넣는 경우)
  var ATTR_Q = /(\s(?:href|src|action|poster|data-src|formaction)\s*=\s*)(["'])(.*?)\2/gi;
  var ATTR_U = /(\s(?:href|src|action|poster|data-src|formaction)\s*=\s*)([^\s"'>]+)/gi;
  var SRCSET = /(\ssrcset\s*=\s*)(["'])(.*?)\2/gi;
  var STYLE_A = /(\sstyle\s*=\s*)(["'])(.*?)\2/gi;
  function unent(u) { return u.replace(/&amp;/g, "&"); }
  function pxHtml(html) {
    if (typeof html !== "string" || html.indexOf("=") < 0) return html;
    return html
      .replace(ATTR_Q, function (m, a, q, u) { return a + q + px(unent(u)) + q; })
      .replace(ATTR_U, function (m, a, u) { return a + '"' + px(unent(u)) + '"'; })
      .replace(SRCSET, function (m, a, q, u) { return a + q + pxSrcset(unent(u)) + q; })
      .replace(STYLE_A, function (m, a, q, c) { return a + q + pxCss(c) + q; });
  }

  // fetch
  var _fetch = window.fetch;
  if (_fetch) {
    window.fetch = function (input, init) {
      try {
        if (input instanceof Request) input = new Request(px(input.url), input);
        else input = px(input);
      } catch (e) {}
      return _fetch.call(this, input, init);
    };
  }

  // XMLHttpRequest
  var _open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    arguments[1] = px(u);
    return _open.apply(this, arguments);
  };

  // sendBeacon, window.open
  if (navigator.sendBeacon) {
    var _beacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (u, d) { return _beacon(px(u), d); };
  }
  var _wopen = window.open;
  window.open = function (u) {
    if (u) arguments[0] = px(u);
    return _wopen.apply(this, arguments);
  };

  // 요소의 src / href / action 속성
  var URL_ATTRS = { src: 1, href: 1, action: 1, poster: 1, formaction: 1 };
  var _setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    var n = String(name).toLowerCase();
    if (URL_ATTRS[n] && !(this instanceof SVGElement)) value = px(value);
    else if (n === "srcset" || n === "imagesrcset") value = pxSrcset(value);
    else if (n === "style") value = pxCss(value);
    return _setAttr.call(this, name, value);
  };

  function hook(Cls, prop, fn) {
    fn = fn || px;
    if (!Cls) return;
    var d = Object.getOwnPropertyDescriptor(Cls.prototype, prop);
    if (!d || !d.set) return;
    Object.defineProperty(Cls.prototype, prop, {
      configurable: true,
      enumerable: d.enumerable,
      get: d.get,
      set: function (v) { d.set.call(this, fn(v)); },
    });
  }
  hook(window.HTMLScriptElement, "src");
  hook(window.HTMLImageElement, "src");
  hook(window.HTMLIFrameElement, "src");
  hook(window.HTMLSourceElement, "src");
  hook(window.HTMLMediaElement, "src");
  hook(window.HTMLLinkElement, "href");
  hook(window.HTMLAnchorElement, "href");
  hook(window.HTMLFormElement, "action");
  hook(window.HTMLImageElement, "srcset", pxSrcset);
  hook(window.HTMLSourceElement, "srcset", pxSrcset);

  ["innerHTML", "outerHTML"].forEach(function (k) {
    var d = Object.getOwnPropertyDescriptor(Element.prototype, k);
    if (!d || !d.set) return;
    Object.defineProperty(Element.prototype, k, {
      configurable: true, enumerable: d.enumerable, get: d.get,
      set: function (v) {
        // <style>, <script> 안의 글자는 HTML이 아니므로 건드리지 않음
        var t = this.nodeName;
        d.set.call(this, t === "SCRIPT" || t === "STYLE" ? v : pxHtml(v));
      },
    });
  });
  var _iah = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function (pos, html) { return _iah.call(this, pos, pxHtml(html)); };
  if (window.Range && Range.prototype.createContextualFragment) {
    var _ccf = Range.prototype.createContextualFragment;
    Range.prototype.createContextualFragment = function (h) { return _ccf.call(this, pxHtml(h)); };
  }

  // JavaScript로 넣는 CSS (insertRule, replaceSync, el.style.xxx = "url(...)")
  if (window.CSSStyleSheet) {
    var CSP = CSSStyleSheet.prototype;
    var _ins = CSP.insertRule;
    if (_ins) CSP.insertRule = function (r, i) { return _ins.call(this, pxCss(r), i); };
    ["replace", "replaceSync"].forEach(function (n) {
      var f = CSP[n];
      if (f) CSP[n] = function (t) { return f.call(this, pxCss(t)); };
    });
  }
  if (window.CSSStyleDeclaration) {
    var _setProp = CSSStyleDeclaration.prototype.setProperty;
    CSSStyleDeclaration.prototype.setProperty = function (k, v, pr) {
      return _setProp.call(this, k, pxCss(v), pr);
    };
  }

  // <style> 태그에 글자로 들어가는 CSS (MediaWiki 등). 화면 그리기 전에 고쳐진다.
  var FIX_ATTRS = ["src", "href", "poster", "action"];
  function fixEl(el) {
    if (el.nodeType !== 1 || el.id === "__proxy_bar" || el instanceof SVGElement) return;
    FIX_ATTRS.forEach(function (a) {
      var v = el.getAttribute(a);
      if (v && /^(https?:)?\/\//i.test(v)) { var f = px(v); if (f !== v) _setAttr.call(el, a, f); }
    });
    var ss = el.getAttribute("srcset");
    if (ss && /(https?:)?\/\//i.test(ss)) { var f2 = pxSrcset(ss); if (f2 !== ss) _setAttr.call(el, "srcset", f2); }
  }
  function fixTree(n) {
    if (n.nodeType !== 1) return;
    fixEl(n);
    if (n.querySelectorAll) n.querySelectorAll("[src],[href],[srcset],[poster],[action]").forEach(fixEl);
  }

  function fixStyle(el) {
    if (!el || el.nodeName !== "STYLE") return;
    var t = el.textContent, f = pxCss(t);
    if (f !== t) el.textContent = f;
  }
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      if (m.type === "childList") {
        if (m.target.nodeName === "STYLE") fixStyle(m.target);
        m.addedNodes.forEach(function (n) {
          if (document.readyState !== "loading") fixTree(n);
          if (n.nodeName === "STYLE") fixStyle(n);
          else if (n.querySelectorAll) n.querySelectorAll("style").forEach(fixStyle);
        });
      } else if (m.type === "characterData" && m.target.parentNode) {
        fixStyle(m.target.parentNode);
      } else if (m.type === "attributes") {
        // el.style.backgroundImage = "url(...)" 처럼 바뀐 style 속성
        var v = m.target.getAttribute("style"), f = pxCss(v);
        if (f !== v) _setAttr.call(m.target, "style", f);
      }
    });
  }).observe(document, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["style"],
  });

  // Worker, EventSource
  ["Worker", "SharedWorker", "EventSource"].forEach(function (n) {
    var C = window[n];
    if (!C) return;
    window[n] = function (u, o) { return new C(px(u), o); };
    window[n].prototype = C.prototype;
  });

  // history.pushState / replaceState (주소창 표시가 바뀌는 사이트)
  ["pushState", "replaceState"].forEach(function (n) {
    var f = history[n];
    history[n] = function (s, t, u) {
      if (u != null) {
        try { arguments[2] = px(u); } catch (e) {}
      }
      return f.apply(this, arguments);
    };
  });
})();
