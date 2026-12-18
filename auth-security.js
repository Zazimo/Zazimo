// Supabase Auth for the static ZAZIMO app. Credentials live in this document only.
// The server, not the dialogs or the cooldowns below, authorizes access to data.
(() => {
  "use strict";
  const by = id => document.getElementById(id);
  const copy = {
    rules: [
      "Neue Passwörter brauchen mindestens 15 Zeichen und höchstens 72 UTF-8-Bytes. Zur Prüfung auf Datenlecks erhält Pwned Passwords nur die ersten fünf Zeichen des Passwort-Hashes.",
      "Nové heslo musí mať aspoň 15 znakov a najviac 72 bajtov v UTF-8. Na kontrolu únikov posielame službe Pwned Passwords iba prvých päť znakov odtlačku hesla.",
      "Use at least 15 characters and at most 72 UTF-8 bytes for new passwords. To check for leaks, we send only the first five characters of the password hash to Pwned Passwords."
    ],
    memory: ["Beim Neuladen oder Schließen der Seite wirst du abgemeldet.", "Po obnovení alebo zatvorení stránky sa budeš musieť znova prihlásiť.", "Reloading or closing this page signs you out."],
    short: ["Verwende mindestens 15 Zeichen.", "Použi aspoň 15 znakov.", "Use at least 15 characters."],
    long: ["Verwende höchstens 72 UTF-8-Bytes. Umlaute und Emojis zählen mehrfach.", "Použi najviac 72 bajtov v UTF-8. Diakritika a emoji zaberajú viac bajtov.", "Use at most 72 UTF-8 bytes. Accents and emoji take extra bytes."],
    common: ["Das Passwort ist zu leicht zu erraten.", "Toto heslo sa dá ľahko uhádnuť.", "This password is easy to guess."],
    breached: ["Dieses Passwort wurde bei einem Datenleck gefunden. Bitte wähle ein anderes.", "Toto heslo sa našlo v uniknutých údajoch. Vyber si iné.", "This password appeared in a data breach. Choose a different one."],
    unavailable: ["Passwortprüfung nicht verfügbar. Bitte später erneut versuchen.", "Kontrola hesla nie je dostupná. Skús to neskôr.", "Password check unavailable. Try again later."],
    retry: ["Bitte warte noch {s} s.", "Počkaj ešte {s} s.", "Try again in {s} s."],
    title: ["Zwei-Faktor-Authentifizierung", "Dvojfaktorové overenie", "Two-factor authentication"],
    off: ["Schütze dein Konto zusätzlich mit einer Authenticator-App.", "Chráň si účet aj kódom z overovacej aplikácie.", "Protect your account with an authenticator app."],
    on: ["Dein Konto ist durch einen zweiten Faktor geschützt.", "Účet je chránený druhým faktorom.", "A second factor protects your account."],
    enroll: ["Authenticator einrichten", "Pridať overovaciu aplikáciu", "Set up authenticator"],
    setup: ["Scanne den QR-Code mit deiner Authenticator-App oder gib dort den geheimen Schlüssel ein.", "V overovacej aplikácii naskenuj QR kód alebo ručne zadaj tajný kľúč.", "Scan the QR code with your authenticator app or enter the secret key there."],
    backup: ["Bewahre den Schlüssel sicher auf. Ohne ihn kannst du bei Geräteverlust den Zugang verlieren. Teile ihn mit niemandem.", "Kľúč si bezpečne odlož a nikomu ho neukazuj. Ak stratíš telefón aj kľúč, môžeš prísť o prístup k účtu.", "Keep the key safe and private. Losing both your phone and the key may lock you out."],
    code: ["Sechsstelliger Code aus der App", "Šesťmiestny kód z aplikácie", "Six-digit code from your app"],
    verify: ["Code bestätigen", "Overiť kód", "Verify code"],
    device: ["Gerät", "Zariadenie", "Device"],
    invalid: ["Code nicht bestätigt. Bitte versuche es mit einem neuen Code.", "Kód sa nepodarilo overiť. Skús nový kód.", "Could not verify the code. Try a new code."],
    cancel: ["Abbrechen", "Zrušiť", "Cancel"],
    close: ["Schließen", "Zavrieť", "Close"],
    remove: ["Authenticator entfernen", "Odobrať overovaciu aplikáciu", "Remove authenticator"],
    confirmRemove: ["Code bestätigen und Gerät entfernen", "Overiť kód a odobrať zariadenie", "Verify code and remove device"],
    notReady: ["Die Einrichtung ist derzeit nicht verfügbar.", "Nastavenie momentálne nie je dostupné.", "Setup is currently unavailable."],
    retrySetup: ["Änderung nicht bestätigt. Melde dich erneut an und prüfe den Status.", "Zmenu sa nepodarilo potvrdiť. Prihlás sa znova a skontroluj stav.", "Change not confirmed. Sign in again to check the status."],
    reset: ["Passwort zurücksetzen", "Obnoviť heslo", "Reset password"],
    forgot: ["Passwort vergessen?", "Zabudnuté heslo?", "Forgot password?"],
    sent: ["Falls ein Konto besteht, erhältst du eine E-Mail. Öffne den neuesten Link in diesem Browser.", "Ak účet existuje, dostaneš e-mail. Najnovší odkaz otvor v tomto prehliadači.", "If an account exists, we will send an email. Open the latest link in this browser."],
    sendFailed: ["Anfrage fehlgeschlagen. Prüfe Verbindung und Browserspeicher.", "Žiadosť zlyhala. Skontroluj pripojenie a úložisko prehliadača.", "Request failed. Check your connection and browser storage."],
    expired: ["Fordere einen neuen Link an und öffne ihn im selben Browser.", "Vyžiadaj si nový odkaz a otvor ho v tom istom prehliadači.", "Request a new link and open it in the same browser."],
    newPassword: ["Neues Passwort", "Nové heslo", "New password"],
    repeatPassword: ["Passwort wiederholen", "Zopakuj heslo", "Repeat password"],
    mismatch: ["Die Passwörter stimmen nicht überein.", "Heslá sa nezhodujú.", "Passwords do not match."],
    save: ["Passwort speichern", "Uložiť heslo", "Save password"],
    changed: ["Passwort geändert. Melde dich mit dem neuen Passwort an.", "Heslo sa zmenilo. Prihlás sa novým heslom.", "Password changed. Sign in with your new password."],
    saveFailed: ["Wähle ein anderes Passwort oder fordere einen neuen Link an.", "Vyber iné heslo alebo si vyžiadaj nový odkaz.", "Choose another password or request a new link."]
  };
  const t = key => copy[key][currentLanguage === "de" ? 0 : currentLanguage === "sk" ? 1 : 2];
  const waiting = () => authText("Bitte warten…");
  const fail = code => Object.assign(new Error("Auth operation failed"), { code });
  const authStatus = by("authStatus");
  const recoveryKey = "zazimo.recovery.v1";
  const retryKey = "zazimo.retry.v1.";
  const mfa = by("mfaDialog");
  const reset = by("resetDialog");
  const security = by("securityPanel");
  const status = by("securityStatus");
  const localDelays = new Map();
  let active = false;
  let managing = false;
  let generation = 0;
  let failedLogins = 0;

  // Persist only timestamps so repeated clicks across tabs respect provider limits.
  function remaining(scope) {
    let end = localDelays.get(scope) || 0;
    try {
      const stored = Number(localStorage.getItem(retryKey + scope));
      if (Number.isFinite(stored) && stored <= Date.now() + 86400000) end = Math.max(end, stored);
    } catch {}
    return Math.max(0, Math.ceil((end - Date.now()) / 1000));
  }
  function delay(scope, seconds) {
    const until = Date.now() + 1000 * Math.max(remaining(scope), Math.min(86400, seconds));
    localDelays.set(scope, until);
    try { localStorage.setItem(retryKey + scope, String(until)); } catch {}
  }
  function throttle(scope) {
    const seconds = remaining(scope);
    if (seconds) throw Object.assign(fail("retry"), {seconds});
  }
  function message(error, fallback) {
    if (error?.code === "retry") return t("retry").replace("{s}", String(error.seconds));
    return ["short", "long", "common", "breached", "unavailable"].includes(error?.code) ? t(error.code) : fallback;
  }
  async function checkPassword(password) {
    if (!globalThis.ZazimoPasswords?.check) throw fail("unavailable");
    await globalThis.ZazimoPasswords.check(password);
  }
  async function request(scope, path, body, token, method = "POST") {
    throttle(scope);
    const response = await fetch(API + "/auth/v1/" + path, {
      method, headers:headers(token), credentials:"omit", cache:"no-store", redirect:"error",
      referrerPolicy:"no-referrer", signal:AbortSignal.timeout(20000),
      body:body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.status === 429) {
      const value = response.headers.get("Retry-After") || "";
      const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
      delay(scope, seconds > 0 ? seconds : 60);
      throttle(scope);
    }
    if (!response.ok) throw fail("rejected");
    return response.status === 204 ? {} : await response.json();
  }
  function release(token) {
    if (token) void request("revoke", "logout?scope=local", undefined, token).catch(() => {});
  }
  function validSession(s, id) {
    if (!s?.access_token || !s.refresh_token || !s.user?.id || (id && s.user.id !== id)) throw fail("session");
    s.expires_at ||= Math.floor(Date.now() / 1000) + (s.expires_in || 3600);
    return s;
  }
  const verified = user => (user?.factors || []).filter(f => f.status === "verified");
  const totp = factors => factors.filter(f => f.factor_type === "totp" && /^[0-9a-f-]{36}$/i.test(f.id));
  const factorPath = id => "factors/" + encodeURIComponent(id);
  // This is a UI consistency check only. PostgREST and Storage enforce the signed claim.
  function isSecondFactor(s) {
    try {
      const encoded = s.access_token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
      const claims = JSON.parse(atob(encoded));
      return claims.aal === "aal2" && claims.sub === s.user.id;
    } catch { return false; }
  }

  // Pending credentials stay private to this flow. No app API sees an AAL1
  // token while an enrolled member is entering a code.
  function promptCode(s, factors, mode, setup) {
    if (mfa.open || !factors.length) throw fail("factor");
    const id = s.user.id, bearer = s.access_token;
    const input = by("mfaCode"), form = by("mfaForm"), select = by("mfaFactor");
    const submit = by("mfaSubmit"), cancel = by("mfaCancel"), note = by("mfaStatus");
    const qr = by("mfaQr"), secret = by("mfaSecret");
    by("mfaTitle").textContent = t(mode);
    submit.textContent = t(mode === "remove" ? "confirmRemove" : "verify");
    by("mfaChoice").hidden = factors.length < 2;
    select.disabled = false;
    select.replaceChildren(...factors.map((f,i) => new Option(f.friendly_name || t("device") + " " + (i+1), f.id)));
    by("mfaSetup").hidden = !setup;
    secret.textContent = setup?.secret || "";
    const svg = setup?.qr_code || "";
    if (/^<\?xml|^<svg/i.test(svg.trim())) qr.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    else if (/^data:image\/(svg\+xml|png)[;,]/i.test(svg)) qr.src = svg;
    qr.hidden = !qr.hasAttribute("src");
    note.textContent = input.value = "";
    submit.disabled = cancel.disabled = false;
    mfa.showModal();
    input.focus();
    return new Promise((resolve, reject) => {
      let result;
      let attempts = 0;
      const timer = setTimeout(() => mfa.close(), 5 * 60 * 1000);
      cancel.onclick = () => mfa.close();
      mfa.oncancel = event => { if (submit.disabled) event.preventDefault(); };
      mfa.onclose = () => {
        clearTimeout(timer);
        form.onsubmit = cancel.onclick = mfa.oncancel = mfa.onclose = null;
        form.reset();
        secret.textContent = note.textContent = "";
        qr.removeAttribute("src");
        qr.hidden = true;
        select.replaceChildren();
        if (result) resolve(result);
        else reject(fail("cancel"));
      };
      form.onsubmit = async event => {
        event.preventDefault();
        if (!mfa.open || submit.disabled || !/^[0-9]{6}$/.test(input.value)) return;
        const path = factorPath(select.value), code = input.value;
        input.value = "";
        submit.disabled = cancel.disabled = select.disabled = true;
        note.textContent = waiting();
        try {
          const challenge = await request("mfa", path + "/challenge", {}, bearer);
          if (!challenge.id || !mfa.open) throw fail("challenge");
          const next = validSession(await request("mfa", path + "/verify", {challenge_id:challenge.id, code}, bearer), id);
          if (!mfa.open || !isSecondFactor(next)) {
            release(next.access_token);
            throw fail("assurance");
          }
          result = next;
          mfa.close();
        } catch (error) {
          if (error.code === "rejected" && ++attempts >= 5) {
            delay("mfa", 60);
            attempts = 0;
            error = Object.assign(fail("retry"), {seconds:60});
          }
          note.textContent = message(error, t("invalid"));
          input.focus();
        } finally {
          submit.disabled = cancel.disabled = select.disabled = false;
        }
      };
    });
  }

  async function confirmSession(s) {
    validSession(s);
    const user = await request("identity", "user", undefined, s.access_token, "GET");
    if (user?.id !== s.user.id || (verified(s.user).length && !verified(user).length)) throw fail("identity");
    s.user = user;
    const enrolled = verified(user);
    return enrolled.length ? await promptCode(s, totp(enrolled), "title") : s;
  }
  function busy(value) {
    active = value;
    for (const id of ["loginBtn", "registerBtn", "forgotPassword", "email", "password"]) by(id).disabled = value;
  }
  async function signIn(register) {
    if (active || session || logoutInProgress || !by("authForm").reportValidity()) return;
    const email = by("email").value.trim(), password = by("password").value;
    const scope = register ? "signup" : "login";
    let pending;
    busy(true);
    authStatus.textContent = waiting();
    try {
      throttle(scope);
      if (register) await checkPassword(password);
      pending = await request(scope, register ? "signup" : "token?grant_type=password", {email,password});
      by("password").value = "";
      if (register && !pending.access_token) {
        authStatus.textContent = authText("Bitte bestätige deine E-Mail und melde dich danach an.");
        delay("signup", 60);
        return;
      }
      pending = await confirmSession(pending);
      if (session || logoutInProgress) return;
      const accepted = pending;
      pending = null;
      failedLogins = 0;
      await setSession(accepted);
      if (session?.user?.id !== accepted.user.id) return;
      authStatus.textContent = "";
      refreshSocialFeed();
      if (navigator.onLine !== false) void refreshRemote(true);
    } catch (error) {
      if (!register && !pending && error.code === "rejected") {
        by("password").value = "";
        if (++failedLogins >= 5) {
          delay("login", 60);
          failedLogins = 0;
          error = Object.assign(fail("retry"), {seconds:60});
        }
      }
      authStatus.textContent = error.code === "cancel" ? "" :
        message(error, authText(register ? "Registrierung fehlgeschlagen." : "Anmeldung fehlgeschlagen."));
    } finally {
      release(pending?.access_token);
      busy(false);
    }
  }
  by("authForm").onsubmit = e => { e.preventDefault(); void signIn(false); };
  by("registerBtn").onclick = () => void signIn(true);

  function showSecurity() {
    const enrolled = verified(session?.user);
    const actions = by("securityActions");
    actions.replaceChildren();
    by("securityInfo").textContent = session ? t(enrolled.length ? "on" : "off") : "";
    if (!session) return;
    const action = (label, factor) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.disabled = managing;
      button.onclick = () => void manageFactor(factor);
      actions.append(button);
    };
    if (!enrolled.length) action(t("enroll"));
    for (const factor of totp(enrolled)) {
      action(t("remove") + (factor.friendly_name ? " · " + factor.friendly_name : ""), factor);
    }
  }

  async function manageFactor(existing) {
    if (managing || !session || logoutInProgress || mfa.open) return;
    const epoch = generation, uid = session.user.id;
    const current = () => epoch === generation && session?.user?.id === uid && !logoutInProgress;
    let pendingId;
    managing = true;
    showSecurity();
    status.textContent = waiting();
    try {
      // Do not enroll anyone until the server confirms the guards are installed.
      if (!existing) {
        const ready = await api("/rest/v1/rpc/zazimo_mfa_ready", {method:"POST",body:"{}"}, current).catch(() => false);
        if (!current()) return;
        if (ready !== true) throw fail("notReady");
      }
      await ensureFreshSession();
      if (!current()) return;
      const s = session;
      let next;
      if (existing) {
        next = await promptCode(s, [existing], "remove");
        if (!current()) return;
        session = next; // Verification rotated the access and refresh tokens.
        await request("manage", factorPath(existing.id), undefined, next.access_token, "DELETE");
        if (!current()) return;
        next = validSession(await request("refresh", "token?grant_type=refresh_token", {
          refresh_token:next.refresh_token
        }), uid);
      } else {
        const factor = await request("manage", "factors", {
          factor_type:"totp", issuer:"ZAZIMO", friendly_name:"ZAZIMO " + crypto.randomUUID().slice(0,8)
        }, s.access_token);
        if (!current()) return;
        if (!factor?.id || !factor.totp?.secret) throw fail("factor");
        pendingId = factor.id;
        next = await promptCode(s, [factor], "enroll", factor.totp);
        pendingId = null;
      }
      if (!current()) return;
      session = next;
      const user = await request("identity", "user", undefined, next.access_token, "GET");
      if (!current() || session !== next || user.id !== uid) return;
      session.user = user;
      status.textContent = "";
    } catch (error) {
      if (current()) {
        status.textContent = error.code === "cancel" ? "" :
          message(error, t(error.code === "notReady" ? "notReady" : "retrySetup"));
        if (pendingId && error.code === "cancel") {
          // A verified factor is never removed implicitly.
          const bearer = session.access_token;
          try {
            const user = await request("identity", "user", undefined, bearer, "GET");
            if (current() && user.id === uid && user.factors?.some(f => f.id === pendingId && f.status === "unverified")) {
              await request("manage", factorPath(pendingId), undefined, bearer, "DELETE");
            }
          } catch {}
        }
      }
    } finally {
      managing = false;
      showSecurity();
    }
  }
  document.addEventListener("zazimo:session", () => {
    generation++;
    security.open = false;
    status.textContent = "";
    if (mfa.open) mfa.close();
    showSecurity();
  });

  // Recovery retains only a short-lived PKCE verifier so opening the email in a
  // second tab works. Neither an access nor a refresh token is written to storage.
  const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
  function recoveryEntry() {
    try {
      const entry = JSON.parse(localStorage.getItem(recoveryKey));
      const age = Date.now() - entry?.time;
      if (/^[A-Za-z0-9_-]{64}$/.test(entry?.verifier || "") && age >= 0 && age < 3600000) return entry;
      localStorage.removeItem(recoveryKey);
    } catch {}
    return null;
  }
  by("forgotPassword").onclick = async () => {
    if (active || session || !by("email").reportValidity()) return;
    const email = by("email").value.trim();
    busy(true);
    by("password").value = "";
    authStatus.textContent = waiting();
    try {
      throttle("recover");
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
      const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
      const redirect = encodeURIComponent(location.origin + location.pathname);
      // A refused request must not invalidate an earlier, successfully sent link.
      await request("recover", "recover?redirect_to=" + redirect, {
        email, code_challenge:challenge, code_challenge_method:"s256"
      });
      delay("recover", 60);
      localStorage.setItem(recoveryKey, JSON.stringify({verifier, time:Date.now()}));
      setTimeout(() => recoveryEntry(), 3600001);
      authStatus.textContent = t("sent");
    } catch (error) {
      authStatus.textContent = message(error, t("sendFailed"));
    } finally { busy(false); }
  };

  async function recover() {
    const entry = recoveryEntry();
    const url = new URL(location.href);
    const code = url.searchParams.get("code");
    const expired = new URLSearchParams(url.hash.slice(1)).get("error_code") === "otp_expired";
    if (!code && !expired) return;
    url.searchParams.delete("code");
    history.replaceState(history.state, "", url.pathname + url.search);
    const note = by("resetNote"), form = by("resetForm"), save = by("resetSave");
    let pending;
    const clear = () => {
      release(pending?.access_token);
      pending = null;
      form.reset();
      form.hidden = true;
    };
    by("resetClose").onclick = () => reset.close();
    reset.onclose = () => { clear(); note.textContent = ""; };
    reset.showModal();
    note.textContent = waiting();
    try {
      if (!code || !entry) throw fail("expired");
      pending = await request("exchange", "token?grant_type=pkce", {auth_code:code, code_verifier:entry.verifier});
      if (recoveryEntry()?.verifier === entry.verifier) localStorage.removeItem(recoveryKey);
      if (!reset.open) return clear();
      pending = await confirmSession(pending);
      if (!reset.open) return clear();
      note.textContent = pending.user.email;
      form.hidden = false;
      by("newPassword").focus();
    } catch (error) {
      clear();
      note.textContent = message(error, t("expired"));
      return;
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (!pending || save.disabled || !reset.open) return;
      const password = by("newPassword").value;
      if (password !== by("repeatPassword").value) { note.textContent = t("mismatch"); return; }
      save.disabled = true;
      note.textContent = waiting();
      try {
        throttle("change");
        await checkPassword(password);
        if (!reset.open || !pending) return;
        await request("change", "user", {password}, pending.access_token, "PUT");
        clear();
        note.textContent = t("changed");
      } catch (error) { note.textContent = message(error, t("saveFailed")); }
      finally { save.disabled = false; }
    };
  }
  function labels() {
    for (const item of document.querySelectorAll("[data-security]")) item.textContent = t(item.dataset.security);
    by("forgotPassword").textContent = t("forgot");
    by("password").placeholder = currentLanguage === "sk" ? "Heslo" : currentLanguage === "de" ? "Passwort" : "Password";
    showSecurity();
  }
  by("languageSelect").addEventListener("change", labels);
  labels();
  busy(false);
  void recover();
  // Never resume an authenticated page from the back-forward cache.
  addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
})();
