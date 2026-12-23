import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  findTheatreAndScreen,
  getScreenSeatMap,
} from '../../shared/auditoriums';
import { buildSeatRows, LANGUAGE_TABS } from './api';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  BookingRecord,
  EmailNotificationStatus,
  LanguageCode,
  PricingConfig,
  SeatTier,
  UserProfile,
} from '../types';

export class SeatConflictError extends Error {
  status = 409;
  conflicts: string[];
  constructor(conflicts: string[]) {
    super(`Seat(s) ${conflicts.join(', ')} were just booked by someone else. Please pick other seats.`);
    this.conflicts = conflicts;
  }
}

interface FirestoreBookingDoc {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  userPhone?: string;
  movieId: number;
  movieTitle: string;
  language: LanguageCode;
  languageLabel: string;
  city: string;
  theatreId: string;
  theatreName: string;
  screenId?: string;
  screenLabel: string;
  date: string;
  time: string;
  showtimeKey: string;
  seatIds: string[];
  subtotal: number;
  convenienceFee: number;
  gst: number;
  total: number;
  paymentMethod: string;
  paymentRef: string;
  qrPayload: string;
  status: 'confirmed' | 'cancelled';
  notificationStatus: EmailNotificationStatus['status'];
  notificationMessage: string;
  createdAt?: Timestamp | string;
  updatedAt?: Timestamp | string;
}

const DEFAULT_PRICING: PricingConfig = {
  Silver: 180,
  Gold: 290,
  Recliner: 490,
  convenienceFeePerSeat: 30,
  gstRate: 0.18,
};

function sanitizeKeyPart(value: string): string {
  return value
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 32);
}

export function makeShowtimeKey(
  movieId: number,
  theatreId: string,
  date: string,
  time: string,
  screenId?: string
): string {
  const screenPart = screenId ? `_${sanitizeKeyPart(screenId)}` : '';
  const key = `${movieId}_${sanitizeKeyPart(theatreId)}${screenPart}_${sanitizeKeyPart(date)}_${sanitizeKeyPart(time)}`;
  return key.slice(0, 128);
}

function generateCode(prefix: string, bytes = 4): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  const hex = Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `${prefix}-${hex}`;
}

function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string') {
    return value;
  }
  return new Date().toISOString();
}

function buildSeatLookup(pricing: PricingConfig): Map<string, { tier: SeatTier; price: number }> {
  const map = new Map<string, { tier: SeatTier; price: number }>();
  for (const row of buildSeatRows(pricing)) {
    for (const s of row.seats) {
      map.set(s.id, { tier: s.tier, price: s.price });
    }
  }
  return map;
}

function mapDocToBooking(data: FirestoreBookingDoc, pricing: PricingConfig = DEFAULT_PRICING): BookingRecord {
  const resolved = data.screenId
    ? findTheatreAndScreen(data.city, data.theatreId, data.screenId)
    : null;
  const screenSeatMap = resolved ? getScreenSeatMap(resolved.screen) : null;
  const lookup = buildSeatLookup(resolved?.screen.pricing || pricing);
  const seatIds = Array.isArray(data.seatIds) ? data.seatIds : [];
  return {
    id: data.id,
    userId: data.userId,
    userName: data.userName,
    userEmail: data.userEmail,
    userPhone: data.userPhone,
    movieId: data.movieId,
    movieTitle: data.movieTitle,
    language: data.language,
    languageLabel: data.languageLabel,
    posterUrl: null,
    backdropUrl: null,
    city: data.city,
    theatreId: data.theatreId,
    theatreName: data.theatreName,
    screenId: data.screenId,
    screenLabel: data.screenLabel,
    date: data.date,
    time: data.time,
    showtimeKey: data.showtimeKey,
    seats: seatIds.map((id) => {
      const fromLayout = screenSeatMap?.get(id);
      if (fromLayout) {
        return { id, tier: fromLayout.tier, price: fromLayout.price };
      }
      const info = lookup.get(id) || { tier: 'Gold' as SeatTier, price: pricing.Gold };
      return { id, tier: info.tier, price: info.price };
    }),
    subtotal: data.subtotal,
    convenienceFee: data.convenienceFee,
    gst: data.gst,
    total: data.total,
    paymentMethod: data.paymentMethod,
    paymentRef: data.paymentRef,
    createdAt: timestampToIso(data.createdAt),
    qrPayload: data.qrPayload,
    emailNotification: {
      status: data.notificationStatus,
      message: data.notificationMessage,
    },
  };
}

export async function ensureUserProfile(
  firebaseUser: User,
  options?: { name?: string; phone?: string }
): Promise<UserProfile> {
  const uid = firebaseUser.uid;
  const email = (firebaseUser.email || '').trim().toLowerCase();
  const displayName = (options?.name || firebaseUser.displayName || email.split('@')[0] || 'Guest')
    .trim()
    .slice(0, 80);
  const cleanedPhone = options?.phone?.trim().slice(0, 20);
  const path = `users/${uid}/private/info`;
  const ref = doc(db, 'users', uid, 'private', 'info');

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      const existingName = typeof data.name === 'string' ? data.name : displayName;
      const existingPhone = typeof data.phone === 'string' && data.phone ? data.phone : undefined;
      const explicitName = options?.name?.trim().slice(0, 80);
      const needsName = Boolean(explicitName && explicitName !== existingName);
      const needsPhone = Boolean(cleanedPhone && cleanedPhone !== existingPhone);

      if (needsName || needsPhone) {
        const nextName = (explicitName || existingName).slice(0, 80);
        const nextPhone = (cleanedPhone || existingPhone || '').slice(0, 20);
        await updateDoc(ref, {
          name: nextName,
          phone: nextPhone,
          updatedAt: serverTimestamp(),
        });
        return {
          id: uid,
          name: nextName,
          email: typeof data.email === 'string' ? data.email : email,
          phone: nextPhone || undefined,
          createdAt: timestampToIso(data.createdAt),
          authProvider: 'firebase',
        };
      }

      return {
        id: uid,
        name: existingName,
        email: typeof data.email === 'string' ? data.email : email,
        phone: existingPhone,
        createdAt: timestampToIso(data.createdAt),
        authProvider: 'firebase',
      };
    }

    const payload: Record<string, unknown> = {
      uid,
      name: displayName,
      email,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (cleanedPhone) {
      payload.phone = cleanedPhone;
    }

    await setDoc(ref, payload);
    return {
      id: uid,
      name: displayName,
      email,
      phone: cleanedPhone || undefined,
      createdAt: new Date().toISOString(),
      authProvider: 'firebase',
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserPhone(user: UserProfile, phone: string): Promise<UserProfile> {
  const cleanedPhone = phone.trim().slice(0, 20);
  const path = `users/${user.id}/private/info`;
  const ref = doc(db, 'users', user.id, 'private', 'info');
  try {
    await updateDoc(ref, {
      name: user.name.slice(0, 80),
      phone: cleanedPhone,
      updatedAt: serverTimestamp(),
    });
    return {
      ...user,
      phone: cleanedPhone || undefined,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function getShowtimeBookedSeats(params: {
  movieId: number;
  theatreId: string;
  screenId?: string;
  date: string;
  time: string;
}): Promise<string[]> {
  const showtimeKey = makeShowtimeKey(
    params.movieId,
    params.theatreId,
    params.date,
    params.time,
    params.screenId
  );
  const path = `showtimes/${showtimeKey}`;
  try {
    const snap = await getDoc(doc(db, 'showtimes', showtimeKey));
    if (!snap.exists()) return [];
    const data = snap.data();
    return Array.isArray(data.bookedSeats) ? (data.bookedSeats as string[]) : [];
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function createFirestoreBooking(
  user: UserProfile,
  payload: {
    movieId: number;
    movieTitle: string;
    language: LanguageCode;
    city: string;
    theatreId: string;
    theatreName: string;
    screenId?: string;
    screenLabel: string;
    date: string;
    time: string;
    seats: string[];
    paymentMethod: string;
    snsConfigured: boolean;
  },
  pricing: PricingConfig = DEFAULT_PRICING
): Promise<BookingRecord> {
  const uniqueSeatIds = Array.from(new Set(payload.seats.map((s) => s.trim().toUpperCase()).filter(Boolean))).slice(0, 10);
  if (uniqueSeatIds.length === 0) {
    throw new Error('Select at least one seat.');
  }

  const resolved = payload.screenId
    ? findTheatreAndScreen(payload.city, payload.theatreId, payload.screenId)
    : null;
  const activePricing = resolved?.screen.pricing || pricing;
  const screenSeatMap = resolved ? getScreenSeatMap(resolved.screen) : null;
  const showtimeKey = makeShowtimeKey(
    payload.movieId,
    payload.theatreId,
    payload.date,
    payload.time,
    payload.screenId
  );
  const bookingId = generateCode('MM', 4);
  const paymentRef = generateCode('PAY', 5);
  const lookup = buildSeatLookup(activePricing);

  const subtotal = Number(
    uniqueSeatIds
      .reduce((sum, id) => sum + (screenSeatMap?.get(id)?.price ?? lookup.get(id)?.price ?? activePricing.Gold), 0)
      .toFixed(2)
  );
  const convenienceFee = Number((uniqueSeatIds.length * activePricing.convenienceFeePerSeat).toFixed(2));
  const gst = Number(((subtotal + convenienceFee) * activePricing.gstRate).toFixed(2));
  const total = Number((subtotal + convenienceFee + gst).toFixed(2));

  const languageLabel = LANGUAGE_TABS.find((t) => t.code === payload.language)?.label || 'Telugu';
  const qrPayload = JSON.stringify({
    app: 'MovieMagic',
    id: bookingId,
    movie: payload.movieTitle.slice(0, 60),
    date: payload.date,
    time: payload.time,
    seats: uniqueSeatIds,
    theatre: payload.theatreName.slice(0, 50),
  }).slice(0, 1000);

  const notificationStatus: EmailNotificationStatus['status'] = payload.snsConfigured
    ? 'subscribed_pending_confirmation'
    : 'missing_secrets';
  const notificationMessage = payload.snsConfigured
    ? 'Saved to Cloud Firestore. Use Download Ticket or Copy Details for instant access on your phone.'
    : 'Saved to Cloud Firestore! Download your PNG ticket below. Update AWS secrets in Settings → Secrets for live SMS.';

  const showtimeRef = doc(db, 'showtimes', showtimeKey);
  const bookingRef = doc(db, 'bookings', bookingId);
  const bookingDoc: Record<string, unknown> = {
    id: bookingId,
    userId: user.id,
    userName: user.name.trim().slice(0, 80) || 'Guest',
    userEmail: user.email.trim().toLowerCase().slice(0, 120),
    movieId: payload.movieId,
    movieTitle: payload.movieTitle.trim().slice(0, 140),
    language: payload.language,
    languageLabel: languageLabel.slice(0, 24),
    city: payload.city.trim().slice(0, 60),
    theatreId: sanitizeKeyPart(payload.theatreId) || 'theatre',
    theatreName: payload.theatreName.trim().slice(0, 120),
    screenLabel: payload.screenLabel.trim().slice(0, 60),
    date: payload.date,
    time: payload.time.trim().slice(0, 20),
    showtimeKey,
    seatIds: uniqueSeatIds,
    subtotal,
    convenienceFee,
    gst,
    total,
    paymentMethod: payload.paymentMethod.trim().slice(0, 40),
    paymentRef,
    qrPayload,
    status: 'confirmed',
    notificationStatus,
    notificationMessage: notificationMessage.slice(0, 400),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (payload.screenId && payload.screenId.trim()) {
    bookingDoc.screenId = sanitizeKeyPart(payload.screenId);
  }
  if (user.phone && user.phone.trim()) {
    bookingDoc.userPhone = user.phone.trim().slice(0, 20);
  }

  try {
    await runTransaction(db, async (tx) => {
      // All reads before writes
      const showtimeSnap = await tx.get(showtimeRef);
      const currentSeats: string[] = showtimeSnap.exists()
        ? (Array.isArray(showtimeSnap.data().bookedSeats) ? (showtimeSnap.data().bookedSeats as string[]) : [])
        : [];

      const currentSet = new Set(currentSeats);
      const conflicts = uniqueSeatIds.filter((s) => currentSet.has(s));
      if (conflicts.length > 0) {
        throw new SeatConflictError(conflicts);
      }

      const nextSeats = Array.from(new Set([...currentSeats, ...uniqueSeatIds])).slice(0, 150);

      // Atomic writes
      if (showtimeSnap.exists()) {
        tx.update(showtimeRef, {
          bookedSeats: nextSeats,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(showtimeRef, {
          showtimeKey,
          bookedSeats: nextSeats,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(bookingRef, bookingDoc);
    });
  } catch (error) {
    if (error instanceof SeatConflictError) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `bookings/${bookingId}`);
  }

  return mapDocToBooking(bookingDoc as unknown as FirestoreBookingDoc, pricing);
}

export async function listUserBookings(
  uid: string,
  pricing: PricingConfig = DEFAULT_PRICING
): Promise<BookingRecord[]> {
  const path = 'bookings';
  try {
    const q = query(
      collection(db, path),
      where('userId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(q);
    const records: BookingRecord[] = [];
    for (const d of snap.docs) {
      const data = d.data() as FirestoreBookingDoc;
      if (data.status === 'cancelled') continue;
      records.push(mapDocToBooking(data, pricing));
    }
    records.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return records;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function cancelFirestoreBooking(booking: BookingRecord): Promise<void> {
  const showtimeKey =
    booking.showtimeKey ||
    makeShowtimeKey(booking.movieId, booking.theatreId, booking.date, booking.time, booking.screenId);
  const bookingRef = doc(db, 'bookings', booking.id);
  const showtimeRef = doc(db, 'showtimes', showtimeKey);
  const seatsToRelease = new Set(booking.seats.map((s) => s.id));

  try {
    await runTransaction(db, async (tx) => {
      // All reads first
      const bookingSnap = await tx.get(bookingRef);
      const showtimeSnap = await tx.get(showtimeRef);

      if (!bookingSnap.exists()) return;

      // Delete booking and release its seats atomically
      tx.delete(bookingRef);
      if (showtimeSnap.exists()) {
        const existingSeats: string[] = Array.isArray(showtimeSnap.data().bookedSeats)
          ? (showtimeSnap.data().bookedSeats as string[])
          : [];
        const updatedSeats = existingSeats.filter((s) => !seatsToRelease.has(s));
        tx.update(showtimeRef, {
          bookedSeats: updatedSeats,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `bookings/${booking.id}`);
  }
}

export async function updateBookingNotification(
  bookingId: string,
  status: EmailNotificationStatus['status'],
  message: string
): Promise<void> {
  const path = `bookings/${bookingId}`;
  try {
    await updateDoc(doc(db, 'bookings', bookingId), {
      notificationStatus: status,
      notificationMessage: message.slice(0, 400),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}
