/* Google AdSense loader for jen-on.top.
   Reads window.JEN_ADS from ads-config.js. Does nothing until a real
   ca-pub-… publisher ID is configured, so local/dev pages stay clean. */
(function () {
  "use strict";
  const cfg = window.JEN_ADS || {};
  const client = String(cfg.client || "").trim();
  const slots = cfg.slots || {};

  const validClient = /^ca-pub-\d{10,}$/.test(client);

  function hideAll() {
    document.querySelectorAll("[data-jen-ad]").forEach((host) => { host.hidden = true; });
  }

  if (!validClient) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", hideAll);
    else hideAll();
    return;
  }

  // Account meta tag (helps AdSense verify the site)
  const meta = document.createElement("meta");
  meta.name = "google-adsense-account";
  meta.content = client;
  document.head.appendChild(meta);

  // Load the AdSense library once
  const script = document.createElement("script");
  script.async = true;
  script.crossOrigin = "anonymous";
  script.src = "https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=" + encodeURIComponent(client);
  document.head.appendChild(script);

  function render() {
    document.querySelectorAll("[data-jen-ad]").forEach((host) => {
      if (host.dataset.jenAdDone) return;
      const slotId = String(slots[host.dataset.jenAd] || host.dataset.adSlot || "").trim();
      if (!/^\d+$/.test(slotId)) { host.hidden = true; return; }
      host.dataset.jenAdDone = "1";
      host.hidden = false;

      const ins = document.createElement("ins");
      ins.className = "adsbygoogle";
      ins.style.display = "block";
      ins.dataset.adClient = client;
      ins.dataset.adSlot = slotId;
      ins.dataset.adFormat = host.dataset.adFormat || "auto";
      ins.dataset.fullWidthResponsive = "true";
      if (host.dataset.adLayoutKey) ins.dataset.adLayoutKey = host.dataset.adLayoutKey;
      host.appendChild(ins);

      try { (window.adsbygoogle = window.adsbygoogle || []).push({}); }
      catch (err) { /* ad blocker / blocked script — leave slot empty */ }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", render);
  else render();
})();
