/**
 * Sign-in and Logout screens. Styles at the end of css/motion.css.
 *
 *   ScreenTransition.login()   A fuel nozzle fills the Bishnupriya Fuels logo; when full the
 *                              nozzle lifts away and the next page opens out of the logo.
 *   ScreenTransition.logout()  Old CRT switching off: the page collapses to a line, then a dot,
 *                              and the logo comes up with "Station closed". The next page
 *                              powers back on.
 *
 * Both resolve once the screen is fully covered; callers navigate after that. Loaded in <head>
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
    ? { full: 100, open: 200, loginDone: 300, logoutDone: 250, arrive: 300 }
    : { full: 1800, open: 2000, loginDone: 2300, logoutDone: 1500, arrive: 1100 };

  var arriving = "";
  try {
    var flag = String(sessionStorage.getItem(KEY) || "").split(":");
    sessionStorage.removeItem(KEY);
    if (Date.now() - Number(flag[1]) < MAX_AGE_MS) arriving = flag[0];
  } catch (err) {
    /* storage blocked: no reveal */
  }
  if (arriving === "fill" || arriving === "off") {
    var arriveClass = "screen-arrive--" + arriving;
    root.classList.add(arriveClass);
    setTimeout(function () {
      root.classList.remove(arriveClass);
    }, TIMING.arrive);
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

  /** Mounts the overlay on <html> (Logout transforms <body>, which would trap a fixed child). */
  function run(kind, overlay, doneMs, steps) {
    try {
      sessionStorage.setItem(KEY, kind + ":" + Date.now());
    } catch (err) {
      /* storage blocked: the next page opens without a reveal */
    }
    overlay.setAttribute("aria-hidden", "true");
    root.append(overlay);
    busy = new Promise(function (resolve) {
      // Two frames so the start state is painted before the animation classes apply.
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          overlay.classList.add("is-running");
          (steps || []).forEach(function (step) {
            setTimeout(step[1], step[0]);
          });
          setTimeout(resolve, doneMs);
        });
      });
    });
    return busy;
  }

  function login() {
    if (busy) return busy;
    var overlay = el("div", "screen-fill");
    var liquid = el("div", "fill-liquid");
    for (var i = 0; i < 4; i++) liquid.append(el("span", "fill-bubble"));
    var disc = el("div", "fill-disc");
    disc.append(logo("fill-logo fill-logo--empty"), logo("fill-logo fill-logo--full"), liquid);
    var badge = el("div", "fill-badge");
    badge.append(disc);
    var caption = el("p", "fill-caption", "Fuelling up");
    overlay.append(el("div", "fill-stream"), badge, nozzle(), caption);

    return run("fill", overlay, TIMING.loginDone, [
      [TIMING.full, function () {
        overlay.classList.add("is-full");
        caption.textContent = "Welcome";
      }],
      [TIMING.open, function () {
        overlay.classList.add("is-opening");
      }],
    ]);
  }

  function logout() {
    if (busy) return busy;
    var overlay = el("div", "crt-off");
    var sign = el("div", "crt-off-sign");
    sign.append(
      logo("crt-off-logo"),
      el("p", "crt-off-title", "Station closed"),
      el("p", "crt-off-note", "You have been signed out")
    );
    overlay.append(el("div", "crt-off-beam"), sign);
    // Collapse toward the middle of what is on screen, not the middle of a long page.
    root.style.setProperty("--crt-origin-y", window.scrollY + window.innerHeight / 2 + "px");
    root.classList.add("crt-powering-off");
    return run("off", overlay, TIMING.logoutDone);
  }

  window.ScreenTransition = { login: login, logout: logout };
})();
