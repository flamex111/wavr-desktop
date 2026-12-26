/**
 * The page script injected into the hidden Spotify Web Player window
 * (spotifyPlayMirror.ts), adapted from the Android app's
 * `app/src/main/assets/playcount/page.js` (branch wavr-1.11.69).
 *
 * Mechanism adapted from Spotishit (obeliskbots/spotishit, AGPL-3.0, used
 * with the author's permission via Krishna; behaviour ported, credit in
 * NOTICE.md at the desktop-electron root).
 *
 * Runs in the hidden open.spotify.com page. It:
 *  - keeps page media muted at inaudible volume (0.001) so it never takes
 *    audio focus from wavr (the host also mutes the whole webContents);
 *  - intercepts the track-playback device registration to report the page's
 *    device id once Spotify accepts it, and names the device as the web
 *    player the host supplies;
 *  - reports page player state (uri/paused/position/ad) to the host;
 *  - runs pause/resume/seek/lowQuality on the page player on host command.
 * Host -> page: window.__wavrPlayCount.run({cmd, ...})
 * Page -> host: JSON via window.WavrPlayCount.postMessage when present,
 *   otherwise a `__WAVR_PLAY_COUNT__`-prefixed console message (Electron).
 *   {t:"ready", devices} | {t:"device", id} | {t:"state", ...}
 *   | {t:"drm", ok, error} | {t:"log", m} | {t:"error", m}
 *
 * Electron differences from Android: there is no document-start injection,
 * so the host injects on did-navigate and again on dom-ready (the script
 * is idempotent). The registration intercept can therefore miss a very
 * early registration; the ConnectDevicesAPI poll in the script still
 * reports the local device id, which is the fallback Android also relies
 * on. Muting does not depend on this script: the host mutes the window.
 */

export const PLAY_COUNT_CONSOLE_PREFIX = '__WAVR_PLAY_COUNT__';

/** The adapted page script, with the device name and short-ads flag baked in. */
export function spotifyPlayMirrorPageScript(deviceName: string, shortAds: boolean): string {
  return PAGE_SCRIPT.replace('__DEVICE_NAME_JSON__', JSON.stringify(deviceName)).replace(
    '__SHORT_ADS_JSON__',
    JSON.stringify(shortAds),
  );
}

const PAGE_SCRIPT = String.raw`
(function () {
  if (window.__wavrPlayCount) return;
  var DEVICE_NAME = __DEVICE_NAME_JSON__;
  var INAUDIBLE = 0.001;
  var shortAds = __SHORT_ADS_JSON__;
  var AD_RATE = 16;
  var seenMedia = [];
  var adNow = false;

  function post(m) {
    var text = JSON.stringify(m);
    try {
      var c = window.WavrPlayCount;
      if (c && typeof c.postMessage === "function") { c.postMessage(text); return; }
    } catch (e) {}
    // Electron host bridge: the hidden window has no preload of its own, so
    // reports go out as prefixed console messages the main process filters
    // (spotifyPlayMirror.ts). Nothing else in the page prints this prefix.
    try { console.info("__WAVR_PLAY_COUNT__" + text); } catch (e) {}
  }
  function log(s) { post({ t: "log", m: String(s).slice(0, 300) }); }

  // Widevine probe, first thing: Spotify only plays protected content,
  // and stock Electron has no Widevine CDM, so without this the host
  // retries starts forever against a page that can never play. Report
  // the verdict either way; the host fails fast (with the reason in its
  // status/Copy log) when there is no CDM. A refusal is retried a few
  // times first: the CDM can still be registering when the host injects
  // at did-navigate, and one early refusal used to read as "no DRM" for
  // the rest of the session.
  var probeInFlight = false;
  function probeDrm() {
    if (probeInFlight) return;
    if (!navigator.requestMediaKeySystemAccess) {
      post({ t: "drm", ok: false, error: "EME (requestMediaKeySystemAccess) unavailable" });
      return;
    }
    probeInFlight = true;
    var probeTries = 0;
    var configs = [
      {
        initDataTypes: ["cenc"],
        audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
        distinctiveIdentifier: "optional",
        persistentState: "optional",
        sessionTypes: ["temporary"]
      },
      { initDataTypes: ["cenc"], sessionTypes: ["temporary"] }
    ];
    var attempt = function (i) {
      // A hung EME promise must not leave the host at "drm unknown"
      // forever: each attempt times out and counts as a refusal.
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        refuse(new Error("EME probe timed out"));
      }, 3000);
      var refuse = function (e) {
        clearTimeout(timer);
        if (i + 1 < configs.length) { attempt(i + 1); return; }
        probeTries++;
        if (probeTries < 3) {
          log("Widevine probe refused (try " + probeTries + "), retrying: " + String((e && e.name) || e || "refused"));
          setTimeout(function () { attempt(0); }, 2000);
        } else {
          probeInFlight = false;
          post({ t: "drm", ok: false, error: String((e && (e.name || e.message)) || e || "refused") + " after " + probeTries + " probes" });
        }
      };
      navigator.requestMediaKeySystemAccess("com.widevine.alpha", [configs[i]])
        .then(function () {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          probeInFlight = false;
          post({ t: "drm", ok: true });
        })
        .catch(function (e) {
          if (settled) return;
          settled = true;
          refuse(e);
        });
    };
    attempt(0);
  }
  probeDrm();

  // Page is never on screen; tell it it is visible so timers/media are not
  // throttled like a background tab.
  try {
    Object.defineProperty(Document.prototype, "hidden", { configurable: true, get: function () { return false; } });
    Object.defineProperty(Document.prototype, "visibilityState", { configurable: true, get: function () { return "visible"; } });
    if (typeof Document.prototype.hasFocus === "function") {
      Document.prototype.hasFocus = function () { return true; };
    }
    // Capture on window AND document: Spotify's own listeners may have
    // registered before this inject (no document-start in Electron),
    // and window-level pagehide/freeze never reach a document listener.
    // Blur/focusout are deliberately not swallowed.
    var swallowVisibility = function (e) { e.stopImmediatePropagation(); };
    ["visibilitychange", "pagehide", "freeze"].forEach(function (type) {
      window.addEventListener(type, swallowVisibility, true);
      document.addEventListener(type, swallowVisibility, true);
    });
  } catch (e) {}

  // Inaudible media guard.
  try {
    var proto = HTMLMediaElement.prototype;
    var volume = Object.getOwnPropertyDescriptor(proto, "volume");
    var muted = Object.getOwnPropertyDescriptor(proto, "muted");
    var play = proto.play;
    var quiet = function (el) {
      try {
        if (!muted.get.call(el)) muted.set.call(el, true);
        // Exactly INAUDIBLE, raised from 0 too: a real volume of 0 is
        // what the page then reports, and the asked read-back below is
        // what Spotify is meant to see instead.
        if (volume.get.call(el) !== INAUDIBLE) volume.set.call(el, INAUDIBLE);
      } catch (e) {}
    };
    var fastIfAd = function (el) {
      try {
        if (shortAds && adNow && el && el.playbackRate !== AD_RATE) { el.__wRate = true; el.playbackRate = AD_RATE; }
      } catch (e) {}
    };
    Object.defineProperty(proto, "volume", {
      configurable: true,
      get: function () { return typeof this.__wAsked === "number" ? this.__wAsked : volume.get.call(this); },
      set: function (v) { this.__wAsked = Number(v); volume.set.call(this, INAUDIBLE); }
    });
    Object.defineProperty(proto, "muted", {
      configurable: true,
      get: function () { return !!this.__wMuted; },
      set: function (v) { this.__wMuted = !!v; quiet(this); }
    });
    proto.play = function () {
      quiet(this);
      if (seenMedia.indexOf(this) < 0) { seenMedia.push(this); if (seenMedia.length > 8) seenMedia.shift(); }
      fastIfAd(this);
      return play.apply(this, arguments);
    };
    document.addEventListener("playing", function (e) { if (e.target instanceof HTMLMediaElement) { quiet(e.target); fastIfAd(e.target); } }, true);
    document.addEventListener("volumechange", function (e) { if (e.target instanceof HTMLMediaElement) quiet(e.target); }, true);
    document.addEventListener("timeupdate", function (e) { if (adNow && e.target instanceof HTMLMediaElement) fastIfAd(e.target); }, true);
    // Periodic re-assert (host heartbeat interval): a new element or an
    // unmute between events must not stay audible/reporting muted.
    window.__wavrQuietMedia = function () {
      seenMedia.concat(Array.prototype.slice.call(document.querySelectorAll("audio,video"))).forEach(quiet);
    };
    window.__wavrRefreshRates = function () {
      seenMedia.concat(Array.prototype.slice.call(document.querySelectorAll("audio,video"))).forEach(function (el) {
        try {
          if (shortAds && adNow) fastIfAd(el);
          else if (el.__wRate) { el.__wRate = false; el.playbackRate = 1; }
        } catch (e) {}
      });
    };
  } catch (e) { log("media guard not installed: " + e); }

  // Device registration intercept: report id only after Spotify accepts it.
  var deviceId = "";
  var registering = "";
  function reportDevice(id) {
    if (!id || id === deviceId) return;
    deviceId = id;
    post({ t: "device", id: id, name: DEVICE_NAME });
  }
  function rename(url, body) {
    if (typeof body !== "string" || body.charAt(0) !== "{") return body;
    var path = String(url).split("?")[0];
    if (!/\/track-playback\/v1\/devices$/.test(path)) return body;
    try {
      var json = JSON.parse(body);
      var device = json && json.device;
      if (!device) return body;
      if (device.device_id) registering = device.device_id;
      var changed = false;
      if (typeof device.name === "string" && device.name !== DEVICE_NAME) {
        device.name = DEVICE_NAME;
        changed = true;
      }
      // Registered without volume control (Spotishit's registration): the
      // page is muted, and a Spotify app on the same phone showing this
      // device as playing would otherwise take the phone's volume keys
      // for a volume nobody hears.
      var caps = device.capabilities;
      if (caps && typeof caps === "object" && caps.change_volume !== false) {
        caps.change_volume = false;
        changed = true;
      }
      // Diagnostic only: what Spotify's own page classified this
      // device as, after the desktop UA + client hints the host
      // sets. The type is logged, not forced - if this still reads
      // smartphone with the metadata applied, that log line is the
      // evidence for the next step, and forcing an uninspected
      // payload field could break registration outright.
      log("registering device: name=" + device.name +
        " type=" + (device.device_type || device.type || "?"));
      if (changed) return JSON.stringify(json);
    } catch (e) {}
    return body;
  }
  // Spotishit withoutAds: rewrite track-playback state_machine transitions
  // so song -> ad -> song becomes song -> song directly (adapted from Revera/Spotishit).
  var AD_HINT = /"AD"|spotify:ad:|"is_advertisement"\s*:\s*"?true|"ad_id"\s*:\s*"[^"]/;
  var isAdTrack = function (track) {
    if (!track || typeof track !== "object") return false;
    if (track.content_type === "AD") return true;
    var meta = track.metadata;
    if (!meta || typeof meta !== "object") return false;
    if (String(meta.is_advertisement).toLowerCase() === "true") return true;
    if (typeof meta.uri === "string" && meta.uri.indexOf("spotify:ad:") === 0) return true;
    return typeof meta.ad_id === "string" && meta.ad_id.trim() !== "";
  };
  var withoutAds = function (text) {
    if (!shortAds || typeof text !== "string" || text.indexOf('"state_machine"') < 0 || !AD_HINT.test(text)) return text;
    try {
      var root = JSON.parse(text);
      var machine = root && root.state_machine;
      var tracks = machine && machine.tracks;
      var states = machine && machine.states;
      if (!Array.isArray(tracks) || !Array.isArray(states)) return text;
      var num = function (v) { var n = typeof v === "number" ? v : parseInt(v, 10); return isNaN(n) ? null : n; };
      var isAdState = function (i) {
        var st = i === null ? null : states[i];
        var t = st && num(st.track);
        return t !== null && t !== undefined && isAdTrack(tracks[t]);
      };
      var changed = 0;
      for (var i = 0; i < states.length; i++) {
        var st = states[i];
        if (!st || typeof st !== "object" || isAdState(i)) continue;
        var ways = st.transitions;
        if (!ways || !ways.advance || !ways.skip_next) continue;
        var adv = num(ways.advance.state_index);
        var skip = num(ways.skip_next.state_index);
        if (adv === null || skip === null || !isAdState(adv) || isAdState(skip)) continue;
        ways.advance = ways.skip_next;
        changed++;
      }
      if (!changed) return text;
      log("advertisement item left out of the player's queue (" + changed + ")");
      return JSON.stringify(root);
    } catch (e) {
      return text;
    }
  };
  var replyWithoutAds = function (result) {
    return result.then(function (response) {
      if (!shortAds || !response || !response.ok) return response;
      return response.clone().text().then(function (text) {
        var changed = withoutAds(text);
        if (changed === text) return response;
        var headers = new Headers();
        response.headers.forEach(function (value, name) {
          var key = name.toLowerCase();
          if (key !== "content-length" && key !== "content-encoding") headers.append(name, value);
        });
        return new Response(changed, { status: response.status, statusText: response.statusText, headers: headers });
      }).catch(function () { return response; });
    });
  };
  // Disable Web Player service worker so it doesn't cache ~260 unnecessary files.
  try {
    if (navigator.serviceWorker) {
      navigator.serviceWorker.getRegistrations().then(function (list) {
        list.forEach(function (r) { r.unregister(); });
      }).catch(function () {});
      if (window.caches) {
        caches.keys().then(function (names) { names.forEach(function (n) { caches.delete(n); }); }).catch(function () {});
      }
      delete Navigator.prototype.serviceWorker;
    }
  } catch (e) { log("service worker kept: " + e); }
  try {
    var ownFetch = window.fetch;
    window.fetch = function (input, init) {
      var registration = false;
      var url = "";
      try {
        url = typeof input === "string" ? input : (input && input.url) || "";
        var method = (init && init.method) || (input && input.method) || "GET";
        if (init && String(method).toUpperCase() === "POST" && init.body) {
          registering = "";
          var changed = rename(url, init.body);
          registration = registering !== "";
          if (changed !== init.body) init = Object.assign({}, init, { body: changed });
        }
      } catch (e) {}
      var result = ownFetch.call(this, input, init);
      if (/\/track-playback\//.test(String(url))) result = replyWithoutAds(result);
      if (registration) {
        var id = registering;
        result.then(function (r) { if (r && r.ok) reportDevice(id); }).catch(function () {});
      }
      return result;
    };
  } catch (e) { log("fetch wrapper not installed: " + e); }

  // Spotishit: observe dealer WebSocket Connect commands without modifying them.
  try {
    var OwnSocket = window.WebSocket;
    var Watched = function (url, protocols) {
      var socket = protocols === undefined ? new OwnSocket(url) : new OwnSocket(url, protocols);
      if (/dealer/.test(String(url))) {
        socket.addEventListener("message", function (event) {
          var text = event.data;
          if (typeof text === "string" && (text.indexOf("hm://connect-state/v1/player/command") >= 0 ||
              text.indexOf("hm://track-playback/v1/command") >= 0)) {
            post({ t: "command", text: text });
          }
        });
      }
      return socket;
    };
    Watched.prototype = OwnSocket.prototype;
    ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (k) { Watched[k] = OwnSocket[k]; });
    window.WebSocket = Watched;
  } catch (e) { log("socket observer not installed: " + e); }

  // Page player services: prefer direct registry capture (UI-less), fallback to React tree walk.
  var services = null;
  function findRegistry() {
    var root = document.getElementById("main") || document.body;
    if (!root) return null;
    var nodes = [root].concat(Array.prototype.slice.call(root.querySelectorAll("*"), 0, 400));
    for (var i = 0; i < nodes.length; i++) {
      var key = Object.keys(nodes[i]).find(function (k) { return k.indexOf("__reactContainer$") === 0; });
      if (!key) continue;
      var stack = [nodes[i][key]], steps = 0;
      while (stack.length && steps++ < 20000) {
        var fiber = stack.pop();
        var value = fiber && fiber.memoizedProps && fiber.memoizedProps.value;
        if (value && typeof value === "object" && typeof value.getRegistry === "function") return value.getRegistry();
        if (fiber && fiber.sibling) stack.push(fiber.sibling);
        if (fiber && fiber.child) stack.push(fiber.child);
      }
    }
    return null;
  }
  function resolve() {
    if (directPlayerReady()) {
      return {
        player: directService("PlayerAPI"),
        devices: directService("ConnectDevicesAPI"),
        sdk: directService("PlayerSDK")
      };
    }
    var registry = findRegistry();
    if (!registry || !registry._map) return null;
    var keys = {};
    registry._map.forEach(function (_, key) { if (key && key.description) keys[key.description] = key; });
    var get = function (name) { try { return keys[name] ? registry.resolve(keys[name]) : null; } catch (e) { return null; } };
    var player = get("PlayerAPI");
    if (!player || typeof player.getState !== "function") return null;
    return { player: player, devices: get("ConnectDevicesAPI"), sdk: get("PlayerSDK") };
  }
  function isAd(item) {
    if (!item) return false;
    var m = item.metadata || {};
    return item.type === "ad" || item.isAd === true || /^spotify:ad:/.test(item.uri || "") || item.provider === "ad" ||
      m.is_advertisement === "true" || m.is_advertisement === true ||
      !!m.advertiser_name || !!m.ad_id || m.is_ad === "true" || m.is_ad === true;
  }
  var started = Date.now();
  var localActive = null;
  var localActiveAtMs = 0;
  var activeSeq = 0;
  // A reading older than 15 s that can no longer be refreshed (no local
  // device in the list, error, timeout) becomes unknown (null) instead
  // of sticking true/false forever and gating controls on a ghost.
  function expireStaleActive() {
    if (localActive !== null && Date.now() - localActiveAtMs > 15000) localActive = null;
  }
  function readActive() {
    if (!services || !services.devices || typeof services.devices.getDevices !== "function") {
      expireStaleActive();
      return Promise.resolve();
    }
    // Sequence token: only the latest call's answer may write
    // localActive, so a slow older getDevices cannot overwrite a newer
    // reading. 1 s timeout race: a hung getDevices must not hang
    // here() (pause/resume/seek) forever.
    var seq = ++activeSeq;
    return new Promise(function (resolve) {
      var done = false;
      var finish = function () { if (!done) { done = true; resolve(); } };
      setTimeout(function () {
        if (seq === activeSeq) expireStaleActive();
        finish();
      }, 1000);
      var pending;
      try { pending = services.devices.getDevices(); } catch (e) { pending = Promise.reject(e); }
      Promise.resolve(pending).then(function (list) {
        if (seq !== activeSeq) { finish(); return; }
        var me = (list || []).find(function (d) { return d && (d.isLocal || d.is_local); });
        if (!me) { expireStaleActive(); finish(); return; }
        var active = me.isActive !== undefined ? me.isActive : me.is_active;
        if (active !== undefined) { localActive = !!active; localActiveAtMs = Date.now(); }
        else expireStaleActive();
        var id = me.id || me.device_id || me.deviceId;
        if (id) reportDevice(id);
        finish();
      }).catch(function () {
        if (seq === activeSeq) expireStaleActive();
        finish();
      });
    });
  }
  var lastJson = "";
  // Spotishit refresh(): a state never carries the active reading from
  // before a start or a takeover. readActive settles first (400 ms cap),
  // then the state is sent with the fresh reading.
  function refresh(force) {
    var sent = false;
    var send = function () { if (!sent) { sent = true; pushState(force); } };
    readActive().then(send, send);
    setTimeout(send, 400);
  }
  // The player's controls act on the account's active device. These
  // commands are meant for this page only, so they are left out while
  // another device is the active one (Spotishit here()): an unguarded
  // pause/resume/seek paused or resumed the listener's phone instead.
  function here(name, run) {
    return readActive().then(function () {
      if (localActive === false) { log(name + " left out: another device is active"); return null; }
      return run();
    });
  }
  function pushState(force) {
    if (!services) return;
    var s = null;
    try { s = services.player.getState(); } catch (e) { return; }
    if (!s) return;
    var item = s.item || null;
    var ad = isAd(item);
    if (ad !== adNow) { adNow = ad; if (window.__wavrRefreshRates) window.__wavrRefreshRates(); }
    var state = {
      t: "state", uri: item ? item.uri : null, ad: ad,
      paused: !!s.isPaused, buffering: !!s.isBuffering,
      positionMs: Number(s.positionAsOfTimestamp) || 0,
      timestamp: Number(s.timestamp) || Date.now(),
      durationMs: Number(s.duration) || 0, active: localActive
    };
    var json = JSON.stringify([state.uri, state.ad, state.paused, state.buffering, state.positionMs, state.durationMs, state.active]);
    if (!force && json === lastJson) return;
    lastJson = json;
    post(state);
  }
  var commands = {
    pause: function () { return here("pause", function () { return services.player.pause(); }); },
    resume: function () { return here("resume", function () {
      var result = services.player.resume();
      // A paused ad can refuse the API resume (autoplay policy); the
      // now-playing bar's Play button is the same press a listener makes.
      Promise.resolve(result).catch(function () {
        var btn = document.querySelector('[data-testid="now-playing-bar"] button[aria-label="Play"], button[data-testid="play-button"][aria-label="Play"]');
        if (btn) btn.click();
      });
      return result;
    }); },
    skipAd: function () { return here("skipAd", function () {
      // Only ever skip while the live current item is genuinely an ad:
      // a delayed skipAd timer after an ad ended would otherwise skip the
      // real song and trigger a skip -> ad loop on Spotify.
      var player = services.player;
      var st = player.getState ? player.getState() : null;
      var item = st && (st.item || st.track || st.currentTrack);
      if (!isAd(item)) { log("skipAd cancelled: current item is no longer an ad"); return null; }
      var skip = player.skipToNext || player.next || player.skipForward;
      if (typeof skip !== "function") { log("page player exposes no skip for the ad; waiting it out"); return null; }
      return skip.call(player);
    }); },
    seek: function (a) { return here("seek", function () { return services.player.seekTo(Number(a.positionMs) || 0); }); },
    lowQuality: function () {
      var harmony = services.sdk && services.sdk.harmony;
      var target = [harmony && harmony._streamer, harmony].find(function (t) { return t && typeof t.setMediaPlaybackQuality === "function"; });
      return target ? target.setMediaPlaybackQuality({ audio: "low" }) : null;
    },
    state: function () { refresh(true); return true; },
    adMode: function (a) { shortAds = !!a.on; if (window.__wavrRefreshRates) window.__wavrRefreshRates(); return true; }
  };
  window.__wavrPlayCount = {
    run: function (a) {
      if (!a) return false;
      if (a.cmd === "probeDrm") { probeDrm(); return true; }
      if (!services || !commands[a.cmd]) return false;
      try {
        Promise.resolve(commands[a.cmd](a))
          .catch(function (e) { log(a.cmd + " failed: " + (e && e.message || e)); })
          .then(function () {
            // Refresh the host's position anchor after a command that
            // moves it, instead of leaving the pre-command anchor for
            // the host to extrapolate from.
            if (a.cmd === "seek" || a.cmd === "resume" || a.cmd === "pause") {
              setTimeout(function () { refresh(true); }, 300);
            }
          });
      } catch (e) { log(a.cmd + " failed: " + e); }
      return true;
    }
  };
  function boot() {
    if (booted) return;
    if (!document.body) { setTimeout(boot, 250); return; }
    services = resolve();
    if (!services) {
      if (Date.now() - started < 90000) setTimeout(boot, 500);
      else post({ t: "error", m: "player services not found" });
      return;
    }
    booted = true;
    try {
      var events = services.player.getEvents && services.player.getEvents();
      if (events && typeof events.addListener === "function") events.addListener("update", function () { refresh(false); });
    } catch (e) {}
    post({ t: "ready", devices: !!services.devices });
    refresh(true);
    var ticks = 0;
    setInterval(function () {
      if (window.__wavrQuietMedia) window.__wavrQuietMedia();
      if (adNow && window.__wavrRefreshRates) window.__wavrRefreshRates();
      // A forced heartbeat every ~10 s: deduped state alone left the
      // host unable to tell a quiet page from a dead one.
      refresh(adNow || ++ticks % 5 === 0);
    }, 2000);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
`;
