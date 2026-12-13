# Integration test plan

Run against a dedicated staging Supabase project only, with synthetic accounts A, B and C. Never use production credentials or real user records. Clean up fixtures after each run.

| Scenario | Expected result |
|---|---|
| Registration and login | Valid account authenticates; invalid credentials rejected |
| Account switch | No previous account messages, drafts or private data visible |
| Event creation and participation | Owner can create; eligible member can join; capacity enforced |
| Groups | Membership and private content access enforced |
| Direct messages | A and B can read their conversation; C cannot |
| Blocking | Blocked users cannot send new direct messages |
| Free quotas | Sixth new contact and sixth photo like within 24 hours rejected; existing conversations remain available |
| Premium | Only trusted server can grant entitlement; expired entitlement enforces Free limits |
| GPS privacy | Exact coordinates never returned by public member discovery |

## Release gate
Verify positive and negative cases using actual authenticated sessions, not administrator SQL alone. Record test run, commit, staging project and cleanup outcome. Do not mark scenarios passed until executed.
