(() => {
  "use strict";

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  document.documentElement.style.backgroundColor = "#faf7ef";

  function isAppPage(pathname) {
    return ["/candidate.html", "/hr.html", "/manage-jobs.html", "/received-cvs", "/ai-manager", "/ai-manager/talent", "/ai-manager/approval", "/ai-manager/workflow", "/apply.html"].includes(pathname) ||
      /^\/apply\/\d+$/.test(pathname);
  }

  async function fade(element, from, to, duration, signal) {
    if (reducedMotion.matches || signal.aborted) return;
    const animation = element.animate(
      [{ opacity: from }, { opacity: to }],
      { duration, easing: "ease-in-out", fill: "both" }
    );
    const cancel = () => animation.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await animation.finished;
    } finally {
      signal.removeEventListener("abort", cancel);
      animation.cancel();
    }
  }

  // A direct visit or a history traversal across a full form submission.
  window.addEventListener("pageshow", () => {
    if (!reducedMotion.matches) {
      document.body.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 320, easing: "ease-out"
      });
    }
  });

  if (!window.navigation) return;

  navigation.addEventListener("navigate", (event) => {
    const url = new URL(event.destination.url);
    const link = event.sourceElement?.closest("a[href]");
    const historyMove = event.navigationType === "traverse" && event.destination.sameDocument;

    if (!event.canIntercept || event.hashChange || event.formData ||
        event.downloadRequest != null || url.origin !== location.origin ||
        !isAppPage(url.pathname) || (!historyMove && !link)) return;

    event.intercept({
      scroll: "manual",
      handler: async () => {
        const signal = event.signal;
        try {
          // Load the current server response before fading out the visible page.
          const response = await fetch(url, {
            credentials: "same-origin", cache: "no-store", signal
          });
          if (!response.headers.get("content-type")?.includes("text/html") ||
              response.redirected) {
            if (!signal.aborted) location.reload();
            return;
          }
          const nextPage = new DOMParser().parseFromString(await response.text(), "text/html");
          const nextStyle = nextPage.head.querySelector("style");
          const currentStyle = document.head.querySelector("style");
          if (!nextStyle || !currentStyle || !nextPage.querySelector("main")) {
            if (!signal.aborted) location.reload();
            return;
          }
          if (signal.aborted) return;

          await fade(document.body, 1, 0, 220, signal);
          if (signal.aborted) return;

          // Both pages share theme.css and navigation.js. Swap only their own content and CSS.
          currentStyle.textContent = nextStyle.textContent;
          document.title = nextPage.title;
          document.body.replaceWith(document.importNode(nextPage.body, true));
          event.scroll();
          await fade(document.body, 0, 1, 360, signal);
        } catch {
          if (!signal.aborted) location.reload();
        }
      }
    });
  });
})();
