# Security release checks

This change protects legacy post/social mutations, validates fighter video storage namespaces and metadata, removes debug endpoints/credential logging, limits requests and uploads, and aligns Socket.IO authentication with Supabase.

## Deployment instructions
- Install dependencies (including TypeScript dev dependencies), build and typecheck, run `npm test`, then start with `npm start`. prestart compiles fresh source; do not run a stale committed dist directly.
- Set NODE_ENV=production, CORS_ORIGINS to any additional trusted web origins, and TRUST_PROXY_HOPS only to the verified number of trusted reverse proxies (e.g. 1 if Render's proxy is the only trusted hop). Never trust arbitrary forwarded IP headers.
- The in-memory limiter is per process. Move limits to a shared store before horizontally scaling.
- Ship the updated mobile build together with the API. Older clients must supply tokens for social requests; unauthenticated writes must no longer work.
- Confirm the fight_clips bucket is private, with a maximum of 100 MiB and allowed video MIME types. Metadata checks occur after upload and cannot prevent storage consumption alone. Configure bucket restrictions, storage quotas, and clean up orphan uploads. MIME checks do not replace content inspection.
- Review Supabase RLS policies, function permissions and storage policies on the live project; use separate staging credentials. User-scoped likes/follows/message queries require appropriate authenticated policies, verified against real users.
- Review existing clip rows for mismatched owners/paths and existing server logs for accidentally exposed access tokens and personal info. Remove or restrict old logs according to retention obligations; revoke compromised sessions if necessary.
- Existing uploads are no longer served from the API filesystem; verify historical media URLs and migrate affected files to storage if needed.

## Staging acceptance checklist
- No token / invalid token: protected reads and mutations return 401.
- User A cannot create a post as B or delete B's post; A can create/delete their own.
- Likes/follows use authenticated identity; counts and own reactions still work.
- User A cannot register or play a private clip belonging to B. Public clips and valid own uploads/playback still work. Oversized/unsupported uploads are rejected.
- Account role cannot be overwritten by a later or concurrent assignment; onboarding works for each role.
- Debug endpoints return 404; login, Apple sign-up, refresh and role routing work without sensitive log output.
- Authorized inbox messaging, websocket authentication, notifications and profile picture uploads still work.
- Verify limits under realistic load and confirm proxy IP configuration.
