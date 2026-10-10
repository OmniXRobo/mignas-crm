/*
 * OmniX Global Ai client app layer. Injected by the Android shell into every portal page. It only
 * adds phone behaviour (back button, haptics, system-bar colour, full-screen live view, touch
 * polish, notification sign-up); it never changes what the portal shows. Safe to run twice.
 */
(function () {
  if (window.__omnixApp) return;
  window.__omnixApp = true;
  var N = window.OmniXNative;
  if (!N) return;
  var C = window.Capacitor;
  var P = (C && C.Plugins) || {};

  // ── Touch polish, and the full-screen live view (see below) ──
  var css =
    'html{-webkit-tap-highlight-color:transparent;-webkit-text-size-adjust:100%;}' +
    'button,a,[role=button],[role=tab],nav,header,img,svg,label' +
    '{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;touch-action:manipulation;}' +
    'input,textarea,[contenteditable=true]{-webkit-user-select:text;user-select:text;}' +
    'body{overscroll-behavior-y:none;}' +
    // Full screen: the live frame covers the whole phone like a cinema player. The MT5 picture
    // fills the screen, the title row floats over it and fades away (a tap brings it back), and
    // the figures under the picture scroll.
    '.omx-full{position:fixed!important;inset:0!important;z-index:2147483000!important;margin:0!important;' +
    'border-radius:0!important;padding:0!important;overflow-y:auto!important;overscroll-behavior:contain;' +
    'animation:none!important;background:#000!important;box-shadow:none!important;}' +
    '.omx-full::before{display:none!important;}' +
    '.omx-full>.px-screen{min-height:100%;border-radius:0!important;gap:.75rem!important;padding:0 0 1rem!important;}' +
    '.omx-full>.px-screen>*:not(.bg-black):not(.px-tape){margin-inline:.75rem;}' +
    '.omx-full>.px-screen>.bg-black{flex:none!important;aspect-ratio:auto!important;height:100dvh!important;' +
    'border:0!important;border-radius:0!important;box-shadow:none!important;}' +
    '.omx-full>.px-screen>.relative.flex.flex-wrap{position:absolute!important;top:0;left:0;right:0;z-index:5;margin:0!important;' +
    'padding:.6rem max(.9rem,env(safe-area-inset-right)) 1.6rem max(.9rem,env(safe-area-inset-left));' +
    'background:linear-gradient(rgba(0,0,0,.78),rgba(0,0,0,0));transition:opacity .35s ease;}' +
    '.omx-full.omx-calm>.px-screen>.relative.flex.flex-wrap{opacity:0;pointer-events:none;}' +
    '.omx-full h3{font-size:1rem!important;}' +
    'html.omx-lock,html.omx-lock body{overflow:hidden!important;background:#000!important;}' +
    // Always-there way out, top corner, clear of the notch.
    '[data-omnix-exit]{position:fixed;z-index:2147483600;top:max(10px,env(safe-area-inset-top));' +
    'right:max(10px,env(safe-area-inset-right));width:44px;height:44px;border-radius:50%;border:1px solid rgba(245,184,46,.7);' +
    'background:rgba(5,7,15,.62);color:#F5B82E;font:600 20px/1 system-ui,sans-serif;display:grid;place-items:center;' +
    'box-shadow:0 0 18px -4px rgba(245,184,46,.8);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);' +
    'transition:opacity .35s ease;padding:0;margin:0;cursor:pointer;}' +
    '[data-omnix-exit].omx-dim{opacity:.35;}';
  var style = document.createElement('style');
  style.setAttribute('data-omnix-app', '');
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  // ── Feather-touch haptics: a light tick on taps, a firmer one on long-press ──
  var last = 0;
  var TAPPABLE =
    'button,a[href],[role=button],[role=tab],[role=menuitem],[role=option],[role=switch],' +
    'input[type=checkbox],input[type=radio],select,summary,label[for]';
  function tick(long) {
    var now = Date.now();
    if (now - last < 70) return;
    last = now;
    try { N.tick(!!long); } catch (e) {}
  }
  document.addEventListener(
    'click',
    function (e) {
      var t = e.target;
      if (t && t.closest && t.closest(TAPPABLE) && !t.closest('[disabled],[aria-disabled=true]')) tick(false);
    },
    { capture: true, passive: true },
  );
  document.addEventListener('contextmenu', function () { tick(true); }, { capture: true, passive: true });

  // ── Full screen ──
  // Android's web view can't put one part of a page in full screen by itself, so the portal's
  // "Full screen" button is answered here: the element is laid over the whole phone, the system
  // bars hide, the phone turns sideways and the screen stays on. The portal sees the usual
  // document.fullscreenElement and fullscreenchange, so its own button label follows.
  var fullEl = null;
  var calmTimer = 0;
  function calmSoon() {
    if (!fullEl) return;
    fullEl.classList.remove('omx-calm');
    if (exitBtn) exitBtn.classList.remove('omx-dim');
    clearTimeout(calmTimer);
    calmTimer = setTimeout(function () {
      if (fullEl) fullEl.classList.add('omx-calm');
      if (exitBtn) exitBtn.classList.add('omx-dim');
    }, 3000);
  }
  document.addEventListener('pointerdown', function (e) { if (fullEl && fullEl.contains(e.target)) calmSoon(); }, true);
  // The portal's pages glide in with an animation that leaves a transform and filter on the
  // sections, and the header and tab bar float on their own layers. Either would trap the frame
  // inside its section, so while full screen lasts every ancestor is flattened and everything
  // beside it hidden; all of it is put back exactly on the way out.
  var FLAT = ['transform', 'filter', 'backdrop-filter', '-webkit-backdrop-filter', 'perspective', 'contain',
    'will-change', 'animation', 'container-type', 'content-visibility', 'translate', 'scale', 'rotate'];
  var FLAT_TO = { 'will-change': 'auto', 'container-type': 'normal', 'content-visibility': 'visible' };
  var saved = [];
  function keep(node, prop, value) {
    saved.push([node, prop, node.style.getPropertyValue(prop), node.style.getPropertyPriority(prop)]);
    node.style.setProperty(prop, value, 'important');
  }
  function clearPath(el) {
    for (var node = el.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      FLAT.forEach(function (prop) { keep(node, prop, FLAT_TO[prop] || 'none'); });
    }
    for (var child = el; child && child.parentElement; child = child.parentElement) {
      var kids = child.parentElement.children;
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (k !== child && k !== exitBtn && k.tagName !== 'SCRIPT' && k.tagName !== 'STYLE') keep(k, 'visibility', 'hidden');
      }
    }
  }
  function restorePath() {
    for (var i = saved.length - 1; i >= 0; i--) {
      var s = saved[i];
      if (s[2]) s[0].style.setProperty(s[1], s[2], s[3]);
      else s[0].style.removeProperty(s[1]);
    }
    saved = [];
  }
  var exitBtn = null;
  function showExit(on) {
    if (on && !exitBtn) {
      exitBtn = document.createElement('button');
      exitBtn.type = 'button';
      exitBtn.setAttribute('data-omnix-exit', '');
      exitBtn.setAttribute('aria-label', document.documentElement.lang === 'ar' ? 'إغلاق ملء الشاشة' : 'Exit full screen');
      exitBtn.textContent = '\u2715';
      exitBtn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); setFull(null); });
      document.body.appendChild(exitBtn);
    } else if (!on && exitBtn) {
      exitBtn.remove();
      exitBtn = null;
    }
  }
  function setFull(el) {
    if (fullEl === el) return Promise.resolve();
    var was = fullEl;
    if (fullEl) fullEl.classList.remove('omx-full', 'omx-calm');
    restorePath();
    clearTimeout(calmTimer);
    fullEl = el;
    showExit(!!el);
    if (el) {
      clearPath(el);
      el.classList.add('omx-full');
      el.scrollTop = 0;
      calmSoon();
    }
    document.documentElement.classList.toggle('omx-lock', !!el);
    try { N.fullScreen(!!el); } catch (e) {}
    if (!el) current = ''; // repaint the system bars on the way out
    // Back upright, land on the live screen again rather than wherever the page was left.
    if (!el && was && document.contains(was)) {
      setTimeout(function () { try { was.scrollIntoView({ block: 'start' }); } catch (e) {} }, 450);
    }
    document.dispatchEvent(new Event('fullscreenchange'));
    return Promise.resolve();
  }
  try {
    Object.defineProperty(Document.prototype, 'fullscreenElement', {
      configurable: true,
      get: function () { return fullEl; },
    });
    Object.defineProperty(Document.prototype, 'fullscreenEnabled', {
      configurable: true,
      get: function () { return true; },
    });
    Element.prototype.requestFullscreen = function () { return setFull(this); };
    Document.prototype.exitFullscreen = function () { return setFull(null); };
  } catch (e) {}
  // A page change while in full screen (the frame is gone) leaves full screen too.
  setInterval(function () { if (fullEl && !document.contains(fullEl)) setFull(null); }, 1000);

  // ── Back button: leave full screen, close the menu, go back; at the start, go to background ──
  if (P.App) {
    P.App.addListener('backButton', function (ev) {
      if (fullEl) { setFull(null); return; }
      var dialog = document.querySelector('[role=dialog][aria-modal=true],[role=dialog][data-state=open]');
      if (dialog) {
        var close = dialog.querySelector('button[aria-label]');
        if (close) close.click();
        else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return;
      }
      if (ev && ev.canGoBack && history.length > 1) history.back();
      else P.App.minimizeApp();
    });
  }

  // ── Notifications: once the client is signed in, ask (once) and start watching ──
  var signedOut = /^\/(login|signup)(\/|$)/;
  var told = false;
  function signIn() {
    if (told || signedOut.test(location.pathname)) return;
    told = true;
    try { N.signedIn(); } catch (e) {}
  }
  setTimeout(signIn, 2500);
  setInterval(signIn, 4000);

  // ── System bars follow the top of the page (dark portal, light mode) ──
  var current = '';
  function parse(c) {
    var m = c && c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    var p = m[1].split(',').map(function (x) { return parseFloat(x); });
    if (p.length === 4 && p[3] < 0.5) return null;
    return p;
  }
  function hex(n) { var h = Math.round(n).toString(16); return h.length < 2 ? '0' + h : h; }
  function topColour() {
    var el = document.elementFromPoint(Math.max(1, window.innerWidth / 2), 2);
    while (el) {
      var rgb = parse(getComputedStyle(el).backgroundColor);
      if (rgb) return rgb;
      el = el.parentElement;
    }
    return parse(getComputedStyle(document.body).backgroundColor) || [5, 7, 15];
  }
  function paint() {
    if (document.hidden || fullEl) return;
    var rgb = topColour();
    var colour = '#' + hex(rgb[0]) + hex(rgb[1]) + hex(rgb[2]);
    if (colour === current) return;
    current = colour;
    var lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
    try { N.setBars(colour, lum >= 0.6); } catch (e) {}
  }
  setInterval(paint, 700);
  document.addEventListener('visibilitychange', paint);
  window.addEventListener('load', paint);
  paint();
})();
