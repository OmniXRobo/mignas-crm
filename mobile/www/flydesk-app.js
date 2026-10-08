/*
 * Demo Travel CRM app layer. Injected by the Android and iOS shells into every CRM page, after the
 * Capacitor bridge. It only adds phone behaviour (back button, haptics, status bar colour, touch
 * polish); it never changes what the CRM shows. Safe to run twice.
 */
(function () {
  if (window.__flydeskApp) return;
  window.__flydeskApp = true;
  var C = window.Capacitor;
  if (!C || !C.Plugins) return;
  var P = C.Plugins;

  // ── Touch polish: no grey tap flash, no text callout on controls, instant taps ──
  var css =
    'html{-webkit-tap-highlight-color:transparent;-webkit-text-size-adjust:100%;}' +
    'button,a,[role=button],[role=tab],[role=menuitem],[role=option],nav,header,img,svg,label' +
    '{-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;touch-action:manipulation;}' +
    'input,textarea,[contenteditable=true]{-webkit-user-select:text;user-select:text;}' +
    'body{overscroll-behavior-y:none;}';
  var style = document.createElement('style');
  style.setAttribute('data-flydesk-app', '');
  style.textContent = css;
  (document.head || document.documentElement).appendChild(style);

  // ── Feather-touch haptics: a light tick on taps, a firmer one on long-press ──
  var H = P.Haptics;
  var last = 0;
  var TAPPABLE =
    'button,a[href],[role=button],[role=tab],[role=menuitem],[role=option],[role=switch],' +
    'input[type=checkbox],input[type=radio],select,summary,label[for]';
  function tick(kind) {
    if (!H && !window.FlyDeskNative) return;
    var now = Date.now();
    if (now - last < 70) return;
    last = now;
    try {
      // Android: the system's own key-tap haptic (follows the phone's touch-feedback setting).
      if (window.FlyDeskNative) window.FlyDeskNative.tick(kind === 'long');
      else if (kind === 'long') H.impact({ style: 'MEDIUM' });
      else H.impact({ style: 'LIGHT' });
    } catch (e) {}
  }
  document.addEventListener(
    'click',
    function (e) {
      var t = e.target;
      if (t && t.closest && t.closest(TAPPABLE) && !t.closest('[disabled],[aria-disabled=true]')) tick('tap');
    },
    { capture: true, passive: true },
  );
  document.addEventListener('contextmenu', function () { tick('long'); }, { capture: true, passive: true });

  // ── Back button like WhatsApp: go back inside the app; at the start, send the app to background ──
  if (P.App) {
    P.App.addListener('backButton', function (ev) {
      // Let open dialogs, sheets and menus close first (Radix listens for Escape).
      var open = document.querySelector('[role=dialog][data-state=open],[role=menu][data-state=open],[data-radix-popper-content-wrapper]');
      if (open) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return;
      }
      if (ev && ev.canGoBack && history.length > 1) history.back();
      else P.App.minimizeApp();
    });
  }

  // ── New-chat notifications (ADR 0029): register this phone once signed in; a tap opens the chat ──
  var PN = P.PushNotifications;
  // Android only for now: iOS hands out an APNs token, which needs the Firebase iOS SDK to become
  // an FCM token (see README, "iPhone notifications").
  var pushOn = PN && window.FlyDeskNative && window.FlyDeskNative.pushAvailable();
  if (pushOn) {
    var platform = C.getPlatform ? C.getPlatform() : 'android';
    var token = null;
    var registered = 0; // when the server last took the token
    var trying = false;
    var signedOutPage = /^\/(login|invite|careers|portal|privacy)/;
    var wasSignedOut = signedOutPage.test(location.pathname);
    function sendToken() {
      var out = signedOutPage.test(location.pathname);
      // Coming back from the sign-in page means a new session: hand the token to it.
      if (wasSignedOut && !out) registered = 0;
      wasSignedOut = out;
      if (!token || out || trying || Date.now() - registered < 10 * 60000) return;
      trying = true;
      fetch('/api/v1/push/devices', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: token, platform: platform === 'ios' ? 'ios' : 'android' }),
      })
        .then(function (r) { if (r.status === 204) registered = Date.now(); })
        .catch(function () {})
        .then(function () { trying = false; });
    }
    PN.addListener('registration', function (t) {
      if (t && t.value && t.value !== token) { token = t.value; registered = 0; }
      sendToken();
    });
    PN.addListener('pushNotificationActionPerformed', function (a) {
      var url = a && a.notification && a.notification.data && a.notification.data.url;
      if (typeof url === 'string' && /^\/inbox\?c=[0-9a-f-]{36}$/.test(url)) location.assign(url);
    });
    PN.checkPermissions()
      .then(function (p) { return p.receive === 'prompt' || p.receive === 'prompt-with-rationale' ? PN.requestPermissions() : p; })
      .then(function (p) { if (p.receive === 'granted') PN.register(); })
      .catch(function () {});
    // The CRM signs in without reloading the page, so keep offering the token until it is taken.
    setInterval(sendToken, 5000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) sendToken(); });
  }

  // ── Status bar follows the top of the page (green header, white login, dark mode) ──
  var SB = P.StatusBar;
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
    return parse(getComputedStyle(document.body).backgroundColor) || [255, 255, 255];
  }
  function paint() {
    if ((!SB && !window.FlyDeskNative) || document.hidden) return;
    var rgb = topColour();
    var colour = '#' + hex(rgb[0]) + hex(rgb[1]) + hex(rgb[2]);
    if (colour === current) return;
    current = colour;
    var lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
    try {
      if (window.FlyDeskNative) {
        // Android: the shell paints the bar area itself (Android 15+ ignores bar colours).
        window.FlyDeskNative.setBars(colour, lum >= 0.6);
      } else if (SB) {
        SB.setBackgroundColor({ color: colour });
        // DARK = light icons (for dark bars), LIGHT = dark icons (for light bars).
        SB.setStyle({ style: lum < 0.6 ? 'DARK' : 'LIGHT' });
      }
    } catch (e) {}
  }
  setInterval(paint, 700);
  document.addEventListener('visibilitychange', paint);
  window.addEventListener('load', paint);
  paint();
})();
