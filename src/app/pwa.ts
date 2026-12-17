// Installable / offline support: registers the service worker, shows "ready offline", the update notice and the install link.
// Nothing here sends anything anywhere; the service worker only serves this site's own files from the device.
const $ = (id: string) => document.getElementById(id)!;

type InstallEvent = Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: string }> };

export function initPwa(modelReady: Promise<boolean>): void {
  const offline = $("offline"), install = $("install"), updateBox = $("update"), updateBtn = $("update-btn");
  let swReady = false, modelOk = false;
  const showStatus = () => {
    if (!swReady || !modelOk) return;
    offline.hidden = false;
    offline.textContent = navigator.onLine ? "Ready to work offline." : "You are offline. The app still works, and nothing needs to be uploaded.";
  };
  void modelReady.then((ok) => { modelOk = ok; showStatus(); });
  window.addEventListener("online", showStatus);
  window.addEventListener("offline", showStatus);

  // ---- install link
  const standalone = window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let deferred: InstallEvent | null = null;
  const link = document.createElement("button");
  link.type = "button"; link.className = "link"; link.textContent = "Install this app to use it offline";
  link.addEventListener("click", () => {
    if (!deferred) return;
    const ev = deferred; deferred = null; install.hidden = true;
    void ev.prompt().then(() => ev.userChoice).catch(() => { /* closed */ });
  });
  install.append(link);
  if (!standalone) {
    window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e as InstallEvent; install.replaceChildren(link); install.hidden = false; });
    window.addEventListener("appinstalled", () => { install.hidden = true; });
    if (ios) { install.textContent = "To install this app: tap Share, then Add to Home Screen."; install.hidden = false; }
  }

  // ---- service worker (built site only; the dev server has none)
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const ask = (w: ServiceWorker) => { updateBox.hidden = false; updateBtn.onclick = () => { updateBtn.setAttribute("disabled", ""); w.postMessage("skip-waiting"); }; };
  let reloading = false;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (hadController && !reloading) { reloading = true; location.reload(); } });
  navigator.serviceWorker.register("/sw.js").then((reg) => {
    if (reg.waiting && navigator.serviceWorker.controller) ask(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) ask(w); });
    });
  }).catch(() => { /* offline support is optional */ });
  void navigator.serviceWorker.ready.then(() => { swReady = true; showStatus(); });
}
