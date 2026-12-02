// Deploy this browser adapter only after the CMP contract and policy are approved.
const STORAGE_KEY = "b2b-attribution-v1";
const REVOCATION_KEY = "b2b-attribution-revoked-at";

export function installConsentBridge(browser, cmp) {
  function stop(pending = false) {
    try {
      browser.sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // The LP still cancels memory and requests through its local hook.
    }
    browser.setB2BAttributionConsent?.(pending ? undefined : false);
  }

  function sync() {
    try {
      const revokedAt = Number(browser.localStorage.getItem(REVOCATION_KEY));
      const decision = cmp.current();
      if (decision?.granted === true && Number.isFinite(decision.decidedAt)
          && decision.decidedAt > revokedAt && decision.decidedAt <= Date.now()) {
        browser.setB2BAttributionConsent?.(true);
        return;
      }
      if (decision?.granted === false) {
        stop();
        return;
      }
      if (!revokedAt) {
        browser.setB2BAttributionConsent?.(undefined);
        return;
      }
    } catch {
      // An unavailable CMP or storage cannot authorize attribution.
    }
    stop(true);
  }

  const unsubscribe = cmp.subscribe(decision => {
    if (decision?.granted === false) {
      try {
        browser.localStorage.setItem(REVOCATION_KEY, String(Date.now()));
      } catch {
        // Still revoke in the current document.
      }
      stop();
    } else {
      sync();
    }
  });

  function onStorage(event) {
    if (event.key === REVOCATION_KEY || event.key === null) stop();
  }

  browser.addEventListener("storage", onStorage);
  browser.addEventListener("pageshow", sync);
  browser.document.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    unsubscribe();
    browser.removeEventListener("storage", onStorage);
    browser.removeEventListener("pageshow", sync);
    browser.document.removeEventListener("visibilitychange", sync);
    stop();
  };
}
