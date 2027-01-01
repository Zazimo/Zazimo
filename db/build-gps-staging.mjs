// Render the single transaction body for the empty chat staging project.
// No network, credentials, deployment or outer transaction management here.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';

function part(path, firstStatement) {
  let src = readFileSync(new URL(path,import.meta.url),'utf8');
  if (firstStatement) {
    const start = src.indexOf('\n'+firstStatement+'\n');
    const end = src.lastIndexOf('\ncommit;');
    assert(start >= 0 && end>start && !src.slice(0,start).replace(/^--.*$/gm,'').trim()
      && !src.slice(end+8).replace(/^--.*$/gm,'').trim(), 'Unexpected draft boundaries in '+path);
    src = src.slice(start+firstStatement.length+2,end);
  }
  assert(!/^\s*(?:\\|(?:begin(?:\s+isolation level read committed)?|commit|rollback)\s*;)/im.test(src),
    'Unexpected transaction or client command in '+path);
  return src.trimEnd();
}

export function stagingBody() {
  return [
    part('./gps-staging-base.sql'),
    part('./live-location-block-revocation-draft.sql','begin isolation level read committed;'),
    part('./gps-staging-rpc.sql'),
    part('../supabase/drafts/approximate_location_1km.sql'),
    part('../supabase/drafts/enforce_live_location_precision.sql','begin;'),
    "notify pgrst, 'reload schema';"
  ].join('\n\n')+'\n';
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  process.stdout.write(stagingBody());
}
