// Render only. Keep report details and identities out of inbox previews.
export function memberWarningEmail(locale = "de") {
  const language = String(locale).toLowerCase().split(/[-_]/)[0];
  if (language === "sk") return {
    subject: "ZAZIMO – nové oficiálne upozornenie",
    text: `Ahoj,

v tvojom účte ZAZIMO je nové oficiálne upozornenie. Prihlás sa do ZAZIMO a v profile otvor sekciu „Offizielle Hinweise“. Nájdeš tam dôvod aj dátum upozornenia.

Tím ZAZIMO`
  };
  return {
    subject: "ZAZIMO – neuer offizieller Hinweis",
    text: `Hallo,

für dein ZAZIMO-Konto liegt ein neuer offizieller Hinweis vor. Melde dich bei ZAZIMO an und öffne in deinem Profil „Offizielle Hinweise“. Dort findest du den Grund und das Datum des Hinweises.

Dein ZAZIMO-Team`
  };
}
