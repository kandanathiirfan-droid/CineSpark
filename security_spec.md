# Movie Magic — Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **PII Isolation**: `/users/{userId}/private/info` holds email/phone PII and is readable/writable ONLY by `request.auth.uid == userId` with verified email. Zero list access.
2. **Booking Ownership**: Every document in `/bookings/{bookingId}` MUST have `userId == request.auth.uid`. Users can only `get`, `list`, `update` notification fields, or `delete` their own bookings.
3. **Immutable Identity & Timestamps**: `createdAt == request.time` on create; `updatedAt == request.time` on create/update; `userId`, `id`, `createdAt`, `total`, `seatIds`, and `showtimeKey` cannot be mutated after create.
4. **No Shadow Fields**: Every `create` uses `hasAll()` + `hasOnly()`; every `update` uses `affectedKeys().hasOnly()`.
5. **Bounded Arrays & Strings**: `seatIds.size() >= 1 && seatIds.size() <= 10`; `bookedSeats.size() <= 86`; every string enforces `.size()` limits.
6. **Showtime Seat State Integrity**: `/showtimes/{showtimeKey}` stores zero PII, forbids `list` scraping, and requires verified authenticated users to write via schema-checked transactions.
7. **ID Poisoning Guard**: Single-doc operations validate `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).

## 2. "Dirty Dozen" Attack Payloads (Expected: `PERMISSION_DENIED`)
1. Unauthenticated read of `/users/u1/private/info`.
2. Authenticated user `u2` reading `/users/u1/private/info`.
3. Creating `/users/u1/private/info` with shadow field `isAdmin: true`.
4. Creating `/bookings/MM-1` with spoofed `userId: "victim_uid"`.
5. Creating `/bookings/MM-1` with `email_verified: false`.
6. Blanket `list` query on `/bookings` without `where('userId', '==', uid)`.
7. Updating `/bookings/MM-1` to mutate `total: 0` or `seatIds: ["A1"]`.
8. Updating `/bookings/MM-1` when `status` is already `"cancelled"`.
9. Creating `/bookings/MM-1` with 15 seats (`seatIds.size() > 10`).
10. Injecting a 1KB junk document ID into `/bookings/{junkId}`.
11. `list` query scraping `/showtimes`.
12. Creating `/showtimes/{key}` with `bookedSeats` containing > 86 items or a shadow PII field `email`.
