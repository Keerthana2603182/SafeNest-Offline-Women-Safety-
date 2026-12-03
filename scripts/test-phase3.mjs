// Automated Phase 3 Verification Suite for SafeNest
// Tests route calculation, normal movement, GPS noise & false-positive filtering,
// simulated deviations + confirmation period, deviation escalation + RTDB rules + deduplication,
// and browser /track portal route + deviation rendering (0 real SMS sent).
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

import {
  acknowledgeDeviationSafe,
  createInitialDeviationState,
  distanceToPolylineMeters,
  evaluateDeviationSample,
  fetchPlannedRoute,
  formatDistanceMeters,
  formatDurationSeconds,
  geocodePlace,
  parseCoordinateString,
  simplifyPolyline,
} from '../src/lib/route-deviation.ts';

const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');
const {
  buildAlertMessage,
  dispatchAlertNotifications,
} = require('../functions/dispatch-core.js');

const DB_HOST = '127.0.0.1';
const DB_PORT = 9000;
const HOSTING_URL = 'http://127.0.0.1:5000';
const PROJECT_ID = 'safenest-98008';
const NS = 'safenest-98008-default-rtdb';
const DB_BASE_URL = `http://${DB_HOST}:${DB_PORT}`;

if (!process.env.FIREBASE_DATABASE_EMULATOR_HOST) {
  process.env.FIREBASE_DATABASE_EMULATOR_HOST = `${DB_HOST}:${DB_PORT}`;
}

if (!admin.apps.length) {
  admin.initializeApp({
    projectId: PROJECT_ID,
    databaseURL: `${DB_BASE_URL}/?ns=${NS}`,
  });
}

const adminDb = admin.database();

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

async function dbRest({ path, method = 'GET', data = null, uid = null }) {
  let url = `${DB_BASE_URL}${path}.json?ns=${NS}`;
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

async function main() {
  console.log('\n=======================================================');
  console.log('  SafeNest Phase 3 Automated Verification Suite');
  console.log('=======================================================\n');

  // Straight north corridor (~2.2 km long) around 12.9700..12.9900 lat, 77.5946 lng
  const sampleRoute = [
    { latitude: 12.9700, longitude: 77.5946 },
    { latitude: 12.9800, longitude: 77.5946 },
    { latitude: 12.9900, longitude: 77.5946 },
  ];

  // 1. Route Calculation Tests
  await test('Coordinate parser & Nominatim geocoding parse real/mocked places cleanly without invented coords', async () => {
    assert.deepEqual(parseCoordinateString('12.9716, 77.5946'), {
      latitude: 12.9716,
      longitude: 77.5946,
    });
    assert.equal(parseCoordinateString('95.0, 200.0'), null);

    const mockNominatimFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => [
        { lat: '12.9716', lon: '77.5946', display_name: 'MG Road Metro Station, Bengaluru' },
      ],
    });
    const matches = await geocodePlace('MG Road Metro', { fetchImpl: mockNominatimFetch });
    assert.equal(matches.length, 1);
    assert.equal(matches[0].source, 'nominatim');
    assert.equal(matches[0].latitude, 12.9716);

    const emptyFetch = async () => ({ ok: true, status: 200, json: async () => [] });
    const none = await geocodePlace('Nonexistent Place XYZ123', { fetchImpl: emptyFetch });
    assert.equal(none.length, 0);
  });

  await test('OSRM route retrieval decodes GeoJSON polyline, computes distance/duration, and preserves shape', async () => {
    const mockOsrmFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        code: 'Ok',
        routes: [
          {
            distance: 4250.4,
            duration: 780.2,
            legs: [{ summary: 'Outer Ring Rd' }],
            geometry: {
              type: 'LineString',
              coordinates: [
                [77.5946, 12.9700],
                [77.5946, 12.9750],
                [77.6020, 12.9800], // sharp dogleg turn must be preserved by RDP simplification
                [77.6020, 12.9900],
              ],
            },
          },
        ],
      }),
    });

    const route = await fetchPlannedRoute(
      { label: 'Pickup', latitude: 12.9700, longitude: 77.5946, source: 'gps' },
      { label: 'Destination', latitude: 12.9900, longitude: 77.6020, source: 'nominatim' },
      { fetchImpl: mockOsrmFetch }
    );

    assert.equal(route.provider, 'osrm');
    assert.equal(route.distanceMeters, 4250);
    assert.equal(route.durationSeconds, 780);
    assert.equal(formatDistanceMeters(route.distanceMeters), '4.3 km');
    assert.equal(formatDurationSeconds(route.durationSeconds), '13 min');
    assert.ok(route.polyline.length >= 3);
    // Mid-corridor vertex near dogleg should stay preserved
    const simplified = simplifyPolyline(route.polyline, 15, 80);
    assert.ok(simplified.some((pt) => Math.abs(pt.longitude - 77.6020) < 0.001));
  });

  // 2. Normal Movement Tests
  await test('Normal movement along planned route stays on_route with zero drift alerts', async () => {
    let state = createInitialDeviationState();
    const baseTs = 1_700_000_000_000;
    const corridorSamples = [
      { latitude: 12.9710, longitude: 77.5946, accuracy: 12, timestamp: baseTs },
      { latitude: 12.9720, longitude: 77.5948, accuracy: 15, timestamp: baseTs + 10_000 }, // ~21m east, ~11 m/s
      { latitude: 12.9730, longitude: 77.5945, accuracy: 18, timestamp: baseTs + 20_000 }, // ~11m west, ~11 m/s
      { latitude: 12.9740, longitude: 77.5946, accuracy: 10, timestamp: baseTs + 30_000 },
    ];

    for (const sample of corridorSamples) {
      const res = evaluateDeviationSample(state, sample, sampleRoute);
      state = res.state;
      assert.equal(res.state.status, 'on_route');
      assert.equal(res.shouldPromptUser, false);
      assert.equal(res.shouldEscalate, false);
      assert.ok((res.rawDistanceMeters ?? 999) < 40);
    }
  });

  // 3. GPS Noise & False-Positive Filtering Tests
  await test('GPS noise (low accuracy > 65m), speed glitch spikes, and brief drift do not trigger false alerts', async () => {
    let state = createInitialDeviationState();
    const baseTs = 1_700_000_100_000;

    // Seed valid on-route point
    state = evaluateDeviationSample(
      state,
      { latitude: 12.9750, longitude: 77.5946, accuracy: 10, timestamp: baseTs },
      sampleRoute
    ).state;

    // Low-accuracy cell jump ~400m east (77.5985) must be ignored completely
    const lowAcc = evaluateDeviationSample(
      state,
      { latitude: 12.9750, longitude: 77.5985, accuracy: 150, timestamp: baseTs + 10_000 },
      sampleRoute
    );
    assert.equal(lowAcc.ignoredReason, 'low_accuracy');
    assert.equal(lowAcc.state.status, 'on_route');

    // Impossible speed spike (2.2km jump in 2 seconds) must be filtered
    const spike = evaluateDeviationSample(
      lowAcc.state,
      { latitude: 12.9750, longitude: 77.6150, accuracy: 12, timestamp: baseTs + 12_000 },
      sampleRoute
    );
    assert.equal(spike.ignoredReason, 'speed_spike_suspect');
    assert.equal(spike.state.status, 'on_route');

    // Temporary drift (2 readings off route ~220m east over 10s, then returning inside hysteresis < 127.5m)
    const drift1 = evaluateDeviationSample(
      spike.state,
      { latitude: 12.9760, longitude: 77.5966, accuracy: 10, timestamp: baseTs + 30_000 },
      sampleRoute
    );
    assert.equal(drift1.state.status, 'drifting');
    assert.equal(drift1.shouldPromptUser, false);

    const drift2 = evaluateDeviationSample(
      drift1.state,
      { latitude: 12.9770, longitude: 77.5966, accuracy: 10, timestamp: baseTs + 40_000 },
      sampleRoute
    );
    assert.equal(drift2.state.status, 'drifting');
    assert.equal(drift2.shouldPromptUser, false);

    // Back inside corridor (< 127.5m): drift clears cleanly
    const rejoined = evaluateDeviationSample(
      drift2.state,
      { latitude: 12.9780, longitude: 77.5949, accuracy: 10, timestamp: baseTs + 50_000 },
      sampleRoute
    );
    assert.equal(rejoined.state.status, 'on_route');
    assert.equal(rejoined.state.consecutiveOffRouteCount, 0);
  });

  // 4. Simulated GPS Deviations, Confirmation Window & Auto-Escalation
  await test('Sustained off-route movement prompts safety confirmation, honors Safe Detour, or escalates after timeout', async () => {
    let state = createInitialDeviationState();
    const t0 = 1_700_000_200_000;
    // Start on route at t0
    state = evaluateDeviationSample(
      state,
      { latitude: 12.9750, longitude: 77.5946, accuracy: 12, timestamp: t0 },
      sampleRoute,
      { confirmationWindowSeconds: 45 }
    ).state;

    // Sustained ~260m east across 3 samples spanning >= 20s (max jump speed ~13m/s)
    const d1 = evaluateDeviationSample(
      state,
      { latitude: 12.9760, longitude: 77.5970, accuracy: 10, timestamp: t0 + 25_000 },
      sampleRoute,
      { confirmationWindowSeconds: 45 }
    );
    assert.equal(d1.state.status, 'drifting');

    const d2 = evaluateDeviationSample(
      d1.state,
      { latitude: 12.9770, longitude: 77.5970, accuracy: 10, timestamp: t0 + 37_000 },
      sampleRoute,
      { confirmationWindowSeconds: 45 }
    );
    assert.equal(d2.state.status, 'drifting');

    const d3 = evaluateDeviationSample(
      d2.state,
      { latitude: 12.9780, longitude: 77.5970, accuracy: 10, timestamp: t0 + 49_000 },
      sampleRoute,
      { confirmationWindowSeconds: 45 }
    );
    assert.equal(d3.state.status, 'awaiting_confirmation');
    assert.equal(d3.shouldPromptUser, true);
    assert.ok(d3.rawDistanceMeters > 200);
    assert.equal(d3.state.confirmationDeadline, t0 + 49_000 + 45_000);

    // Branch A: User taps "I Am Safe" -> cooldown prevents repeat prompt immediately
    const safeState = acknowledgeDeviationSafe(d3.state, t0 + 55_000);
    assert.equal(safeState.status, 'acknowledged_safe');
    const afterSafe = evaluateDeviationSample(
      safeState,
      { latitude: 12.9785, longitude: 77.5970, accuracy: 10, timestamp: t0 + 70_000 },
      sampleRoute
    );
    assert.equal(afterSafe.shouldPromptUser, false);
    assert.equal(afterSafe.shouldEscalate, false);

    // Branch B: Deadline expires without confirmation -> auto-escalates once (no duplicate escalations)
    const expired = evaluateDeviationSample(
      d3.state,
      { latitude: 12.9790, longitude: 77.5972, accuracy: 10, timestamp: t0 + 95_000 },
      sampleRoute
    );
    assert.equal(expired.state.status, 'escalated');
    assert.equal(expired.shouldEscalate, true);

    const repeatAfterEscalate = evaluateDeviationSample(
      expired.state,
      { latitude: 12.9800, longitude: 77.5975, accuracy: 10, timestamp: t0 + 105_000 },
      sampleRoute
    );
    assert.equal(repeatAfterEscalate.state.status, 'escalated');
    assert.equal(repeatAfterEscalate.shouldEscalate, false);
  });

  // 5. RTDB Security Rules, Deviation Dispatch & Deduplication, and Hosting Portal Display
  await test('Route deviation records, alert dispatch deduplication, RTDB rules, and browser /track portal work end-to-end', async () => {
    const ownerUid = 'user_phase3_owner';
    const intruderUid = 'user_phase3_intruder';
    const shareId = `sn_p3_${crypto.randomBytes(12).toString('hex')}`;
    const eventId = `dev_1700000249000`;
    const now = Date.now();

    // Verify route_deviations RTDB rules: owner allowed, intruder & bogus schema rejected
    const writeEvent = await dbRest({
      path: `/users/${ownerUid}/route_deviations/${eventId}`,
      method: 'PUT',
      uid: ownerUid,
      data: {
        id: eventId,
        userId: ownerUid,
        shareId,
        status: 'escalated',
        distanceMeters: 262.4,
        detectedAt: now - 45000,
        escalatedAt: now,
      },
    });
    assert.equal(writeEvent.ok, true, `Owner deviation write failed: ${JSON.stringify(writeEvent.body)}`);

    const intruderRead = await dbRest({
      path: `/users/${ownerUid}/route_deviations/${eventId}`,
      method: 'GET',
      uid: intruderUid,
    });
    assert.equal(intruderRead.ok, false, 'Intruder must not read route_deviations');

    const badStatusWrite = await dbRest({
      path: `/users/${ownerUid}/route_deviations/bad_ev`,
      method: 'PUT',
      uid: ownerUid,
      data: {
        id: 'bad_ev',
        userId: ownerUid,
        shareId,
        status: 'fake_status',
        distanceMeters: 100,
        detectedAt: now,
      },
    });
    assert.equal(badStatusWrite.ok, false, 'Invalid deviation status must be rejected');

    // Create live_locations session with plannedRoute + deviation status
    const createSession = await dbRest({
      path: `/live_locations/${shareId}`,
      method: 'PUT',
      uid: ownerUid,
      data: {
        id: shareId,
        userId: ownerUid,
        userName: 'Ananya',
        status: 'sos',
        isSOS: true,
        latitude: 12.9780,
        longitude: 77.5970,
        accuracy: 10,
        startedAt: now - 120000,
        updatedAt: now,
        journey: {
          journeyName: 'Night Cab',
          pickup: 'MG Road',
          destination: 'Indiranagar',
          pickupCoords: sampleRoute[0],
          destinationCoords: sampleRoute[2],
          plannedRoute: sampleRoute,
          routeDistanceMeters: 2220,
          routeDurationSeconds: 420,
          vehiclePlate: 'KA01DE4321',
          driverName: 'Suresh',
          etaTimestamp: now + 600000,
        },
        trail: [
          { latitude: 12.9700, longitude: 77.5946, accuracy: 10, timestamp: now - 90000 },
          { latitude: 12.9780, longitude: 77.5970, accuracy: 10, timestamp: now },
        ],
        deviation: {
          status: 'escalated',
          distanceMeters: 262.4,
          detectedAt: now - 45000,
          escalatedAt: now,
          eventId,
        },
      },
    });
    assert.equal(createSession.ok, true);

    const publicRead = await dbRest({ path: `/live_locations/${shareId}`, method: 'GET' });
    assert.equal(publicRead.ok, true);
    assert.equal(publicRead.body.deviation.status, 'escalated');
    assert.equal(publicRead.body.journey.plannedRoute.length, 3);

    // Dispatch alert with type: 'deviation' + dedupe verify (0 real SMS)
    const msg = buildAlertMessage({
      type: 'deviation',
      userName: 'Ananya',
      trackingUrl: `https://safenest-98008.firebaseapp.com/track?id=${shareId}`,
      coords: { latitude: 12.9780, longitude: 77.5970 },
      timestamp: now,
      journey: publicRead.body.journey,
      deviationMeters: 262.4,
    });
    assert.match(msg, /Route Deviation/i);
    assert.match(msg, /262m off planned route/);
    assert.match(msg, /KA01DE4321/);

    let mockCount = 0;
    const dryRunSender = async () => {
      mockCount += 1;
      return { ok: true, sid: `SM_DEV_${mockCount}` };
    };

    const dispatch1 = await dispatchAlertNotifications({
      db: adminDb,
      uid: ownerUid,
      dispatchId: 'dp_dev_1',
      shareId,
      type: 'deviation',
      idempotencyKey: `deviation:${shareId}:${eventId}`,
      contacts: [{ id: 'c1', name: 'Mom', phone: '+919876543210', normalizedPhone: '+919876543210' }],
      message: msg,
      sender: dryRunSender,
      providerMode: 'dry_run',
    });
    assert.equal(dispatch1.overallStatus, 'accepted');
    assert.equal(mockCount, 1);

    // Repeat trigger with same idempotencyKey must be prevented
    const dispatchDup = await dispatchAlertNotifications({
      db: adminDb,
      uid: ownerUid,
      dispatchId: 'dp_dev_1_dup',
      shareId,
      type: 'deviation',
      idempotencyKey: `deviation:${shareId}:${eventId}`,
      contacts: [{ id: 'c1', name: 'Mom', phone: '+919876543210', normalizedPhone: '+919876543210' }],
      message: msg,
      sender: dryRunSender,
      providerMode: 'dry_run',
    });
    assert.equal(dispatchDup.duplicate, true);
    assert.equal(dispatchDup.overallStatus, 'duplicate_prevented');
    assert.equal(mockCount, 1);

    // Browser portal HTML contains planned route legend & deviation banner
    const portalRes = await fetch(`${HOSTING_URL}/track?id=${shareId}`);
    assert.equal(portalRes.status, 200);
    const html = await portalRes.text();
    assert.match(html, /deviationBanner/);
    assert.match(html, /Planned Route/);
    assert.match(html, /Actual Movement/);
  });

  // 6. Sanity distance check
  await test('Geodesic distanceToPolylineMeters computes accurate perpendicular corridor offsets', async () => {
    const info = distanceToPolylineMeters({ latitude: 12.9800, longitude: 77.59644 }, sampleRoute);
    assert.ok(info.distanceMeters > 190 && info.distanceMeters < 210, `Expected ~200m offset, got ${info.distanceMeters}`);
  });

  console.log('\n=======================================================');
  console.log(`  Results: ${passed} passed, ${failed} failed (0 real SMS sent)`);
  console.log('=======================================================\n');

  try {
    await admin.app().delete();
  } catch {
    // Ignore cleanup errors
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
