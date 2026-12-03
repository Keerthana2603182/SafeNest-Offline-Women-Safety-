const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');

function sanitizeKey(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function normalizePhone(phone) {
  return String(phone || '').trim().replace(/[\s()-]/g, '');
}

/**
 * Selects eligible contacts by intersecting requested contact IDs (if provided)
 * with the user's saved Safe Circle contacts, enforcing selection flags and deduplicating phones.
 */
function selectEligibleContacts(savedContacts, selectedContactIds) {
  if (!Array.isArray(savedContacts) || savedContacts.length === 0) {
    return [];
  }

  const hasExplicitSelection = Array.isArray(selectedContactIds) && selectedContactIds.length > 0;
  const selectedSet = hasExplicitSelection ? new Set(selectedContactIds.map(String)) : null;
  const seenPhones = new Set();
  const eligible = [];

  for (const contact of savedContacts) {
    if (!contact || !contact.phone) continue;
    const id = String(contact.id || '');
    if (selectedSet) {
      if (!selectedSet.has(id)) continue;
    } else if (contact.selectedForSOS === false) {
      continue;
    }

    const normalized = normalizePhone(contact.phone);
    if (normalized.length < 5 || seenPhones.has(normalized)) continue;
    seenPhones.add(normalized);

    eligible.push({
      id: id || normalized,
      name: String(contact.name || 'Trusted Contact').trim(),
      phone: String(contact.phone).trim(),
      normalizedPhone: normalized,
    });
  }

  return eligible;
}

/**
 * Builds an emergency, journey, overdue, safe-arrival, or cancellation alert message.
 */
function buildAlertMessage({
  type,
  userName = 'SafeNest User',
  trackingUrl,
  coords,
  timestamp,
  journey,
  deviationMeters,
}) {
  const timeText = timestamp ? new Date(timestamp).toLocaleString('en-IN', { hour12: true }) : new Date().toLocaleString('en-IN', { hour12: true });
  const locText =
    coords && typeof coords.latitude === 'number' && typeof coords.longitude === 'number'
      ? `Location: ${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)} (https://maps.google.com/?q=${coords.latitude},${coords.longitude})`
      : 'Location: GPS fix pending';

  if (type === 'journey' && journey) {
    const parts = [
      `SafeNest Journey Alert (${userName}):`,
      `Trip: ${journey.journeyName || 'Transit'} from ${journey.pickup || 'Current Location'} to ${journey.destination || 'Destination'}.`,
    ];
    if (journey.vehiclePlate || journey.vehicleModel) {
      parts.push(`Vehicle: ${[journey.vehiclePlate, journey.vehicleModel].filter(Boolean).join(' - ')}.`);
    }
    if (journey.driverName || journey.driverPhone) {
      parts.push(`Driver: ${[journey.driverName, journey.driverPhone].filter(Boolean).join(' / ')}.`);
    }
    if (journey.rideReference) {
      parts.push(`Booking Ref: ${journey.rideReference}.`);
    }
    if (journey.etaTimestamp) {
      parts.push(`ETA: ${new Date(journey.etaTimestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}.`);
    }
    if (journey.notes) {
      parts.push(`Notes: ${journey.notes}.`);
    }
    parts.push(locText);
    if (trackingUrl) parts.push(`Live Track: ${trackingUrl}`);
    return parts.join(' ');
  }

  if (type === 'deviation') {
    const dist = Number(deviationMeters ?? (journey && journey.deviationMeters));
    const distText = Number.isFinite(dist) && dist > 0 ? `${Math.round(dist)}m off planned route` : 'significant route deviation';
    const tripSummary = journey
      ? `Route: ${journey.pickup || 'Start'} -> ${journey.destination || 'Destination'}. Vehicle: ${journey.vehiclePlate || 'N/A'}. Driver: ${journey.driverName || 'N/A'} ${journey.driverPhone || ''}.`
      : '';
    return `URGENT SafeNest Route Deviation (${userName}) at ${timeText}: User is ${distText} and did not confirm safety. ${tripSummary} ${locText}. Live Track: ${trackingUrl || ''}`.trim();
  }

  if (type === 'overdue') {
    const tripSummary = journey
      ? `Destination: ${journey.destination || 'Unknown'}. Vehicle: ${journey.vehiclePlate || 'N/A'}. Driver: ${journey.driverName || 'N/A'} ${journey.driverPhone || ''}.`
      : '';
    return `URGENT SafeNest Overdue Watch: ${userName} did not check in before their expected arrival (${timeText}). ${tripSummary} ${locText}. Live Track: ${trackingUrl || ''}`.trim();
  }

  if (type === 'arrival') {
    const dest = journey && journey.destination ? ` at ${journey.destination}` : '';
    return `SafeNest Update: ${userName} confirmed safe arrival${dest} at ${timeText}.`;
  }

  if (type === 'cancelled') {
    return `SafeNest Update: ${userName} cancelled the emergency alert at ${timeText} and revoked the live tracking link.`;
  }

  // Default: SOS (include real active journey/vehicle details when provided)
  if (journey) {
    const tripParts = [];
    if (journey.destination) {
      tripParts.push(
        journey.pickup
          ? `Trip: ${journey.journeyName || 'Journey'} (${journey.pickup} -> ${journey.destination}).`
          : `Destination: ${journey.destination}.`
      );
    }
    if (journey.vehiclePlate || journey.vehicleModel) {
      tripParts.push(`Vehicle: ${[journey.vehiclePlate, journey.vehicleModel].filter(Boolean).join(' - ')}.`);
    }
    if (journey.driverName || journey.driverPhone) {
      tripParts.push(`Driver: ${[journey.driverName, journey.driverPhone].filter(Boolean).join(' / ')}.`);
    }
    if (journey.rideReference) {
      tripParts.push(`Ride Ref: ${journey.rideReference}.`);
    }
    const tripDetail = tripParts.length > 0 ? ` ${tripParts.join(' ')}` : '';
    return `EMERGENCY SafeNest SOS (${userName}) — Last GPS update: ${timeText}! I need help. ${locText}.${tripDetail} Live Track: ${trackingUrl || ''}`.trim();
  }

  return `EMERGENCY SafeNest SOS (${userName}) — Last GPS update: ${timeText}! I need help. ${locText}. Live Track: ${trackingUrl || ''}`.trim();
}

/**
 * Acquires an atomic server-side idempotency lock to prevent duplicate notifications.
 */
async function acquireDispatchLock(db, idempotencyKey) {
  const safeKey = sanitizeKey(idempotencyKey);
  if (!safeKey) return false;
  const lockRef = db.ref(`server_dispatch_locks/${safeKey}`);
  const result = await lockRef.transaction((current) => {
    if (current !== null) {
      return; // Abort transaction: lock already acquired
    }
    return {
      key: idempotencyKey,
      acquiredAt: Date.now(),
    };
  });
  return Boolean(result.committed);
}

/**
 * Validates that a live_locations session belongs to the authenticated user.
 */
async function validateShareOwnership(db, shareId, uid) {
  if (!shareId || !uid) return null;
  const snap = await db.ref(`live_locations/${shareId}`).get();
  if (!snap.exists()) return null;
  const session = snap.val();
  if (!session || session.userId !== uid) return null;
  return session;
}

/**
 * Creates a Twilio REST sender when server secrets are configured.
 * Returns null if provider secrets are missing so callers report honest unconfigured state.
 */
function createTwilioSenderFromEnv(env = process.env) {
  const sid = env.TWILIO_ACCOUNT_SID;
  const token = env.TWILIO_AUTH_TOKEN;
  const from = env.TWILIO_FROM_NUMBER;
  const statusCallback = env.TWILIO_STATUS_CALLBACK_URL || '';

  if (!sid || !token || !from) {
    return null;
  }

  return async function sendTwilioSms({ to, body }) {
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const form = new URLSearchParams({
      To: to,
      From: from,
      Body: body,
    });
    if (statusCallback) {
      form.set('StatusCallback', statusCallback);
    }

    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error: json.message || `Twilio HTTP ${res.status}`,
      };
    }

    return {
      ok: true,
      sid: json.sid || null,
      status: 'sent', // API accepted only; delivery confirmed later via webhook
    };
  };
}

/**
 * Dispatches emergency/journey/overdue notifications with idempotency lock and
 * honest per-recipient delivery tracking (pending -> sent / failed; delivered only via webhook).
 */
async function dispatchAlertNotifications({
  db,
  uid,
  dispatchId,
  shareId,
  type,
  idempotencyKey,
  contacts,
  message,
  sender,
  providerMode = 'twilio',
}) {
  const now = Date.now();
  const locked = await acquireDispatchLock(db, idempotencyKey);
  if (!locked) {
    return {
      duplicate: true,
      dispatchId,
      overallStatus: 'duplicate_prevented',
      recipients: {},
    };
  }

  const recipients = {};
  for (const c of contacts) {
    recipients[c.id] = {
      contactId: c.id,
      name: c.name,
      phone: c.phone,
      status: 'pending',
      updatedAt: now,
    };
  }

  const dispatchRef = db.ref(`users/${uid}/alert_dispatches/${dispatchId}`);
  await dispatchRef.set({
    id: dispatchId,
    shareId,
    userId: uid,
    type,
    idempotencyKey,
    createdAt: now,
    messagePreview: message,
    providerMode: sender ? providerMode : 'unconfigured',
    overallStatus: contacts.length === 0 ? 'failed' : 'pending',
    recipients,
  });

  if (contacts.length === 0) {
    return {
      duplicate: false,
      dispatchId,
      overallStatus: 'failed',
      error: 'No selected emergency contacts available.',
      recipients,
    };
  }

  if (!sender) {
    const failedReason = 'Automated SMS backend not configured (requires Firebase Blaze plan + Twilio credentials). Use manual SMS fallback.';
    for (const c of contacts) {
      recipients[c.id] = {
        ...recipients[c.id],
        status: 'failed',
        error: failedReason,
        updatedAt: Date.now(),
      };
    }
    await dispatchRef.update({
      overallStatus: 'provider_unconfigured',
      providerMode: 'unconfigured',
      recipients,
    });
    return {
      duplicate: false,
      dispatchId,
      overallStatus: 'provider_unconfigured',
      recipients,
    };
  }

  let sentCount = 0;
  let failedCount = 0;

  for (const c of contacts) {
    try {
      const res = await sender({ to: c.normalizedPhone || c.phone, body: message });
      if (res && res.ok) {
        sentCount += 1;
        recipients[c.id] = {
          ...recipients[c.id],
          status: 'sent', // Accepted by carrier/API; delivered requires webhook confirmation
          providerSid: res.sid || null,
          updatedAt: Date.now(),
        };
        if (res.sid) {
          await db.ref(`server_twilio_sid_map/${sanitizeKey(res.sid)}`).set({
            uid,
            dispatchId,
            contactId: c.id,
            createdAt: Date.now(),
          });
        }
      } else {
        failedCount += 1;
        recipients[c.id] = {
          ...recipients[c.id],
          status: 'failed',
          error: (res && res.error) || 'Provider rejected SMS request',
          updatedAt: Date.now(),
        };
      }
    } catch (err) {
      failedCount += 1;
      recipients[c.id] = {
        ...recipients[c.id],
        status: 'failed',
        error: err && err.message ? err.message : 'SMS send error',
        updatedAt: Date.now(),
      };
    }
  }

  const overallStatus =
    sentCount > 0 && failedCount === 0
      ? 'accepted'
      : sentCount > 0
      ? 'partially_failed'
      : 'failed';

  await dispatchRef.update({
    overallStatus,
    recipients,
  });

  return {
    duplicate: false,
    dispatchId,
    overallStatus,
    recipients,
  };
}

/**
 * Scans active safety watches and atomically escalates overdue check-ins,
 * operating even when the user's mobile app is closed.
 */
async function runOverdueCheckSweep({ db, nowMs = Date.now(), sender, trackingBaseUrl = 'https://safenest-98008.firebaseapp.com/track' }) {
  const watchesSnap = await db.ref('server_overdue_watches').get();
  if (!watchesSnap.exists()) {
    return { checked: 0, escalated: 0 };
  }

  const watches = watchesSnap.val() || {};
  let checked = 0;
  let escalated = 0;

  for (const [watchId, watch] of Object.entries(watches)) {
    if (!watch || watch.status !== 'active' || typeof watch.etaTimestamp !== 'number') {
      continue;
    }
    checked += 1;
    if (watch.etaTimestamp > nowMs) {
      continue;
    }

    // Atomic lock claim prevents duplicate escalations under concurrent sweeps/Cloud Tasks
    // without triggering RTDB SDK optimistic-null transaction abort.
    const claimed = await acquireDispatchLock(db, `overdue_claim_${watchId}`);
    if (!claimed) {
      continue;
    }

    const watchRef = db.ref(`server_overdue_watches/${watchId}`);
    const freshSnap = await watchRef.get();
    const freshWatch = freshSnap.exists() ? freshSnap.val() : null;
    if (!freshWatch || freshWatch.status !== 'active' || freshWatch.escalatedAt) {
      continue;
    }

    await watchRef.update({
      status: 'overdue',
      escalatedAt: nowMs,
    });

    escalated += 1;
    const { userId, shareId, selectedContactIds, journey } = watch;

    // Update user-scoped watch & active live_location session to SOS
    await db.ref(`users/${userId}/safety_watches/${watchId}`).update({
      status: 'overdue',
      escalatedAt: nowMs,
    });

    let coords = null;
    if (shareId) {
      const liveRef = db.ref(`live_locations/${shareId}`);
      const liveSnap = await liveRef.get();
      if (liveSnap.exists()) {
        const liveVal = liveSnap.val();
        if (liveVal && liveVal.status !== 'revoked') {
          coords = { latitude: liveVal.latitude, longitude: liveVal.longitude };
          await liveRef.update({
            status: 'sos',
            isSOS: true,
            escalatedAt: nowMs,
            updatedAt: nowMs,
          });
        }
      }
    }

    const contactsSnap = await db.ref(`users/${userId}/contacts`).get();
    const savedContacts = contactsSnap.exists() ? Object.values(contactsSnap.val() || {}) : [];
    const eligibleContacts = selectEligibleContacts(savedContacts, selectedContactIds);
    const trackingUrl = shareId ? `${trackingBaseUrl}?id=${encodeURIComponent(shareId)}` : '';

    const message = buildAlertMessage({
      type: 'overdue',
      userName: watch.userName || 'SafeNest User',
      trackingUrl,
      coords,
      timestamp: nowMs,
      journey,
    });

    await dispatchAlertNotifications({
      db,
      uid: userId,
      dispatchId: `dp_overdue_${watchId}`,
      shareId: shareId || '',
      type: 'overdue',
      idempotencyKey: `overdue:${watchId}`,
      contacts: eligibleContacts,
      message,
      sender,
    });
  }

  return { checked, escalated };
}

/**
 * Verifies Twilio X-Twilio-Signature HMAC-SHA1 header.
 */
function verifyTwilioSignature(url, params, signature, authToken) {
  if (!url || !signature || !authToken) return false;
  const keys = Object.keys(params || {}).sort();
  let data = url;
  for (const k of keys) {
    data += k + String(params[k]);
  }
  const expected = crypto.createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Processes a Twilio delivery status callback to upgrade a recipient from 'sent' to 'delivered' or 'failed'.
 */
async function applyTwilioStatusUpdate({ db, messageSid, messageStatus, errorMessage }) {
  if (!messageSid || !messageStatus) return false;
  const mapSnap = await db.ref(`server_twilio_sid_map/${sanitizeKey(messageSid)}`).get();
  if (!mapSnap.exists()) return false;

  const { uid, dispatchId, contactId } = mapSnap.val() || {};
  if (!uid || !dispatchId || !contactId) return false;

  let nextStatus = null;
  if (messageStatus === 'delivered') {
    nextStatus = 'delivered';
  } else if (messageStatus === 'failed' || messageStatus === 'undelivered') {
    nextStatus = 'failed';
  } else {
    return true; // Intermediate state (queued/sending/sent) keeps 'sent'
  }

  await db.ref(`users/${uid}/alert_dispatches/${dispatchId}/recipients/${contactId}`).update({
    status: nextStatus,
    error: nextStatus === 'failed' ? errorMessage || `Carrier status: ${messageStatus}` : null,
    updatedAt: Date.now(),
  });
  return true;
}

module.exports = {
  acquireDispatchLock,
  applyTwilioStatusUpdate,
  buildAlertMessage,
  createTwilioSenderFromEnv,
  dispatchAlertNotifications,
  runOverdueCheckSweep,
  sanitizeKey,
  selectEligibleContacts,
  validateShareOwnership,
  verifyTwilioSignature,
};
