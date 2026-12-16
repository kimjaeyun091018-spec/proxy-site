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
    if (URL_ATTRS[String(name).toLowerCase()] && !(this instanceof SVGElement)) value = px(value);
    return _setAttr.call(this, name, value);
  };

  function hook(Cls, prop) {
    if (!Cls) return;
    var d = Object.getOwnPropertyDescriptor(Cls.prototype, prop);
    if (!d || !d.set) return;
    Object.defineProperty(Cls.prototype, prop, {
      configurable: true,
      enumerable: d.enumerable,
      get: d.get,
      set: function (v) { d.set.call(this, px(v)); },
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
