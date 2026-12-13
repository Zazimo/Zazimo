# Live location implementation requirements

Allowed durations (minutes): 15, 60, 240, 480, 720, 1440. Available to Free and Premium. Default 60 minutes.

First scope: direct messages, explicit recipient and sender consent. Never publish live coordinates to the public feed. Server must enforce expiration and revocation on every read and update, verify sender identity and recipient access, and deny blocked pairs. No location history: overwrite latest fix only; purge expired/revoked coordinates. No automatic restart or extension. Display last update timestamp and stale status. Stop geolocation watch on logout, revocation or expiry. Browser background tracking is not guaranteed. Group/event sharing requires separate membership authorization and explicit audience confirmation.

Acceptance tests: all six durations; unauthorized third party denied; expired and revoked sessions unreadable; blocked pair denied; sender-only updates; no location access before consent; stale location indicator; no automatic restart. This document is a specification, not a deployed implementation.
