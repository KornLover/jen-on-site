/* ═══════════════════════════════════════════════════════════
   Google AdSense configuration for jen-on.top
   ───────────────────────────────────────────────────────────
   1. Go to https://adsense.google.com/ → Account → Settings →
      Account information and copy your Publisher ID
      (looks like "ca-pub-1234567890123456").
   2. Paste it into `client` below.
   3. In AdSense → Ads → By ad unit, create Display ad units
      and paste their numeric Slot IDs into `slots` below.
   4. Commit + deploy. Until `client` is filled in, ads.js
      makes NO requests to Google and every ad slot stays hidden.

   Pages place slots with:
     <div class="ad-slot" data-jen-ad="banner"></div>
   (the value matches a key in `slots` below).
   ═══════════════════════════════════════════════════════════ */
window.JEN_ADS = {
  client: "", // e.g. "ca-pub-1234567890123456"
  slots: {
    banner: "", // display unit used on most pages
    sidebar: "",
    footer: "",
  },
};
