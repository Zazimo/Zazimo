import { memberWarningEmail } from "../supabase/functions/_shared/member-warning-email.mjs";
for (const locale of ["de","sk"]) {
  const {subject,text}=memberWarningEmail(locale);
  console.log(`[${locale}] ${subject}\n\n${text}\n`);
}
