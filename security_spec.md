# Security Specification (`security_spec.md`)

## 1. Data Invariants
1. **Identity Isolation**: Every document in `devices`, `subscribers`, `olts`, `onus`, `ledger`, `alerts`, and `plants` MUST belong to a verified authenticated user (`ownerId == request.auth.uid`), with `request.auth.token.email_verified == true`.
2. **Real vs Demo Separation**: Real OLT records in `/devices` and `/plants` MUST reject `IP == 'demo.local'`. Demo OLT lives strictly client-side and never enters cloud real OLT collections.
3. **PII & Secret Isolation**: User profile documents in `/users/{userId}` and access gate credentials in `/accessConfig/admin` can ONLY be read by the matching owner or verified Developer Admin (`mamnun253888@gmail.com`, `faravimamnun@gmail.com`). Public gate status lives separately in `/accessConfig/gate`.
4. **No Self-Assigned Privileges or License Tampering**: `/users/{userId}` only permits `role == 'operator'`. `/accessUsers/{userKey}` only permits non-admins to create their own `'pending'` request. `/licenses/{userId}` permits non-admins ONLY to create an inactive (`active == false`, `status in ['INACTIVE', 'PENDING']`, no expiry/approval fields) self-record or update display metadata (`displayName`, `email`). Only verified Developer Admins can list all licenses, approve/activate/deactivate licenses, set expiry dates, or grant `/perms`.
5. **Strict Schema & Volumetric Bounds**: All document IDs match `^[a-zA-Z0-9_\\-]+$` (`<= 128` chars), all string fields and arrays enforce explicit `.size()` bounds, and all writes enforce strict key allowlists (`keys().hasAll(...) && keys().hasOnly(...)` / `affectedKeys().hasOnly(...)`).
6. **Zero Trust List Queries**: Every `allow list` rule evaluates `resource.data.ownerId == request.auth.uid` (or `isAdmin()` for admin license/user consoles), never blanket `isSignedIn()`.

## 2. The "Dirty Dozen+" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Device Read**: Unauthenticated `get(/devices/dev_1)` -> DENIED.
2. **Unauthenticated ONU List**: Unauthenticated `list(/onus)` -> DENIED.
3. **Identity Spoofing on Create**: User A creates `/devices/dev_spoof` with `ownerId: "user_B"` -> DENIED.
4. **Demo Mixing Into Real Cloud Devices**: User A creates `/devices/dev_demo` with `IP: "demo.local"` -> DENIED.
5. **Self-Approval Escalation**: User A creates `/accessUsers/userA` with `status: "approved"` -> DENIED.
6. **Shadow / Ghost Field Injection**: User A creates `/devices/dev_1` including extra field `isBypassed: true` -> DENIED.
7. **Blanket List Without Owner Filter**: User A queries `collection('devices')` without `where('ownerId', '==', uid)` -> DENIED.
8. **Cross-Tenant PII Read**: User A reads `/users/userB` -> DENIED.
9. **ID Poisoning**: User A writes `/devices/` + `bad$id!` document ID -> DENIED.
10. **Non-Admin Permission Escalation**: User A writes `/perms/userA` with `limit: 999` -> DENIED.
11. **Ownership Reassignment on Update**: User A updates `/devices/dev_1` changing `ownerId` to `"userB"` -> DENIED.
12. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create `/devices/dev_1` -> DENIED.
13. **Normal User Self-Activating License**: User A creates `/licenses/userA` with `active: true` or `status: 'ACTIVE'` -> DENIED.
14. **Normal User Modifying License Expiry**: User A updates `/licenses/userA` changing `expiryDate` or `permanent` -> DENIED.
15. **Normal User Listing All Licenses**: User A lists `/licenses` -> DENIED.
