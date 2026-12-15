import test from "node:test";
import assert from "node:assert/strict";
import { memberWarningEmail } from "../supabase/functions/_shared/member-warning-email.mjs";
import { readFileSync } from "node:fs";
test("localized warning points to the existing profile section",()=>{
 const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
 assert.ok(html.includes('id="memberWarnings"><summary>Offizielle Hinweise</summary>'));
 for(const locale of ["sk-SK","de-DE"]) assert.match(memberWarningEmail(locale).text,/„Offizielle Hinweise“/);
 assert.match(memberWarningEmail("SK_sk").subject,/upozornenie/);
});
test("unsupported input cannot inject headers or report details",()=>{
 assert.deepEqual(memberWarningEmail("unknown\r\nBcc: private"),memberWarningEmail("de"));
 assert.deepEqual(memberWarningEmail("sk",{reason:"private"}),memberWarningEmail("sk"));
});
