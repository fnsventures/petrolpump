/**
 * Clickjacking guard. GitHub Pages cannot send X-Frame-Options or a CSP header, and
 * `frame-ancestors` is ignored in a <meta> CSP, so a framed page escapes or blanks itself.
 * Loaded as the first, blocking <script src> in <head> (CSP `script-src 'self'` blocks the
 * inline version this replaced, so it never ran).
 */
if (window.top !== window.self) {
  try {
    window.top.location = window.location.href;
  } catch (_) {
    /* cross-origin frame */
  }
  document.documentElement.replaceChildren();
}
