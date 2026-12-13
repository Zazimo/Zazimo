# Coordinator and announcement smoke tests

Run in a disposable staging project with four accounts: organizer O, coordinator C, participant P, unrelated U. Never use real user messages.

| Scenario | Expected |
|---|---|
| O assigns C | One assignment; C sees compass avatar |
| U attempts assignment via REST | Denied |
| C edits event title | Exactly one row returned |
| C edits group event | Allowed for assigned event |
| C changes organizer or group ID | Denied |
| C deletes event | No row deleted |
| C removes O from participants | No row deleted |
| C removes P | Allowed for assigned event |
| C opens chat without joining | Allowed |
| C pins message from same event | Allowed |
| C pins message from different event | Denied |
| P opens announcement and acknowledges | Notification disappears after refresh |
| U reads announcement receipt of P | No rows visible |
| O revokes C | Subsequent privileged actions denied |
| Account switches during save | New account editor preserved |
| Online avatar with role | Both icons visible without overlap |

Record actual results, HTTP status, returned row count and browser version. Do not mark passed without executing each scenario.
