/* Årstid på inloggningssidan (Jim 2026-12-11, efter Planimas inloggning): årstidens foto och något som faller över det.
   Vinter dec–feb: snöflingor. Vår mar–maj: körsbärsblad. Sommar jun–aug: ljusprickar. Höst sep–nov: löv.
   Sidan lägger <canvas data-arstid> i ett element med position + isolation:isolate; snö och ljusprickar får canvasens CSS-färg.
   Fotot sätts som bakgrund på [data-arstid-bild] (värdet = mappen, annars /arstid/), fotografen på [data-arstid-foto].
   Prova en årstid med ?arstid=sno|var|sommar|host.
   Samma fil ligger i Trillion/web/js (OuiWill), moodo/public och crm/public. Ändra alla tre. */
(function () {
  if (window.__arstid) return;
  window.__arstid = 1;
  var VAL = ["sno", "sno", "var", "var", "var", "sommar", "sommar", "sommar", "host", "host", "host", "sno"];
  var q = new URLSearchParams(location.search).get("arstid");
  var tid = VAL.indexOf(q) >= 0 ? q : VAL[new Date().getMonth()];
  var LOV = tid === "var" ? ["#f7c6d9", "#f2a9c4", "#fbe1ea", "#ee9dbb"] : ["#c8642a", "#d99a2b", "#a8431f", "#e0b04a"];
  var TAT = { sno: 9000, var: 22000, sommar: 14000, host: 30000 }; // px² per partikel
  // Fotona kommer från Wikimedia Commons. Licenserna kräver att fotografen nämns på sidan.
  var FOTO = {
    sno: "Foto: Julian Herzog · CC BY 4.0",
    var: "Foto: Arild Vågen · CC BY-SA 4.0",
    sommar: "Foto: Arild Vågen · CC BY-SA 4.0",
    host: "Foto: Arild Vågen · CC BY-SA 3.0"
  };
  var stilla = matchMedia("(prefers-reduced-motion: reduce)").matches;
  var slump = Math.random;

  function start(c) {
    c.__arstid = 1;
    c.setAttribute("aria-hidden", "true");
    c.style.cssText = "position:absolute;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none";
    var g = c.getContext("2d"), farg = "#fff", w = 0, h = 0, p = [], sist = 0;

    function matt() {
      var d = Math.min(2, window.devicePixelRatio || 1);
      w = c.clientWidth; h = c.clientHeight;
      c.width = w * d; c.height = h * d;
      g.setTransform(d, 0, 0, d, 0, 0);
      var n = Math.max(12, Math.min(120, Math.round((w * h) / TAT[tid])));
      p = [];
      for (var i = 0; i < n; i++) p.push({ x: slump() * w, y: slump() * h, r: 1.2 + slump() * slump() * 6, v: 0.4 + slump() * 0.6, f: slump() * 6.28, k: i % 4 });
    }

    function sno(t, dt) {
      g.fillStyle = g.strokeStyle = farg;
      p.forEach(function (o) {
        o.y += o.v * (10 + o.r * 4) * dt;
        if (o.y > h + 8) { o.y = -8; o.x = slump() * w; }
        var x = o.x + Math.sin(t * 0.35 + o.f) * 16;
        g.globalAlpha = 0.3 + o.v * 0.5;
        if (o.r < 3) { g.beginPath(); g.arc(x, o.y, o.r * 0.8, 0, 6.28); g.fill(); return; }
        var R = o.r * 1.7; // större flingor: sex armar med små grenar
        g.lineWidth = Math.max(1, R / 7); g.lineCap = "round"; g.beginPath();
        for (var a = 0; a < 6; a++) {
          var v = o.f + t * 0.12 * o.v + a * 1.0472, cx = Math.cos(v), cy = Math.sin(v);
          g.moveTo(x, o.y); g.lineTo(x + cx * R, o.y + cy * R);
          for (var s2 = -1; s2 < 2; s2 += 2) {
            var gx = Math.cos(v + s2 * 0.9), gy = Math.sin(v + s2 * 0.9);
            g.moveTo(x + cx * R * 0.55, o.y + cy * R * 0.55); g.lineTo(x + cx * R * 0.55 + gx * R * 0.32, o.y + cy * R * 0.55 + gy * R * 0.32);
          }
        }
        g.stroke();
      });
    }

    function sommar(t, dt) {
      g.fillStyle = farg;
      p.forEach(function (o) {
        o.y -= o.v * 7 * dt;
        if (o.y < -8) { o.y = h + 8; o.x = slump() * w; }
        g.globalAlpha = 0.15 + 0.55 * (0.5 + 0.5 * Math.sin(t * o.v * 0.7 + o.f));
        g.beginPath(); g.arc(o.x + Math.sin(t * 0.25 + o.f) * 22, o.y, o.r * 0.55, 0, 6.28); g.fill();
      });
    }

    function lov(t, dt) {
      p.forEach(function (o) {
        o.y += o.v * 38 * dt;
        if (o.y > h + 16) { o.y = -16; o.x = slump() * w; }
        var R = 6 + o.r * 1.8;
        g.save();
        g.translate(o.x + Math.sin(t * 0.5 + o.f) * 34, o.y);
        g.rotate(o.f + t * 0.5 * o.v);
        g.scale(1, 0.45 + 0.25 * (1 + Math.sin(t * 0.8 + o.f))); // bladet fladdrar
        g.globalAlpha = 0.85; g.fillStyle = LOV[o.k];
        g.beginPath(); g.moveTo(-R, 0); g.quadraticCurveTo(0, -R, R, 0); g.quadraticCurveTo(0, R, -R, 0); g.fill();
        g.restore();
      });
    }

    var rita = { sno: sno, var: lov, sommar: sommar, host: lov }[tid];
    function bild(nu) {
      if (!c.isConnected) return; // sidan byttes: sluta
      if (!c.clientWidth) return void setTimeout(bild, 1000, 0); // dold (inloggad): vila
      if (c.clientWidth !== w || c.clientHeight !== h) matt();
      var t = (nu || performance.now()) / 1000, dt = Math.min(0.05, t - sist);
      if ((t | 0) !== (sist | 0)) farg = getComputedStyle(c).color; // följer byte mellan ljust och mörkt
      sist = t;
      g.clearRect(0, 0, w, h);
      rita(t, stilla ? 0 : dt);
      g.globalAlpha = 1;
      if (!stilla) requestAnimationFrame(bild);
    }
    bild();
    if (stilla) addEventListener("resize", function () { bild(); });
  }

  function leta() {
    document.querySelectorAll("canvas[data-arstid]").forEach(function (c) { if (!c.__arstid) start(c); });
    document.querySelectorAll("[data-arstid-bild]").forEach(function (e) { if (!e.style.backgroundImage) e.style.backgroundImage = "url(" + (e.getAttribute("data-arstid-bild") || "/arstid/") + tid + ".jpg)"; });
    document.querySelectorAll("[data-arstid-foto]").forEach(function (e) { e.setAttribute("data-arstid-foto", FOTO[tid]); }); // visas med CSS content: attr(), så React inte ser en ny nod
  }
  // shortcut: letar var 1,5 s i stället för MutationObserver, räcker för inloggningar som visas utan sidladdning
  setInterval(leta, 1500);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", leta); else leta();
})();
