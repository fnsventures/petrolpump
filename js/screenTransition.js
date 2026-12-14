/**
 * Sign-in and Logout screens. Styles at the end of css/motion.css.
 *
 *   ScreenTransition.login()   A fuel nozzle fills the Bishnupriya Fuels logo as sign-in
 *                              progresses; when full the nozzle lifts away. The next page
 *                              takes over the same full logo (instead of its boot spinner),
 *                              holds it until the page has loaded, then opens out of it.
 *                              Returns a controller (see login()).
 *   ScreenTransition.logout()  Old CRT switching off, once: the page collapses to a line, then
 *                              a dot, and the logo comes up with "Station closed" on the dark
 *                              screen. The sign-in page then fades in out of that dark screen.
 *
 * Both settle once the screen is fully covered; callers navigate after that. Loaded in <head>
 * right after js/theme.js so an arriving page is covered before first paint (one-shot flag in
 * sessionStorage, ignored after 8s so a stale flag never replays).
 */
(function () {
  var KEY = "bpf.screen";
  var MAX_AGE_MS = 8000;
  var LOGO_WEBP = "assets/logo-print.webp"; // bishnupriya-fuels-logo.png at 384px, precached
  var LOGO_PNG = "assets/bishnupriya-fuels-logo.png";
  var root = document.documentElement;
  var reduce = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  /** Milliseconds; must match the animation delays in css/motion.css. */
  var TIMING = reduce
    ? { handoff: 150, logoutDone: 250, arrive: 300, holdMax: 15000 }
    : { handoff: 550, logoutDone: 1700, arrive: 900, holdMax: 15000 };

  /**
   * Sign-in fill, driven by real progress. The fuel creeps toward a ceiling for the current
   * step (signing in, then loading the account), so a slow network fills slowly and never
   * looks finished early; it tops up to full only when the caller calls finish().
   * A tank never fills faster than FILL_MIN_MS, so a fast network still sees the full pour.
   */
  var FILL = reduce
    ? { pourAt: 0, minMs: 400, topUpMs: 200, creepMs: 600, slowMs: 5000 }
    : { pourAt: 500, minMs: 2000, topUpMs: 650, creepMs: 1500, slowMs: 5000 };
  var STEPS = {
    auth: { ceiling: 0.45, caption: "Signing in" },
    account: { ceiling: 0.88, caption: "Loading your station" },
  };

  var arriving = "";
  try {
    var flag = String(sessionStorage.getItem(KEY) || "").split(":");
    sessionStorage.removeItem(KEY);
    if (Date.now() - Number(flag[1]) < MAX_AGE_MS) arriving = flag[0];
  } catch (err) {
    /* storage blocked: no reveal */
  }
  if (arriving === "off") {
    root.classList.add("screen-arrive--off");
    setTimeout(function () {
      root.classList.remove("screen-arrive--off");
    }, TIMING.arrive);
  }
  if (arriving === "fill") holdFullLogo();

  /**
   * After sign-in: paint the full logo before first paint and keep it in place of the
   * app-booting spinner (js/roleBootstrap.js, AppLoader in js/utils.js) until the page has
   * loaded, then open the page out of the logo. Capped by TIMING.holdMax like the spinner.
   */
  function holdFullLogo() {
    root.classList.add("screen-arrive--fill");
    var opened = false;
    var observer = null;
    var cap = 0;
    function open() {
      if (opened) return;
      opened = true;
      if (observer) observer.disconnect();
      clearTimeout(cap);
      document.removeEventListener("DOMContentLoaded", check);
      root.classList.add("screen-arrive--open");
      setTimeout(function () {
        root.classList.remove("screen-arrive--fill", "screen-arrive--open");
      }, TIMING.arrive);
    }
    function check() {
      if (document.readyState !== "loading" && !root.classList.contains("app-booting")) open();
    }
    if (window.MutationObserver) {
      observer = new MutationObserver(check);
      observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    }
    document.addEventListener("DOMContentLoaded", check);
    cap = setTimeout(open, TIMING.holdMax);
  }

  // Warm the logo while the password is typed so it is decoded before the fill starts.
  if (/login\.html$/.test(location.pathname)) new Image().src = LOGO_WEBP;

  function el(tag, className, text) {
    var node = document.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function logo(className) {
    var pic = document.createElement("picture");
    var src = document.createElement("source");
    src.srcset = LOGO_WEBP;
    src.type = "image/webp";
    var img = document.createElement("img");
    img.src = LOGO_PNG;
    img.alt = "";
    img.width = img.height = 384;
    img.decoding = "sync";
    img.className = className;
    pic.append(src, img);
    return pic;
  }

  var SVG_NS = "http://www.w3.org/2000/svg";

  function svg(tag, attrs, parent) {
    var node = document.createElementNS(SVG_NS, tag);
    for (var k in attrs) node.setAttribute(k, attrs[k]);
    parent.append(node);
    return node;
  }

  /** Fuel nozzle on its hose, 220x200. Spout tip at (52, 156); css/motion.css aligns it. */
  function nozzle() {
    var box = el("div", "fill-nozzle");
    var s = svg("svg", { viewBox: "0 0 220 200", focusable: "false" }, box);
    var grad = svg("linearGradient", { id: "nz-steel", x2: "0", y2: "1" }, svg("defs", {}, s));
    svg("stop", { offset: "0", class: "nz-stop-a" }, grad);
    svg("stop", { offset: "1", class: "nz-stop-b" }, grad);
    var hose = "M300 -80 C250 -10 240 40 194 58";
    svg("path", { class: "nz-hose", d: hose }, s);
    svg("path", { class: "nz-hose-shine", d: hose, transform: "translate(-3 -3)" }, s);
    // stroke as an attribute: url(#id) inside an external stylesheet resolves against the CSS file.
    svg("path", { class: "nz-spout", stroke: "url(#nz-steel)", d: "M104 56 L76 69 Q58 78 56 100 L52 152" }, s);
    svg("rect", { class: "nz-collar", x: "94", y: "46", width: "16", height: "22", rx: "3" }, s);
    svg("path", { class: "nz-guard", d: "M112 72 Q112 110 150 108 L180 104" }, s);
    svg("path", { class: "nz-trigger", d: "M124 74 Q130 92 154 96" }, s);
    svg("path", { class: "nz-body", d: "M104 46 Q104 38 114 38 L186 36 Q200 36 200 50 L200 66 Q200 78 188 78 L118 78 Q104 78 104 66 Z" }, s);
    svg("rect", { class: "nz-grip", x: "150", y: "33", width: "52", height: "47", rx: "12" }, s);
    for (var x = 162; x <= 192; x += 10) {
      svg("line", { class: "nz-grip-rib", x1: x, y1: "42", x2: x, y2: "71" }, s);
    }
    return box;
  }

  var busy = null;

  /** Tells the next page to play its reveal (read at the top of this file). */
  function flagArrival(kind) {
    try {
      sessionStorage.setItem(KEY, kind + ":" + Date.now());
    } catch (err) {
      /* storage blocked: the next page opens without a reveal */
    }
  }

  /** Mounts the overlay on <html> (Logout transforms <body>, which would trap a fixed child). */
  function mount(overlay, onStart) {
    overlay.setAttribute("aria-hidden", "true");
    root.append(overlay);
    // Two frames so the start state is painted before the animation classes apply.
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        overlay.classList.add("is-running");
        onStart();
      });
    });
  }

  function run(kind, overlay, doneMs) {
    busy = new Promise(function (resolve) {
      mount(overlay, function () {
        setTimeout(function () {
          flagArrival(kind);
          resolve();
        }, doneMs);
      });
    });
    return busy;
  }

  var idle = {
    step: function () {},
    finish: function () {
      return Promise.resolve();
    },
    cancel: function () {
      return Promise.resolve();
    },
  };

  /**
   * Starts the fill when Sign in is pressed. Returns:
   *   step("account")  the password was accepted; the account is loading
   *   finish()         everything is ready: top up to full; resolves when it is time to navigate
   *   cancel()         sign-in failed: drain and fade back to the form; resolves when gone
   */
  function login() {
    if (busy) return idle;
    busy = true;
    var overlay = el("div", "screen-fill");
    var liquid = el("div", "fill-liquid");
    for (var i = 0; i < 4; i++) liquid.append(el("span", "fill-bubble"));
    var disc = el("div", "fill-disc");
    disc.append(logo("fill-logo fill-logo--empty"), logo("fill-logo fill-logo--full"), liquid);
    var badge = el("div", "fill-badge");
    badge.append(disc);
    var caption = el("p", "fill-caption", STEPS.auth.caption);
    var value = el("span", "fill-meter-value", "0");
    var meter = el("p", "fill-meter");
    meter.append(value, el("span", "fill-meter-unit", "%"));
    var status = el("div", "fill-status");
    status.append(caption, meter);
    overlay.append(el("div", "fill-stream"), badge, nozzle(), status);

    var startedAt = 0;
    var lastAt = 0;
    var level = 0;
    var shown = -1;
    var step = STEPS.auth;
    var stepFrom = 0;
    var stepAt = 0;
    var finishing = null;
    var ended = false;
    var slow = false;
    var frame = 0;

    function setLevel(next) {
      level = next;
      overlay.style.setProperty("--level", next.toFixed(4));
      var pct = Math.floor(next * 100);
      if (pct !== shown) {
        shown = pct;
        value.textContent = String(pct);
      }
    }

    function tick(now) {
      if (ended) return;
      var dt = Math.min(now - lastAt, 64);
      lastAt = now;
      var pouring = now - startedAt - FILL.pourAt;
      if (pouring > 0) {
        var target = finishing
          ? 1
          : stepFrom + (step.ceiling - stepFrom) * (1 - Math.exp(-(now - stepAt) / FILL.creepMs));
        // Never ahead of the minimum pour, and the top-up still flows rather than jumps.
        var cap = Math.min(pouring / FILL.minMs, level + dt / FILL.topUpMs);
        var next = Math.min(target, cap);
        if (next > level) setLevel(next);
      }
      if (!finishing && !slow && now - startedAt > FILL.slowMs) {
        slow = true;
        overlay.classList.add("is-slow");
        caption.textContent = "Slow network · please wait";
      }
      if (finishing && level >= 0.999) {
        ended = true;
        setLevel(1);
        overlay.classList.add("is-full");
        caption.textContent = "Welcome";
        // Navigate on the full logo; the next page shows the same logo until it has loaded.
        setTimeout(function () {
          flagArrival("fill");
          finishing.resolve();
        }, TIMING.handoff);
        return;
      }
      frame = requestAnimationFrame(tick);
    }

    setLevel(0);
    mount(overlay, function () {
      startedAt = lastAt = stepAt = performance.now();
      frame = requestAnimationFrame(tick);
    });

    return {
      step: function (name) {
        var next = STEPS[name];
        if (!next || finishing || ended) return;
        step = next;
        stepFrom = level;
        stepAt = performance.now();
        if (!slow) caption.textContent = next.caption;
      },
      finish: function () {
        if (finishing) return finishing.promise;
        var done;
        var promise = new Promise(function (resolve) {
          done = resolve;
        });
        finishing = { promise: promise, resolve: done };
        overlay.classList.remove("is-slow");
        caption.textContent = "Almost there";
        return promise;
      },
      cancel: function () {
        if (ended) return Promise.resolve();
        ended = true;
        cancelAnimationFrame(frame);
        overlay.classList.add("is-cancelled");
        return new Promise(function (resolve) {
          setTimeout(function () {
            overlay.remove();
            busy = null;
            resolve();
          }, reduce ? 150 : 420);
        });
      },
    };
  }

  function logout() {
    if (busy) return busy;
    var overlay = el("div", "crt-off");
    var sign = el("div", "crt-off-sign");
    sign.append(
      logo("crt-off-logo"),
      el("p", "crt-off-title", "Station closed"),
      el("p", "crt-off-note", "You have signed out securely")
    );
    var progress = el("div", "crt-off-progress");
    progress.append(el("span", "crt-off-progress-bar"));
    overlay.append(sign, progress);
    // Collapse toward the middle of what is on screen, not the middle of a long page.
    root.style.setProperty("--crt-origin-y", window.scrollY + window.innerHeight / 2 + "px");
    root.classList.add("crt-powering-off");
    return run("off", overlay, TIMING.logoutDone);
  }

  // Back to this page from the bfcache: drop a finished overlay so the page is usable again.
  window.addEventListener("pageshow", function (event) {
    if (!event.persisted) return;
    var stale = root.querySelectorAll(".screen-fill, .crt-off");
    for (var i = 0; i < stale.length; i++) stale[i].remove();
    root.classList.remove("crt-powering-off");
    busy = null;
  });

  window.ScreenTransition = { login: login, logout: logout };
})();
