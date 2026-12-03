// Automated Phase 2 Verification Suite for SafeNest
// Tests Hosting /track portal, RTDB security rules, link revocation, SOS & Journey dispatch,
// honest delivery states (mock dry-run, zero real SMS), duplicate prevention, and overdue sweeps.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const admin = require('../functions/node_modules/firebase-admin');
const {
  applyTwilioStatusUpdate,
  buildAlertMessage,
  dispatchAlertNotifications,
  runOverdueCheckSweep,
  selectEligibleContacts,
  validateShareOwnership,
  verifyTwilioSignature,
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
  console.log('  SafeNest Phase 2 Automated Verification Suite');
  console.log('=======================================================\n');

  const ownerUid = 'user_phase2_owner';
  const otherUid = 'user_phase2_intruder';
  const shareId = `sn_p2_${crypto.randomBytes(12).toString('hex')}`;
  const now = Date.now();

  // 1. Firebase Hosting Portal (/track)
  await test('Hosting serves landing page at / and tracking portal at /track with no embedded secrets', async () => {
    const homeRes = await fetch(`${HOSTING_URL}/`);
    assert.equal(homeRes.status, 200, 'Expected HTTP 200 for /');
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /SafeNest/i);

    const trackRes = await fetch(`${HOSTING_URL}/track?id=${shareId}`);
    assert.equal(trackRes.status, 200, 'Expected HTTP 200 for /track rewrite');
    const trackHtml = await trackRes.text();
    assert.match(trackHtml, /EventSource/);
    assert.match(trackHtml, /leaflet/i);
    assert.match(trackHtml, /revoked/i);
    assert.equal(/TWILIO_AUTH_TOKEN|service_account|private_key/i.test(trackHtml), false);
  });

  // 2. Security rules for Phase 2 collections
  await test('Unauthorized users cannot read/write /server_dispatch_locks, /server_overdue_watches, or /server_twilio_sid_map', async () => {
    for (const serverPath of [
      '/server_dispatch_locks/lock1',
      '/server_overdue_watches/watch1',
      '/server_twilio_sid_map/SM123',
    ]) {
      const writeAnon = await dbRest({ path: serverPath, method: 'PUT', data: { test: true } });
      assert.equal(writeAnon.ok, false, `Anon write to ${serverPath} should fail`);
      const writeAuth = await dbRest({ path: serverPath, method: 'PUT', uid: ownerUid, data: { test: true } });
      assert.equal(writeAuth.ok, false, `Client write to ${serverPath} should fail`);
      const readAuth = await dbRest({ path: serverPath, method: 'GET', uid: ownerUid });
      assert.equal(readAuth.ok, false, `Client read to ${serverPath} should fail`);
    }
  });

  await test('User-scoped safety_watches and alert_dispatches allow owner only and reject cross-user access', async () => {
    const validWatch = {
      id: 'w_valid_1',
      userId: ownerUid,
      shareId,
      etaTimestamp: now + 900000,
      status: 'active',
      createdAt: now,
    };
    const ownerWrite = await dbRest({
      path: `/users/${ownerUid}/safety_watches/w_valid_1`,
      method: 'PUT',
      uid: ownerUid,
      data: validWatch,
    });
    assert.equal(ownerWrite.ok, true, `Owner write failed: ${JSON.stringify(ownerWrite.body)}`);

    const intruderRead = await dbRest({
      path: `/users/${ownerUid}/safety_watches/w_valid_1`,
      method: 'GET',
      uid: otherUid,
    });
    assert.equal(intruderRead.ok, false);

    const invalidWatch = await dbRest({
      path: `/users/${ownerUid}/safety_watches/w_bad`,
      method: 'PUT',
      uid: ownerUid,
      data: { id: 'w_bad', userId: ownerUid, etaTimestamp: 'not-a-number', status: 'bogus' },
    });
    assert.equal(invalidWatch.ok, false, 'Schema validation must reject invalid safety_watch');
  });

  // 3. Tracking portal live_locations access & immediate revocation
  await test('Tracking portal bearer link grants access while active and rejects immediately when revoked', async () => {
    const createRes = await dbRest({
      path: `/live_locations/${shareId}`,
      method: 'PUT',
      uid: ownerUid,
      data: {
        id: shareId,
        userId: ownerUid,
        userName: 'Ananya',
        status: 'active',
        latitude: 12.9716,
        longitude: 77.5946,
        accuracy: 12,
        startedAt: now,
        updatedAt: now,
        journey: {
          journeyName: 'Airport Cab',
          pickup: 'Indiranagar',
          destination: 'BLR Terminal 2',
          driverName: 'Ramesh',
          driverPhone: '+919800000001',
          vehiclePlate: 'KA01AB1234',
          vehicleModel: 'Swift Dzire',
          rideReference: 'UBER-9921',
          expectedDurationMinutes: 45,
          etaTimestamp: now + 45 * 60 * 1000,
        },
        trail: [{ latitude: 12.9716, longitude: 77.5946, accuracy: 12, timestamp: now }],
      },
    });
    assert.equal(createRes.ok, true, `Session creation failed: ${JSON.stringify(createRes.body)}`);

    const rootList = await dbRest({ path: '/live_locations', method: 'GET' });
    assert.equal(rootList.ok, false, 'Root /live_locations must reject directory listing');

    const bearerRead = await dbRest({ path: `/live_locations/${shareId}`, method: 'GET' });
    assert.equal(bearerRead.ok, true);
    assert.equal(bearerRead.body.journey.vehiclePlate, 'KA01AB1234');
    assert.equal(bearerRead.body.journey.driverName, 'Ramesh');

    const owns = await validateShareOwnership(adminDb, shareId, ownerUid);
    assert.ok(owns);
    const otherOwns = await validateShareOwnership(adminDb, shareId, otherUid);
    assert.equal(otherOwns, null);

    const revokeRes = await dbRest({
      path: `/live_locations/${shareId}`,
      method: 'PATCH',
      uid: ownerUid,
      data: {
        status: 'revoked',
        isSOS: false,
        latitude: 0,
        longitude: 0,
        trail: null,
        journey: null,
        updatedAt: Date.now(),
      },
    });
    assert.equal(revokeRes.ok, true, `Revocation failed: ${JSON.stringify(revokeRes.body)}`);

    const afterRevoke = await dbRest({ path: `/live_locations/${shareId}`, method: 'GET' });
    assert.equal(afterRevoke.ok, false, 'Revoked tracking link must immediately reject reads');
  });

  // 4. Contact selection & message construction
  await test('selectEligibleContacts filters by explicit selection, SOS toggle, and phone deduplication', async () => {
    const saved = [
      { id: 'c1', name: 'Mom', phone: '+91 98765 43210', selectedForSOS: true },
      { id: 'c2', name: 'Mom Work', phone: '+919876543210', selectedForSOS: true }, // duplicate phone
      { id: 'c3', name: 'Sister', phone: '+919111122222', selectedForSOS: false },
      { id: 'c4', name: 'Roommate', phone: '+919333344444', selectedForSOS: true },
    ];
    const defaultEligible = selectEligibleContacts(saved);
    assert.deepEqual(
      defaultEligible.map((c) => c.id),
      ['c1', 'c4']
    );

    const explicitEligible = selectEligibleContacts(saved, ['c3', 'c4']);
    assert.deepEqual(
      explicitEligible.map((c) => c.id),
      ['c3', 'c4']
    );
  });

  await test('buildAlertMessage formats SOS, Journey cab details, Overdue, Arrival, and Cancelled messages', async () => {
    const trackingUrl = `https://safenest-98008.firebaseapp.com/track?id=${shareId}`;
    const sosMsg = buildAlertMessage({
      type: 'sos',
      userName: 'Ananya',
      trackingUrl,
      coords: { latitude: 12.9716, longitude: 77.5946 },
      timestamp: now,
    });
    assert.match(sosMsg, /EMERGENCY SafeNest SOS/);
    assert.match(sosMsg, /12\.97160, 77\.59460/);
    assert.match(sosMsg, new RegExp(shareId));

    const journeyMsg = buildAlertMessage({
      type: 'journey',
      userName: 'Ananya',
      trackingUrl,
      coords: { latitude: 12.9716, longitude: 77.5946 },
      timestamp: now,
      journey: {
        journeyName: 'Night Cab',
        pickup: 'Office',
        destination: 'Home',
        vehiclePlate: 'KA01AB1234',
        vehicleModel: 'Swift Dzire',
        driverName: 'Ramesh',
        driverPhone: '+919800000001',
        rideReference: 'OLA-551',
        etaTimestamp: now + 1800000,
        notes: 'Front gate entry',
      },
    });
    assert.match(journeyMsg, /KA01AB1234/);
    assert.match(journeyMsg, /Ramesh/);
    assert.match(journeyMsg, /OLA-551/);
    assert.match(journeyMsg, /Front gate entry/);

    const overdueMsg = buildAlertMessage({
      type: 'overdue',
      userName: 'Ananya',
      trackingUrl,
      coords: { latitude: 12.9716, longitude: 77.5946 },
      timestamp: now,
      journey: { destination: 'Home', vehiclePlate: 'KA01AB1234', driverName: 'Ramesh' },
    });
    assert.match(overdueMsg, /Overdue Watch/i);
    assert.match(overdueMsg, /KA01AB1234/);

    const arrivalMsg = buildAlertMessage({ type: 'arrival', userName: 'Ananya', timestamp: now, journey: { destination: 'Home' } });
    assert.match(arrivalMsg, /safe arrival at Home/i);

    const cancelMsg = buildAlertMessage({ type: 'cancelled', userName: 'Ananya', timestamp: now });
    assert.match(cancelMsg, /cancelled the emergency alert/i);
  });

  // 5. Honest delivery tracking, dry-run mock dispatch, duplicate prevention & webhook upgrade
  await test('Dispatch reports honest unconfigured state when Twilio secrets are absent (no fake delivery)', async () => {
    const res = await dispatchAlertNotifications({
      db: adminDb,
      uid: ownerUid,
      dispatchId: 'dp_unconf_1',
      shareId,
      type: 'sos',
      idempotencyKey: 'sos_unconf_1',
      contacts: [{ id: 'c1', name: 'Mom', phone: '+919876543210', normalizedPhone: '+919876543210' }],
      message: 'Test unconfigured SOS',
      sender: null,
    });
    assert.equal(res.overallStatus, 'provider_unconfigured');
    assert.equal(res.recipients.c1.status, 'failed');
  });

  await test('Dispatch records sent (not delivered), blocks duplicate idempotencyKey, and upgrades on signed webhook', async () => {
    let mockCallCount = 0;
    const mockSender = async ({ to }) => {
      mockCallCount += 1;
      if (to === '+910000000000') {
        return { ok: false, error: 'Simulated carrier rejection' };
      }
      return { ok: true, sid: `SM_TEST_${mockCallCount}` };
    };

    const contacts = [
      { id: 'c1', name: 'Mom', phone: '+919876543210', normalizedPhone: '+919876543210' },
      { id: 'c2', name: 'Invalid', phone: '+910000000000', normalizedPhone: '+910000000000' },
    ];

    const first = await dispatchAlertNotifications({
      db: adminDb,
      uid: ownerUid,
      dispatchId: 'dp_dryrun_1',
      shareId,
      type: 'sos',
      idempotencyKey: 'sos_lock_unique_1',
      contacts,
      message: 'Test dry-run SOS',
      sender: mockSender,
      providerMode: 'dry_run',
    });

    assert.equal(first.duplicate, false);
    assert.equal(first.overallStatus, 'partially_failed');
    assert.equal(first.recipients.c1.status, 'sent');
    assert.equal(first.recipients.c2.status, 'failed');
    assert.equal(mockCallCount, 2);

    // Duplicate retry with same idempotencyKey must be rejected without calling sender
    const duplicate = await dispatchAlertNotifications({
      db: adminDb,
      uid: ownerUid,
      dispatchId: 'dp_dryrun_1_retry',
      shareId,
      type: 'sos',
      idempotencyKey: 'sos_lock_unique_1',
      contacts,
      message: 'Duplicate SOS attempt',
      sender: mockSender,
      providerMode: 'dry_run',
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.overallStatus, 'duplicate_prevented');
    assert.equal(mockCallCount, 2, 'Duplicate dispatch must not call SMS sender again');

    // Verify signed Twilio status callback transitions c1 from sent -> delivered
    const webhookUrl = 'https://us-central1-safenest-98008.cloudfunctions.net/twilioStatusWebhook';
    const webhookParams = { MessageSid: 'SM_TEST_1', MessageStatus: 'delivered' };
    const authToken = 'test_webhook_secret_token';
    const sortedData = webhookUrl + 'MessageSidSM_TEST_1MessageStatusdelivered';
    const validSig = crypto.createHmac('sha1', authToken).update(sortedData, 'utf8').digest('base64');

    assert.equal(verifyTwilioSignature(webhookUrl, webhookParams, validSig, authToken), true);
    assert.equal(verifyTwilioSignature(webhookUrl, webhookParams, 'bad-signature', authToken), false);

    const updated = await applyTwilioStatusUpdate({
      db: adminDb,
      messageSid: 'SM_TEST_1',
      messageStatus: 'delivered',
    });
    assert.equal(updated, true);

    const recipientSnap = await adminDb
      .ref(`users/${ownerUid}/alert_dispatches/dp_dryrun_1/recipients/c1`)
      .get();
    assert.equal(recipientSnap.val().status, 'delivered');
  });

  // 6. Overdue check-in workflow (operating when app is closed) + repeat sweep dedupe
  await test('Overdue sweep escalates expired active watch to SOS once, spares future & arrived watches', async () => {
    const overdueShareId = `sn_overdue_${crypto.randomBytes(8).toString('hex')}`;
    const overdueWatchId = 'watch_overdue_1';
    const futureWatchId = 'watch_future_2';
    const arrivedWatchId = 'watch_arrived_3';

    await adminDb.ref(`users/${ownerUid}/contacts`).set([
      { id: 'c1', name: 'Mom', phone: '+919876543210', selectedForSOS: true },
    ]);

    await adminDb.ref(`live_locations/${overdueShareId}`).set({
      id: overdueShareId,
      userId: ownerUid,
      userName: 'Ananya',
      status: 'active',
      latitude: 12.975,
      longitude: 77.601,
      accuracy: 10,
      startedAt: now - 3600000,
      updatedAt: now - 60000,
      isSOS: false,
    });

    await adminDb.ref(`users/${ownerUid}/safety_watches/${overdueWatchId}`).set({
      id: overdueWatchId,
      userId: ownerUid,
      shareId: overdueShareId,
      etaTimestamp: now - 30000, // already past due
      status: 'active',
      selectedContactIds: ['c1'],
      createdAt: now - 3600000,
    });

    await adminDb.ref('server_overdue_watches').set({
      [overdueWatchId]: {
        id: overdueWatchId,
        userId: ownerUid,
        userName: 'Ananya',
        shareId: overdueShareId,
        etaTimestamp: now - 30000,
        status: 'active',
        selectedContactIds: ['c1'],
        journey: { destination: 'Home', vehiclePlate: 'KA01ZZ0001' },
      },
      [futureWatchId]: {
        id: futureWatchId,
        userId: ownerUid,
        shareId: overdueShareId,
        etaTimestamp: now + 600000,
        status: 'active',
        selectedContactIds: ['c1'],
      },
      [arrivedWatchId]: {
        id: arrivedWatchId,
        userId: ownerUid,
        shareId: overdueShareId,
        etaTimestamp: now - 60000,
        status: 'arrived',
        selectedContactIds: ['c1'],
      },
    });

    const sentMessages = [];
    const dryRunSender = async (payload) => {
      sentMessages.push(payload);
      return { ok: true, sid: `SM_OVERDUE_${sentMessages.length}` };
    };

    const sweep1 = await runOverdueCheckSweep({ db: adminDb, nowMs: now, sender: dryRunSender });
    assert.equal(sweep1.checked, 2); // overdueWatch + futureWatch
    assert.equal(sweep1.escalated, 1);
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].body, /KA01ZZ0001/);

    const promotedSession = (await adminDb.ref(`live_locations/${overdueShareId}`).get()).val();
    assert.equal(promotedSession.status, 'sos');
    assert.equal(promotedSession.isSOS, true);

    const watchAfter = (await adminDb.ref(`users/${ownerUid}/safety_watches/${overdueWatchId}`).get()).val();
    assert.equal(watchAfter.status, 'overdue');

    // Repeat sweep must not escalate again or resend SMS
    const sweep2 = await runOverdueCheckSweep({ db: adminDb, nowMs: now + 60000, sender: dryRunSender });
    assert.equal(sweep2.escalated, 0);
    assert.equal(sentMessages.length, 1);
  });

  console.log('\n=======================================================');
  console.log(`  Results: ${passed} passed, ${failed} failed (0 real SMS sent)`);
  console.log('=======================================================\n');

  try {
    await admin.app().delete();
  } catch {
    // Ignore cleanup errors on exit
  }

  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
