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
 const integration=workflow.indexOf('node --test tests/integration/discovery.test.mjs');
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

test('staging credentials are supplied through secrets, never hardcoded',()=>{
 for(const name of ['ZAZIMO_STAGING_ANON_KEY','ZAZIMO_STAGING_A_EMAIL','ZAZIMO_STAGING_A_PASSWORD','ZAZIMO_STAGING_B_EMAIL','ZAZIMO_STAGING_B_PASSWORD','ZAZIMO_STAGING_C_EMAIL','ZAZIMO_STAGING_C_PASSWORD']){
  assert.ok(workflow.includes(name+': ${{ secrets.'+name+' }}'),name+' must use GitHub secrets');
 }
});
test('staging tests cannot run in parallel against shared accounts',()=>{
 assert.match(workflow,/concurrency:\s*\n\s+group:\s*staging-integration-/);
 assert.match(workflow,/cancel-in-progress:\s*false/);
});

test('workflow does not enable write-capable tokens or privileged triggers',()=>{
 assert.doesNotMatch(workflow,/^\s*(?:pull_request_target|workflow_run|repository_dispatch):/m);
 assert.doesNotMatch(workflow,/^\s*(?:id-token|actions|packages|issues|pull-requests):\s*write\s*$/m);
});
test('integration job is bounded and pinned to staging environment',()=>{
 assert.match(workflow,/runs-on:\s*ubuntu-latest/);
 assert.match(workflow,/timeout-minutes:\s*10/);
 assert.match(workflow,/environment:\s*staging/);
});

test('event cover tests are opt-in after the staging guard',()=>{
 assert.match(workflow,/event_covers:\s*\n\s+description:[^\n]+\n\s+type: boolean\n\s+default: false/);
 assert.match(workflow,/if: \$\{\{ inputs\.event_covers == true \}\}/);
 assert.ok(workflow.indexOf('stagingConfig();')<workflow.indexOf('node --test tests/integration/event-cover.staging.mjs'));
 assert.match(workflow,/group: staging-integration-shared-accounts/);
});

test('cover acceptance can run independently without unrelated discovery fixtures',()=>{
 assert.match(workflow,/discovery:\s*\n\s+description:[^\n]+\n\s+type: boolean\n\s+default: true/);
 assert.match(workflow,/if: \$\{\{ inputs\.discovery == true \}\}/);
 assert.doesNotMatch(workflow,/tests\/integration\/\*\.test\.mjs/);
 for(const name of ['ZAZIMO_STAGING_DISCOVERY_EMAIL','ZAZIMO_STAGING_DISCOVERY_PASSWORD'])
  assert(workflow.includes(name+': ${{ secrets.'+name+' }}'));
 assert(workflow.includes('ZAZIMO_STAGING_NEARBY_MEMBER_ID: ${{ vars.ZAZIMO_STAGING_NEARBY_MEMBER_ID }}'));
 for(const name of ['ZAZIMO_COVER_FIXTURES_EXCLUSIVE','ZAZIMO_STAGING_A_ID','ZAZIMO_STAGING_B_ID'])
  assert(workflow.includes(name+': ${{ vars.'+name+' }}'));
});
