const admin = require('firebase-admin');
const { onRequest } = require('firebase-functions/v2/https');
const { onValueCreated, onValueWritten } = require('firebase-functions/v2/database');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');

const {
  applyTwilioStatusUpdate,
  buildAlertMessage,
  createTwilioSenderFromEnv,
  dispatchAlertNotifications,
  runOverdueCheckSweep,
  selectEligibleContacts,
  validateShareOwnership,
  verifyTwilioSignature,
} = require('./dispatch-core');

if (!admin.apps.length) {
  admin.initializeApp();
}

const twilioAccountSid = defineSecret('TWILIO_ACCOUNT_SID');
const twilioAuthToken = defineSecret('TWILIO_AUTH_TOKEN');
const twilioFromNumber = defineSecret('TWILIO_FROM_NUMBER');

const TRACKING_BASE_URL = 'https://safenest-98008.firebaseapp.com/track';

function getSender() {
  return createTwilioSenderFromEnv({
    TWILIO_ACCOUNT_SID: twilioAccountSid.value() || process.env.TWILIO_ACCOUNT_SID,
    TWILIO_AUTH_TOKEN: twilioAuthToken.value() || process.env.TWILIO_AUTH_TOKEN,
    TWILIO_FROM_NUMBER: twilioFromNumber.value() || process.env.TWILIO_FROM_NUMBER,
    TWILIO_STATUS_CALLBACK_URL: process.env.TWILIO_STATUS_CALLBACK_URL || '',
  });
}

/**
 * Authenticated HTTPS endpoint for dispatching SOS, Journey, Safe Arrival, or Cancellation alerts.
 * Validates Firebase ID token, live_locations ownership, saved contacts, and idempotency lock.
 */
exports.requestEmergencyDispatch = onRequest(
  {
    cors: true,
    secrets: [twilioAccountSid, twilioAuthToken, twilioFromNumber],
  },
  async (req, res) => {
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    try {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!token) {
        res.status(401).json({ error: 'Missing Firebase Auth Bearer token' });
        return;
      }

      const decoded = await admin.auth().verifyIdToken(token);
      const uid = decoded.uid;

      const {
        dispatchId,
        shareId,
        type = 'sos',
        idempotencyKey,
        selectedContactIds,
        journey,
      } = req.body || {};

      if (!dispatchId || !shareId || !idempotencyKey) {
        res.status(400).json({ error: 'dispatchId, shareId, and idempotencyKey are required' });
        return;
      }

      const db = admin.database();
      const session = await validateShareOwnership(db, shareId, uid);
      if (!session) {
        res.status(403).json({ error: 'Forbidden: tracking session not found or not owned by user' });
        return;
      }

      const contactsSnap = await db.ref(`users/${uid}/contacts`).get();
      const savedContacts = contactsSnap.exists() ? Object.values(contactsSnap.val() || {}) : [];
      const eligibleContacts = selectEligibleContacts(savedContacts, selectedContactIds);
      const trackingUrl = `${TRACKING_BASE_URL}?id=${encodeURIComponent(shareId)}`;

      const message = buildAlertMessage({
        type,
        userName: session.userName || decoded.email || 'SafeNest User',
        trackingUrl,
        coords: { latitude: session.latitude, longitude: session.longitude },
        timestamp: session.updatedAt || Date.now(),
        journey: journey || session.journey || null,
      });

      const result = await dispatchAlertNotifications({
        db,
        uid,
        dispatchId,
        shareId,
        type,
        idempotencyKey,
        contacts: eligibleContacts,
        message,
        sender: getSender(),
      });

      res.status(200).json(result);
    } catch (err) {
      res.status(500).json({ error: err && err.message ? err.message : 'Internal dispatch error' });
    }
  }
);

/**
 * Backup RTDB trigger if an SOS live_locations session is created directly without the HTTPS endpoint.
 * Shares the exact same idempotencyKey (`sos:${shareId}`) so duplicates are prevented.
 */
exports.onSosSessionCreated = onValueCreated(
  {
    ref: '/live_locations/{shareId}',
    secrets: [twilioAccountSid, twilioAuthToken, twilioFromNumber],
  },
  async (event) => {
    const session = event.data.val();
    const shareId = event.params.shareId;
    if (!session || session.status !== 'sos' || !session.userId) {
      return;
    }

    const db = admin.database();
    const contactsSnap = await db.ref(`users/${session.userId}/contacts`).get();
    const savedContacts = contactsSnap.exists() ? Object.values(contactsSnap.val() || {}) : [];
    const eligibleContacts = selectEligibleContacts(savedContacts, null);
    if (eligibleContacts.length === 0) return;

    const trackingUrl = `${TRACKING_BASE_URL}?id=${encodeURIComponent(shareId)}`;
    const message = buildAlertMessage({
      type: 'sos',
      userName: session.userName || 'SafeNest User',
      trackingUrl,
      coords: { latitude: session.latitude, longitude: session.longitude },
      timestamp: session.startedAt || Date.now(),
      journey: session.journey || null,
    });

    await dispatchAlertNotifications({
      db,
      uid: session.userId,
      dispatchId: `dp_sos_${shareId}`,
      shareId,
      type: 'sos',
      idempotencyKey: `sos:${shareId}`,
      contacts: eligibleContacts,
      message,
      sender: getSender(),
    });
  }
);

/**
 * Mirrors user-owned safety_watches into server-only /server_overdue_watches for background escalation.
 */
exports.syncSafetyWatchIndex = onValueWritten(
  '/users/{uid}/safety_watches/{watchId}',
  async (event) => {
    const { uid, watchId } = event.params;
    const db = admin.database();
    const serverRef = db.ref(`server_overdue_watches/${watchId}`);
    const afterVal = event.data.after.val();

    if (!afterVal || afterVal.status === 'arrived' || afterVal.status === 'cancelled') {
      await serverRef.remove();
      return;
    }

    await serverRef.set({
      ...afterVal,
      id: watchId,
      userId: uid,
    });
  }
);

/**
 * Scheduled 1-minute overdue safety watch sweep (also operable via Cloud Tasks on Blaze).
 */
exports.processOverdueWatches = onSchedule(
  {
    schedule: 'every 1 minutes',
    secrets: [twilioAccountSid, twilioAuthToken, twilioFromNumber],
  },
  async () => {
    await runOverdueCheckSweep({
      db: admin.database(),
      nowMs: Date.now(),
      sender: getSender(),
      trackingBaseUrl: TRACKING_BASE_URL,
    });
  }
);

/**
 * Signed Twilio status callback webhook to confirm actual SMS delivery.
 */
exports.twilioStatusWebhook = onRequest(
  {
    secrets: [twilioAuthToken],
  },
  async (req, res) => {
    const authToken = twilioAuthToken.value() || process.env.TWILIO_AUTH_TOKEN;
    const signature = req.headers['x-twilio-signature'];
    const fullUrl = process.env.TWILIO_STATUS_CALLBACK_URL || `${req.protocol}://${req.get('host')}${req.originalUrl}`;

    if (authToken && !verifyTwilioSignature(fullUrl, req.body, signature, authToken)) {
      res.status(403).send('Invalid Twilio signature');
      return;
    }

    const { MessageSid, MessageStatus, ErrorMessage } = req.body || {};
    await applyTwilioStatusUpdate({
      db: admin.database(),
      messageSid: MessageSid,
      messageStatus: MessageStatus,
      errorMessage: ErrorMessage,
    });

    res.status(200).send('OK');
  }
);
