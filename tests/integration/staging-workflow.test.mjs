import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const workflow=readFileSync(new URL('../../.github/workflows/staging-integration.yml',import.meta.url),'utf8');

test('staging integration runs only by manual dispatch',()=>{
 assert.match(workflow,/^on:\s*\n\s+workflow_dispatch:\s*$/m);
 assert.doesNotMatch(workflow,/^\s+(?:push|pull_request|schedule):/m);
});
test('staging checks run before any integration test',()=>{
 const guard=workflow.indexOf('stagingConfig();');
 const integration=workflow.indexOf('node --test tests/integration/*.test.mjs');
 assert.ok(guard>=0&&integration>guard,'staging guard must precede integration tests');
});
test('staging uses dedicated environment and variables',()=>{
 assert.match(workflow,/environment:\s*staging/);
 assert.match(workflow,/ZAZIMO_STAGING_URL:\s*\$\{\{ vars\.ZAZIMO_STAGING_URL \}\}/);
 assert.match(workflow,/ZAZIMO_STAGING_PROJECT_REF:\s*\$\{\{ vars\.ZAZIMO_STAGING_PROJECT_REF \}\}/);
 assert.match(workflow,/ZAZIMO_ALLOW_STAGING_TESTS:\s*'true'/);
});
test('staging workflow has least-privilege repository permissions',()=>{
 assert.match(workflow,/permissions:\s*\n\s+contents:\s*read/);
 assert.doesNotMatch(workflow,/contents:\s*write/);
});
