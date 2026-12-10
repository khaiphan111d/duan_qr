// public/realtime.js — Socket.IO + polling fallback (dung chung admin/join).
//
// - Ket noi socket.io toi cung origin (server tu phuc vu client lib o
//   /socket.io/socket.io.js), vao phong theo ma hoat dong ('act:<CODE>').
// - Socket song: moi thay doi day qua su kien, KHONG polling.
// - Socket mat ket noi qua 5 giay (hoac khong noi duoc ngay tu dau):
//   tu dong bat polling 5 giay. Khi noi lai: dung polling, vao lai phong.
// - Neu thu vien socket.io khong tai duoc thi chay polling ngay tu dau.
// - File nay khong cham DOM (chi goi callback) nen test duoc bang Node.
//
// Cach dung:
//   const rt = SIRealtime({ handlers: { 'stats:update': fn, ... },
//                           onLiveChange: live => {...} });
//   rt.setPoll(() => { /* ham polling cu (5s) */ });
//   rt.join('ABC123');   // vao phong cua 1 hoat dong
//   rt.leave();          // roi phong + dung polling
(function (root) {
  var POLL_MS = 5000;          // chu ky polling du phong (giong cu)
  var FALLBACK_AFTER_MS = 5000; // mat ket noi qua bao lau thi bat polling

  function createRealtime(opts) {
    opts = opts || {};
    var handlers = opts.handlers || {};
    var onLiveChange = typeof opts.onLiveChange === 'function' ? opts.onLiveChange : null;

    var socket = null;
    var code = null;
    var pollFn = null;
    var pollTimer = null;
    var fallbackTimer = null;
    var live = false;

    function startPolling() {
      if (pollTimer || typeof pollFn !== 'function') return;
      pollFn();
      // Goi qua wrapper de doi pollFn sau (setPoll) van co hieu luc.
      pollTimer = setInterval(function () { if (typeof pollFn === 'function') pollFn(); }, POLL_MS);
    }
    function stopPolling() {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }
    function clearFallbackTimer() {
      if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
    }
    function armFallbackTimer() {
      clearFallbackTimer();
      fallbackTimer = setTimeout(function () {
        if (!live) startPolling();
      }, FALLBACK_AFTER_MS);
    }
    function setLive(v) {
      if (live === v) return;
      live = v;
      if (onLiveChange) { try { onLiveChange(v); } catch (e) { /* khong de vo UI */ } }
    }
    function joinRoom() {
      if (socket && socket.connected && code) socket.emit('join-activity', code);
    }
    function connect() {
      // Khong co thu vien socket.io (vd: CDN/server loi) -> polling luon.
      if (typeof root.io === 'undefined') { startPolling(); return null; }
      if (socket) return socket;
      socket = root.io({
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
      });
      Object.keys(handlers).forEach(function (ev) {
        socket.on(ev, handlers[ev]);
      });
      socket.on('connect', function () {
        setLive(true);
        clearFallbackTimer();
        stopPolling();
        joinRoom();
      });
      socket.on('disconnect', function () {
        setLive(false);
        armFallbackTimer();
      });
      // Chua noi duoc ngay tu dau (server cham/chet): cung phai co fallback.
      armFallbackTimer();
      return socket;
    }

    return {
      // Vao phong cua 1 hoat dong (ma 6 ky tu). Goi lai khi doi hoat dong:
      // tu roi phong cu, vao phong moi.
      join: function (newCode) {
        code = String(newCode || '').toUpperCase();
        if (!code) return;
        if (!socket) connect();
        else joinRoom();
      },
      // Roi phong hien tai + dung polling (vd: xoa hoat dong, dong trang).
      leave: function () {
        if (socket && code) socket.emit('leave-activity', code);
        code = null;
        clearFallbackTimer();
        stopPolling();
      },
      // Dat ham polling du phong. Chi chay khi socket khong song; truong
      // hop chua noi duoc ngay tu dau thi bo hen gio 5s trong connect()
      // lo (khong polling ngay de tranh goi API thua khi socket sap noi).
      setPoll: function (fn) {
        pollFn = typeof fn === 'function' ? fn : null;
      },
      isLive: function () { return live; },
      getCode: function () { return code; },
    };
  }

  root.SIRealtime = createRealtime;
})(typeof window !== 'undefined' ? window : globalThis);
