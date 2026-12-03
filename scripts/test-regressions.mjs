// Regression Verification Suite for SafeNest Real-Device Bug Fixes
// Covers:
//   Bug 1: Immediate SOS live location publishing, tracking link sharing, offline session recovery, & truthful SMS status
//   Bug 2: Android high-accuracy GNSS configuration, Precise vs Approximate check, & foreground-service lifecycle
//   Bug 3: Safe Arrival Watch independence from SOS, arrival check-in, overdue promotion, & background/foreground resync
//   Bug 4: Journey Mode initialization without Firebase RTDB `undefined` property crashes or auth/modal deadlocks
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';

import { initializeApp, deleteApp } from 'firebase/app';
import { connectDatabaseEmulator, getDatabase, ref, set, update } from 'firebase/database';

import {
  buildEmergencyAlertMessage,
  buildManualSmsUri,
  buildTrackingUrl,
  filterSelectedContacts,
  generateCryptographicShareId,
  stripUndefined,
} from '../src/lib/safety-utils.ts';
import { autocompletePlaces } from '../src/lib/route-deviation.ts';
import {
  buildPlaceDirectionsUrl,
  parseNominatimNearbyResponse,
  parseOverpassNearbyResponse,
  searchNearbyEmergencyPlaces,
} from '../src/lib/nearby-places.ts';

const require = createRequire(import.meta.url);
const { buildAlertMessage, dispatchAlertNotifications } = require('../functions/dispatch-core.js');

const DB_HOST = '127.0.0.1';
const DB_PORT = 9000;
const HOSTING_URL = 'http://127.0.0.1:5000';
const PROJECT_ID = 'safenest-98008';
const NS = 'safenest-98008-default-rtdb';
const DB_BASE_URL = `http://${DB_HOST}:${DB_PORT}`;

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

function createMockToken(uid) {
  if (!uid) return null;
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      user_id: uid,
      sub: uid,
      aud: PROJECT_ID,
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      auth_time: Math.floor(Date.now() / 1000),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString('base64url');
  return `${header}.${payload}.`;
}

async function dbRest({ path: dbPath, method = 'GET', data = null, uid = null }) {
  let url = `${DB_BASE_URL}${dbPath}.json?ns=${NS}`;
  const token = createMockToken(uid);
  if (token) url += `&auth=${token}`;
  const options = { method, headers: { 'Content-Type': 'application/json' } };
  if (data !== null) options.body = JSON.stringify(data);
  const res = await fetch(url, options);
  const body = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, body };
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  PASS  ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
    failed += 1;
  }
}

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

async function main() {
  console.log('\n=======================================================');
  console.log('  SafeNest Regression Test Suite (Bugs 1-4)');
  console.log('=======================================================\n');

  const clientApp = initializeApp(
    {
      projectId: PROJECT_ID,
      databaseURL: `${DB_BASE_URL}/?ns=${NS}`,
    },
    'regression-client'
  );
  const clientDb = getDatabase(clientApp);
  connectDatabaseEmulator(clientDb, DB_HOST, DB_PORT);

  const uid = 'user_reg_owner_1';
  const now = Date.now();

  // -----------------------------------------------------------------
  // BUG 1: SOS immediate live location, link generation, offline recovery & truthful SMS status
  // -----------------------------------------------------------------
  await test('Bug 1A: SOS cryptographic shareId matches track.html validator and immediately publishes + revokes cleanly', async () => {
    const shareId = generateCryptographicShareId();
    assert.match(shareId, /^sn_[a-z0-9]+_[a-z0-9]{10,}$/i);
    const trackingUrl = buildTrackingUrl(shareId);
    assert.equal(trackingUrl, `https://safenest-98008.firebaseapp.com/track?id=${encodeURIComponent(shareId)}`);

    const sosSession = stripUndefined({
      id: shareId,
      userId: uid,
      userName: 'SafeNest User',
      status: 'sos',
      latitude: 12.9716,
      longitude: 77.5946,
      accuracy: 8.5,
      speed: 0,
      heading: null,
      altitude: null,
      startedAt: now,
      updatedAt: now,
      expiresAt: now + 120 * 60 * 1000,
      note: 'EMERGENCY SOS DISPATCHED',
      isSOS: true,
      trail: [{ latitude: 12.9716, longitude: 77.5946, accuracy: 8.5, timestamp: now }],
    });

    const createRes = await dbRest({
      path: `/live_locations/${shareId}`,
      method: 'PUT',
      uid,
      data: sosSession,
    });
    assert.equal(createRes.ok, true, `SOS creation failed: ${JSON.stringify(createRes.body)}`);

    // Public browser portal read works immediately without auth
    const publicRead = await dbRest({ path: `/live_locations/${shareId}`, method: 'GET' });
    assert.equal(publicRead.ok, true);
    assert.equal(publicRead.body.status, 'sos');
    assert.equal(publicRead.body.latitude, 12.9716);

    const portalRes = await fetch(`${HOSTING_URL}/track?id=${shareId}`);
    assert.equal(portalRes.status, 200);

    // Selected contacts SMS URI contains real coordinates + tracking link
    const contacts = [
      { id: 'c1', name: 'Mom', phone: '+919876543210', selectedForSOS: true },
      { id: 'c2', name: 'Ignored', phone: '+919800000000', selectedForSOS: false },
    ];
    const selected = filterSelectedContacts(contacts);
    assert.deepEqual(selected.map((c) => c.id), ['c1']);
    const msg = buildEmergencyAlertMessage({
      type: 'sos',
      trackingUrl,
      coords: { latitude: 12.9716, longitude: 77.5946 },
      timestamp: now,
    });
    const smsUri = buildManualSmsUri(selected, msg);
    assert.match(smsUri, /^sms:\+919876543210\?body=/);
    assert.ok(decodeURIComponent(smsUri).includes(trackingUrl));
    assert.ok(decodeURIComponent(smsUri).includes('12.97160, 77.59460'));

    // Revoke immediately blocks further reads and zeroes coordinates
    const revokeRes = await dbRest({
      path: `/live_locations/${shareId}`,
      method: 'PATCH',
      uid,
      data: {
        status: 'revoked',
        latitude: 0,
        longitude: 0,
        accuracy: null,
        trail: null,
        updatedAt: Date.now(),
      },
    });
    assert.equal(revokeRes.ok, true);
    const afterRevoke = await dbRest({ path: `/live_locations/${shareId}`, method: 'GET' });
    assert.equal(afterRevoke.ok, false);
  });

  await test('Bug 1B: Network loss & recovery — partial update on uncreated session is rejected, queued full session set + update succeeds', async () => {
    const offlineShareId = generateCryptographicShareId();

    // Simulate broken legacy behavior: partial update without prior session creation must be rejected by rules
    const prematurePatch = await dbRest({
      path: `/live_locations/${offlineShareId}`,
      method: 'PATCH',
      uid,
      data: {
        latitude: 12.9720,
        longitude: 77.5950,
        updatedAt: now + 5000,
      },
    });
    assert.equal(prematurePatch.ok, false, 'Partial update before session creation must be rejected by RTDB rules');

    // Simulate fixed recovery flow: flush pending full session creation first, then apply queued coordinate update
    const fullCreate = await dbRest({
      path: `/live_locations/${offlineShareId}`,
      method: 'PUT',
      uid,
      data: stripUndefined({
        id: offlineShareId,
        userId: uid,
        status: 'sos',
        isSOS: true,
        latitude: 12.9716,
        longitude: 77.5946,
        accuracy: 10,
        startedAt: now,
        updatedAt: now,
      }),
    });
    assert.equal(fullCreate.ok, true);

    const queuedPatch = await dbRest({
      path: `/live_locations/${offlineShareId}`,
      method: 'PATCH',
      uid,
      data: {
        latitude: 12.9725,
        longitude: 77.5955,
        updatedAt: now + 10000,
      },
    });
    assert.equal(queuedPatch.ok, true);

    const readRecovered = await dbRest({ path: `/live_locations/${offlineShareId}`, method: 'GET' });
    assert.equal(readRecovered.ok, true);
    assert.equal(readRecovered.body.latitude, 12.9725);
  });

  await test('Bug 1C: SOS activation never blocks on background permission prompt and dispatch uses timeout + honest status', async () => {
    const homeSrc = readSrc('src/app/(tabs)/index.tsx');
    const safetySrc = readSrc('src/lib/safety-service.ts');

    // Verify activateSOS starts tracking without blocking on background-permission modal
    assert.match(homeSrc, /startUnifiedTracking\('sos',\s*\{[\s\S]*promptForBackground:\s*false[\s\S]*preferFastInitialFix:\s*true/);
    // Verify active SOS state is persisted and restored
    assert.match(homeSrc, /saveActiveSosRecord\(/);
    assert.match(homeSrc, /getActiveSosRecord\(/);
    // Verify dispatchEmergencyAlert has an AbortController timeout so pending state cannot hang indefinitely
    assert.match(safetySrc, /new AbortController\(\)/);
    assert.match(safetySrc, /controller\.abort\(\)/);

    // Verify unconfigured backend reports honest provider_unconfigured (never delivered/sent)
    const admin = require('../functions/node_modules/firebase-admin');
    if (!admin.apps.length) {
      admin.initializeApp({ projectId: PROJECT_ID, databaseURL: `${DB_BASE_URL}/?ns=${NS}` });
    }
    const res = await dispatchAlertNotifications({
      db: admin.database(),
      uid,
      dispatchId: `dp_reg_unconf_${now}`,
      shareId: generateCryptographicShareId(),
      type: 'sos',
      idempotencyKey: `reg_unconf_${now}`,
      contacts: [{ id: 'c1', name: 'Mom', phone: '+919876543210', normalizedPhone: '+919876543210' }],
      message: 'Test SOS',
      sender: null,
    });
    assert.equal(res.overallStatus, 'provider_unconfigured');
    assert.equal(res.recipients.c1.status, 'failed');
  });

  // -----------------------------------------------------------------
  // BUG 2: Android High-Accuracy GNSS Location & Foreground Service Lifecycle
  // -----------------------------------------------------------------
  await test('Bug 2: Location tracking uses High accuracy (GNSS), checks Precise permission, and does not gate Foreground Service on background permission', async () => {
    const locSrc = readSrc('src/lib/location-tracking.ts');

    // Primary position, watcher, and background foreground-service task all use Location.Accuracy.High
    const highMatches = locSrc.match(/accuracy:\s*Location\.Accuracy\.High/g) || [];
    assert.ok(highMatches.length >= 3, `Expected >=3 Location.Accuracy.High usages, found ${highMatches.length}`);

    // Verifies Android 12+ Precise vs Approximate permission & GPS provider availability
    assert.match(locSrc, /android\?\.accuracy\s*!==\s*'coarse'/);
    assert.match(locSrc, /getProviderStatusAsync\(\)/);

    // Foreground service task is NOT gated on getBackgroundPermissionsAsync().granted and does not defer updates
    assert.doesNotMatch(
      locSrc,
      /startForegroundLocationServiceTask[\s\S]*getBackgroundPermissionsAsync[\s\S]*if\s*\(!bgPerm\.granted\)\s*return\s*false/
    );
    assert.match(locSrc, /deferredUpdatesInterval:\s*0/);
    assert.match(locSrc, /deferredUpdatesDistance:\s*0/);
    assert.match(locSrc, /AppState\.currentState\s*!==\s*'active'/);
  });

  // -----------------------------------------------------------------
  // BUG 3: Safe Arrival Watch Reliability & Independence from SOS
  // -----------------------------------------------------------------
  await test('Bug 3A: Safe Arrival Watch and SOS operate independently in RTDB without cross-revocation', async () => {
    const sosShareId = generateCryptographicShareId();
    const watchShareId = generateCryptographicShareId();
    const watchId = `watch_reg_${now}`;

    // Start SOS session
    const sosRes = await dbRest({
      path: `/live_locations/${sosShareId}`,
      method: 'PUT',
      uid,
      data: {
        id: sosShareId,
        userId: uid,
        status: 'sos',
        isSOS: true,
        latitude: 12.9716,
        longitude: 77.5946,
        startedAt: now,
        updatedAt: now,
      },
    });
    assert.equal(sosRes.ok, true);

    // Start independent Safe Arrival Watch session + watch record
    const watchLiveRes = await dbRest({
      path: `/live_locations/${watchShareId}`,
      method: 'PUT',
      uid,
      data: {
        id: watchShareId,
        userId: uid,
        status: 'active',
        isSOS: false,
        latitude: 12.9800,
        longitude: 77.6000,
        startedAt: now,
        updatedAt: now,
        journey: {
          journeyName: 'Walking home',
          pickup: 'Current Location',
          destination: 'Home',
          expectedDurationMinutes: 15,
          etaTimestamp: now + 900000,
        },
      },
    });
    assert.equal(watchLiveRes.ok, true);

    const watchRecordRes = await dbRest({
      path: `/users/${uid}/safety_watches/${watchId}`,
      method: 'PUT',
      uid,
      data: {
        id: watchId,
        userId: uid,
        shareId: watchShareId,
        etaTimestamp: now + 900000,
        status: 'active',
        selectedContactIds: ['c1'],
        createdAt: now,
      },
    });
    assert.equal(watchRecordRes.ok, true);

    // Confirm safe arrival on watch -> marks watch arrived & live_location resolved, SOS remains active!
    const arriveWatch = await dbRest({
      path: `/users/${uid}/safety_watches/${watchId}`,
      method: 'PATCH',
      uid,
      data: { status: 'arrived', arrivedAt: now + 60000 },
    });
    assert.equal(arriveWatch.ok, true);

    const resolveWatchShare = await dbRest({
      path: `/live_locations/${watchShareId}`,
      method: 'PATCH',
      uid,
      data: { status: 'resolved', 'journey/arrivedSafely': true, updatedAt: now + 60000 },
    });
    assert.equal(resolveWatchShare.ok, true);

    const sosStillActive = await dbRest({ path: `/live_locations/${sosShareId}`, method: 'GET' });
    assert.equal(sosStillActive.ok, true);
    assert.equal(sosStillActive.body.status, 'sos');

    // Overdue escalation test on a second independent watch
    const overdueShareId = generateCryptographicShareId();
    const overdueWatchId = `watch_overdue_reg_${now}`;
    assert.equal(
      (
        await dbRest({
          path: `/live_locations/${overdueShareId}`,
          method: 'PUT',
          uid,
          data: {
            id: overdueShareId,
            userId: uid,
            status: 'active',
            isSOS: false,
            latitude: 12.99,
            longitude: 77.61,
            startedAt: now - 120000,
            updatedAt: now - 60000,
          },
        })
      ).ok,
      true
    );
    assert.equal(
      (
        await dbRest({
          path: `/users/${uid}/safety_watches/${overdueWatchId}`,
          method: 'PUT',
          uid,
          data: {
            id: overdueWatchId,
            userId: uid,
            shareId: overdueShareId,
            etaTimestamp: now - 1000,
            status: 'active',
            selectedContactIds: ['c1'],
            createdAt: now - 120000,
          },
        })
      ).ok,
      true
    );

    const promoteWatch = await dbRest({
      path: `/users/${uid}/safety_watches/${overdueWatchId}`,
      method: 'PATCH',
      uid,
      data: { status: 'overdue', escalatedAt: now },
    });
    assert.equal(promoteWatch.ok, true);

    const promoteShare = await dbRest({
      path: `/live_locations/${overdueShareId}`,
      method: 'PATCH',
      uid,
      data: { status: 'sos', isSOS: true, escalatedAt: now, updatedAt: now },
    });
    assert.equal(promoteShare.ok, true);

    const promotedRead = await dbRest({ path: `/live_locations/${overdueShareId}`, method: 'GET' });
    assert.equal(promotedRead.ok, true);
    assert.equal(promotedRead.body.status, 'sos');
    assert.equal(promotedRead.body.isSOS, true);
  });

  await test('Bug 3B: Safe Arrival Watch screen uses isolated safety_watch consumer and AppState/reopen overdue escalation', async () => {
    const timerSrc = readSrc('src/app/timer.tsx');
    const locSrc = readSrc('src/lib/location-tracking.ts');

    assert.match(timerSrc, /startUnifiedTracking\('safety_watch'/);
    assert.match(timerSrc, /stopUnifiedTracking\('safety_watch'\)/);
    assert.match(timerSrc, /getActiveShareId\('safety_watch'\)/);
    assert.doesNotMatch(timerSrc, /startUnifiedTracking\('journey'/);
    assert.doesNotMatch(timerSrc, /stopUnifiedTracking\('journey'\)/);
    assert.match(timerSrc, /AppState\.addEventListener\('change'/);
    assert.match(timerSrc, /promoteLiveSessionToOverdueSos/);
    assert.match(locSrc, /checkAndEscalateOverdueWatches/);
  });

  // -----------------------------------------------------------------
  // BUG 4: Journey Mode Initialization & Firebase `undefined` Prevention
  // -----------------------------------------------------------------
  await test('Bug 4A: Firebase JS SDK throws on undefined properties, and stripUndefined prevents RTDB Journey/Timer crashes', async () => {
    const shareId = generateCryptographicShareId();
    const watchId = `watch_jn_${now}`;
    const journeyId = `jn_${now}`;

    // Demonstrate the exact root cause: raw object with undefined property fails in Firebase JS SDK set()
    const rawWithUndefined = {
      id: shareId,
      userId: uid,
      status: 'active',
      latitude: 12.9716,
      longitude: 77.5946,
      startedAt: now,
      updatedAt: now,
      journey: {
        journeyName: 'Cab Ride',
        pickup: 'Current GPS Location',
        destination: 'Airport',
        expectedDurationMinutes: 45,
        etaTimestamp: now + 45 * 60 * 1000,
        driverName: undefined,
        vehiclePlate: undefined,
        notes: undefined,
      },
    };

    await assert.rejects(
      async () => {
        await set(ref(clientDb, `live_locations/${shareId}`), rawWithUndefined);
      },
      /contains undefined/i
    );

    // Stripped payload preserves null and strips undefined cleanly
    const stripped = stripUndefined({
      ...rawWithUndefined,
      speed: null,
      heading: null,
    });
    assert.equal('driverName' in stripped.journey, false);
    assert.equal('vehiclePlate' in stripped.journey, false);
    assert.equal(stripped.speed, null);

    // Real RTDB emulator write via REST with owner JWT succeeds for live_locations, journeys, safety_watches, and safety_timer
    const liveRes = await dbRest({ path: `/live_locations/${shareId}`, method: 'PUT', uid, data: stripped });
    assert.equal(liveRes.ok, true, `Journey live_locations write failed: ${JSON.stringify(liveRes.body)}`);

    const journeyPayload = stripUndefined({
      id: journeyId,
      shareId,
      watchId,
      journeyName: 'Cab Ride',
      pickup: 'Current GPS Location',
      destination: 'Airport',
      expectedDurationMinutes: 45,
      etaTimestamp: now + 45 * 60 * 1000,
      driverName: undefined,
      driverPhone: undefined,
      vehiclePlate: undefined,
      vehicleModel: undefined,
      rideReference: undefined,
      notes: undefined,
      selectedContactIds: ['c1'],
      consentGivenAt: now,
      startedAt: now,
      arrivedSafely: false,
      status: 'active',
    });
    const journeyRes = await dbRest({
      path: `/users/${uid}/journeys/${journeyId}`,
      method: 'PUT',
      uid,
      data: journeyPayload,
    });
    assert.equal(journeyRes.ok, true, `Journey record write failed: ${JSON.stringify(journeyRes.body)}`);

    const watchRes = await dbRest({
      path: `/users/${uid}/safety_watches/${watchId}`,
      method: 'PUT',
      uid,
      data: stripUndefined({
        id: watchId,
        userId: uid,
        shareId,
        etaTimestamp: now + 45 * 60 * 1000,
        status: 'active',
        selectedContactIds: ['c1'],
        journey: stripped.journey,
        createdAt: now,
      }),
    });
    assert.equal(watchRes.ok, true, `Journey watch write failed: ${JSON.stringify(watchRes.body)}`);

    const timerRes = await dbRest({
      path: `/users/${uid}/safety_timer`,
      method: 'PUT',
      uid,
      data: stripUndefined({
        isActive: true,
        initialSeconds: 2700,
        targetEndTime: now + 45 * 60 * 1000,
        activityNote: 'Cab Ride: Current GPS Location -> Airport',
        startedAt: now,
        status: 'running',
        watchId,
        shareId: undefined,
      }),
    });
    assert.equal(timerRes.ok, true, `Timer write failed: ${JSON.stringify(timerRes.body)}`);

    // Also verify Firebase JS SDK client write (with auth emulator token not needed for undefined check,
    // verify stripUndefined produces clean JSON accepted by Firebase RTDB serializer)
    await assert.rejects(
      async () => {
        await update(ref(clientDb, `users/${uid}/safety_timer`), { shareId: undefined });
      },
      /contains undefined/i
    );
  });

  await test('Bug 4B: Journey Mode source omits undefined fields, awaits authStateReady, and does not block initialization on background Settings modal', async () => {
    const journeySrc = readSrc('src/app/journey.tsx');
    const firebaseSrc = readSrc('src/lib/firebase.ts');

    assert.doesNotMatch(journeySrc, /\|\|\s*undefined/);
    assert.match(journeySrc, /startUnifiedTracking\('journey',\s*\{[\s\S]*promptForBackground:\s*false/);
    assert.match(journeySrc, /consumer:\s*'journey'/);
    assert.match(firebaseSrc, /authStateReady/);
    assert.match(firebaseSrc, /pendingAuthPromise/);
  });

  // -----------------------------------------------------------------
  // FEATURE TESTS: SOS UI, Journey Details in SOS, Autocomplete, Full-Screen Map, & Nearby Places
  // -----------------------------------------------------------------
  await test('Req 1-2: Home screen removes oversized red STOP button, keeps confirmation before cancelling, and preserves tracking on unmount', async () => {
    const homeSrc = readSrc('src/app/(tabs)/index.tsx');

    // Circular SOS trigger only renders when !sosActive (no oversized red STOP button)
    assert.match(homeSrc, /\{!sosActive && \(\s*<View style=\{styles\.sosHubSection\}>/);
    assert.doesNotMatch(homeSrc, /sosButtonCoreActive/);
    // Smaller clearly-labelled cancellation control calls confirmation dialog before revoking
    assert.match(homeSrc, /label="Cancel SOS & Stop Sharing"/);
    assert.match(homeSrc, /Alert\.alert\(\s*'Cancel SOS & Revoke Tracking Link\?'/);
    // Unmount cleanup never calls stopUnifiedTracking or stopLiveSharing
    const cleanupMatch = homeSrc.match(/Cleanup UI timers and listener subscriptions on unmount[\s\S]*?return \(\) => \{([\s\S]*?)\};\s*\}, \[\]\);/);
    assert.ok(cleanupMatch, 'Expected unmount cleanup hook');
    assert.doesNotMatch(cleanupMatch[1], /stopUnifiedTracking|stopLiveSharing/);
  });

  await test('Req 5: SOS alerts include real saved Journey/Vehicle details when active and never invent details when absent', async () => {
    const shareId = generateCryptographicShareId();
    const trackingUrl = buildTrackingUrl(shareId);
    const activeJourneyInfo = {
      journeyName: 'Cab Ride',
      pickup: 'MG Road',
      destination: 'Kempegowda Airport',
      driverName: 'Suresh',
      driverPhone: '+919900112233',
      vehiclePlate: 'KA01AB9999',
      vehicleModel: 'White Sedan',
      rideReference: 'CAB-771',
      expectedDurationMinutes: 45,
      etaTimestamp: now + 2700000,
    };

    const clientWithJourney = buildEmergencyAlertMessage({
      type: 'sos',
      userName: 'Ananya',
      trackingUrl,
      coords: { latitude: 12.9716, longitude: 77.5946 },
      timestamp: now,
      journey: activeJourneyInfo,
    });
    assert.match(clientWithJourney, /Kempegowda Airport/);
    assert.match(clientWithJourney, /KA01AB9999/);
    assert.match(clientWithJourney, /White Sedan/);
    assert.match(clientWithJourney, /Suresh/);
    assert.match(clientWithJourney, /\+919900112233/);
    assert.match(clientWithJourney, /CAB-771/);
    assert.match(clientWithJourney, /Last GPS update:/);
    assert.match(clientWithJourney, new RegExp(shareId));

    const backendWithJourney = buildAlertMessage({
      type: 'sos',
      userName: 'Ananya',
      trackingUrl,
      coords: { latitude: 12.9716, longitude: 77.5946 },
      timestamp: now,
      journey: activeJourneyInfo,
    });
    assert.match(backendWithJourney, /KA01AB9999/);
    assert.match(backendWithJourney, /Suresh/);
    assert.match(backendWithJourney, /Kempegowda Airport/);

    // Without active journey -> zero invented trip/vehicle/driver details
    const plainClientSos = buildEmergencyAlertMessage({
      type: 'sos',
      userName: 'Ananya',
      trackingUrl,
      coords: { latitude: 12.9716, longitude: 77.5946 },
      timestamp: now,
      journey: null,
    });
    assert.doesNotMatch(plainClientSos, /Vehicle:|Driver:|Ride Ref:|Destination:/);

    const plainBackendSos = buildAlertMessage({
      type: 'sos',
      userName: 'Ananya',
      trackingUrl,
      coords: { latitude: 12.9716, longitude: 77.5946 },
      timestamp: now,
      journey: null,
    });
    assert.doesNotMatch(plainBackendSos, /Vehicle:|Driver:|Ride Ref:|Destination:/);

    const homeSrc = readSrc('src/app/(tabs)/index.tsx');
    assert.match(homeSrc, /getActiveJourneyDetailsForEmergency/);
  });

  await test('Req 3-4: Journey Mode places Destination Search below Current GPS bar, supports real autocomplete & full-screen interactive map', async () => {
    const journeySrc = readSrc('src/app/journey.tsx');
    const pickupBarIdx = journeySrc.indexOf('Current GPS Location Bar');
    const destBarIdx = journeySrc.indexOf('Destination Search Bar Immediately Below Pickup');
    assert.ok(pickupBarIdx > 0 && destBarIdx > pickupBarIdx, 'Destination search bar must be directly below pickup GPS bar');
    assert.match(journeySrc, /autocompletePlaces\(/);
    assert.match(journeySrc, /fullScreenMapVisible/);
    assert.match(journeySrc, /Back to Journey/);

    // Verify Photon autocomplete + Nominatim fallback + network error propagation
    const mockPhotonFetch = async (url) => {
      assert.ok(String(url).includes('photon.komoot.io'));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          features: [
            {
              geometry: { coordinates: [77.6245, 12.9352] },
              properties: {
                name: 'Koramangala 4th Block',
                district: 'Koramangala',
                city: 'Bengaluru',
                state: 'Karnataka',
                country: 'India',
              },
            },
          ],
        }),
      };
    };
    const autoResults = await autocompletePlaces('Koramangala', {
      biasCoords: { latitude: 12.9716, longitude: 77.5946 },
      fetchImpl: mockPhotonFetch,
    });
    assert.equal(autoResults.length, 1);
    assert.equal(autoResults[0].name, 'Koramangala 4th Block');
    assert.match(autoResults[0].area, /Bengaluru/);

    const failingFetch = async () => {
      throw new Error('Network unreachable');
    };
    await assert.rejects(
      async () => autocompletePlaces('Indiranagar', { fetchImpl: failingFetch }),
      /Network unreachable/
    );
  });

  await test('Req 6: Nearby Emergency searches real Police & Hospitals with verified phone sanitization & never invents phone numbers', async () => {
    const nearbySrc = readSrc('src/app/nearby.tsx');
    assert.match(nearbySrc, /Search Local Police/);
    assert.match(nearbySrc, /Search Local Hospital/);
    assert.match(nearbySrc, /searchNearbyEmergencyPlaces/);

    const origin = { latitude: 12.9716, longitude: 77.5946 };
    const overpassResults = parseOverpassNearbyResponse(
      {
        elements: [
          {
            type: 'node',
            id: 101,
            lat: 12.975,
            lon: 77.598,
            tags: {
              name: 'Cubbon Park Police Station',
              'addr:street': 'Kasturba Road',
              'addr:city': 'Bengaluru',
              phone: '+91-80-22942555',
            },
          },
          {
            type: 'way',
            id: 202,
            center: { lat: 12.972, lon: 77.595 },
            tags: {
              name: 'Ulsoor Police Station',
              // No phone tag listed -> must return null, NEVER invent '100'!
            },
          },
        ],
      },
      origin,
      'police'
    );
    assert.equal(overpassResults.length, 2);
    // Sorted nearest first
    assert.equal(overpassResults[0].name, 'Ulsoor Police Station');
    assert.equal(overpassResults[0].phone, null);
    assert.equal(overpassResults[1].name, 'Cubbon Park Police Station');
    assert.equal(overpassResults[1].phone, '+91-80-22942555');
    assert.ok(overpassResults[0].distanceMeters < overpassResults[1].distanceMeters);
    assert.match(buildPlaceDirectionsUrl(overpassResults[0]), /google\.com\/maps\/dir/);

    // Nominatim fallback when Overpass fails
    const fallbackFetch = async (url) => {
      if (String(url).includes('overpass-api')) {
        return { ok: false, status: 429, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            place_id: 55,
            lat: '12.9730',
            lon: '77.5960',
            name: 'St. Martha Hospital',
            display_name: 'St. Martha Hospital, Nrupathunga Road, Bengaluru',
            extratags: { phone: '080-22275081' },
          },
        ],
      };
    };
    const hospResults = await searchNearbyEmergencyPlaces(origin, 'hospital', { fetchImpl: fallbackFetch });
    assert.equal(hospResults.length, 1);
    assert.equal(hospResults[0].name, 'St. Martha Hospital');
    assert.equal(hospResults[0].phone, '080-22275081');
    assert.equal(hospResults[0].source, 'nominatim');

    const emptyNom = parseNominatimNearbyResponse([], origin, 'hospital');
    assert.equal(emptyNom.length, 0);
  });

  console.log('\n=======================================================');
  console.log(`  Regression Results: ${passed} passed, ${failed} failed`);
  console.log('=======================================================\n');

  try {
    await deleteApp(clientApp);
  } catch {
    // Ignore cleanup errors
  }
  try {
    const admin = require('../functions/node_modules/firebase-admin');
    if (admin.apps.length) {
      await Promise.all(admin.apps.map((a) => a.delete().catch(() => {})));
    }
  } catch {
    // Ignore
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
