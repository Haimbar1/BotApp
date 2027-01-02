// The chat of a bot opened at app.smartesek.com/my, on the customer's own site:
// <script src="https://app.smartesek.com/bot-chat.js" data-bot="<id>" async></script>   (data-side="left" = the other corner)
(function () {
  var me = document.currentScript || document.querySelector('script[src*="/bot-chat.js"][data-bot]');
  var id = me && me.getAttribute("data-bot");
  if (!id || window.__smartesekChat) return;
  window.__smartesekChat = true;
  var origin = new URL(me.src).origin;
  var side = me.getAttribute("data-side") === "left" ? "left" : "right";

  function start(bot) {
    var host = document.createElement("div");
    var root = host.attachShadow({ mode: "open" });
    root.innerHTML =
      "<style>" +
      "button{position:fixed;bottom:20px;" + side + ":20px;z-index:2147483000;height:60px;width:60px;border:0;border-radius:50%;cursor:pointer;color:#fff;background:hsl(230,80%,50%);box-shadow:0 6px 24px rgba(15,23,42,.3);display:flex;align-items:center;justify-content:center}" +
      "button:hover{background:hsl(230,80%,43%)}button:focus-visible{outline:3px solid hsl(230,80%,55%);outline-offset:3px}button[hidden]{display:none}" +
      "iframe{position:fixed;bottom:20px;" + side + ":20px;z-index:2147483000;width:390px;height:min(640px,calc(100vh - 40px));border:0;border-radius:20px;background:#fff;box-shadow:0 16px 48px rgba(15,23,42,.35)}iframe[hidden]{display:none}" +
      "@media (max-width:520px){iframe{inset:0;width:100%;height:100%;height:100dvh;border-radius:0}}" +
      "</style>" +
      '<button type="button" aria-expanded="false"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.5 9.9 9.9 0 0 1-4-.8L3 21l1.700-4.600A8.400 8.400 0 0 1 3 11.500 8.700 8.700 0 0 1 12 3a8.700 8.700 0 0 1 9 8.500z"/><path d="M8 11.500h.01M12 11.500h.01M16 11.500h.01"/></svg></button>';
    var button = root.querySelector("button");
    button.setAttribute("aria-label", "צ'אט עם " + bot.businessName);
    var frame = null;
    function show(open) {
      if (open && !frame) {
        frame = document.createElement("iframe");
        frame.src = origin + "/w/" + encodeURIComponent(id);
        frame.title = "צ'אט עם " + bot.businessName;
        frame.allow = "microphone";
        root.appendChild(frame);
      }
      if (frame) frame.hidden = !open;
      button.hidden = open;
      button.setAttribute("aria-expanded", String(open));
      if (open) frame.focus();
      else button.focus();
    }
    button.onclick = function () { show(true); };
    window.addEventListener("message", function (e) {
      if (frame && e.source === frame.contentWindow && e.origin === origin && e.data === "smartesek-chat-close") show(false);
    });
    document.body.appendChild(host);
  }

  // switched off, or gone = no button at all
  fetch(origin + "/api/public/my-bot/" + encodeURIComponent(id))
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (d) {
      if (!d) return;
      if (document.body) start(d.bot);
      else document.addEventListener("DOMContentLoaded", function () { start(d.bot); });
    })
    .catch(function () {});
})();
