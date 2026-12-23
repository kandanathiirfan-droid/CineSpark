import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { SNSClient, SubscribeCommand, PublishCommand } from '@aws-sdk/client-sns';
import { createServer as createViteServer } from 'vite';
import {
  CITIES,
  findScreenByIdGlobal,
  findTheatreAndScreen,
  getScreenSeatMap,
  getTheatresForCity,
} from './shared/auditoriums.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type LanguageCode = 'te' | 'hi' | 'en' | 'ta';
type SeatTier = 'Silver' | 'Gold' | 'Recliner';

interface EmailNotificationStatus {
  status: 'sent' | 'subscribed_pending_confirmation' | 'missing_secrets' | 'failed';
  message: string;
  messageId?: string;
  subscriptionArn?: string;
  missingVars?: string[];
}

interface StoredUser {
  id: string;
  name: string;
  email: string;
  phone?: string;
  passwordHash: string;
  createdAt: string;
  snsSubscription?: EmailNotificationStatus;
}

interface StoredBooking {
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  userPhone?: string;
  movieId: number;
  movieTitle: string;
  language: LanguageCode;
  languageLabel: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  city: string;
  theatreId: string;
  theatreName: string;
  screenId?: string;
  screenLabel: string;
  date: string;
  time: string;
  seats: { id: string; tier: SeatTier; price: number }[];
  subtotal: number;
  convenienceFee: number;
  gst: number;
  total: number;
  paymentMethod: string;
  paymentRef: string;
  createdAt: string;
  qrPayload: string;
  emailNotification: EmailNotificationStatus;
}

interface StoreData {
  users: StoredUser[];
  bookings: StoredBooking[];
}

interface TheatreDef {
  id: string;
  name: string;
  city: string;
  area: string;
  formats: string[];
  times: string[];
  screenLabel: string;
}

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.resolve(DATA_DIR, 'store.json');

const LANGUAGE_LABELS: Record<LanguageCode, string> = {
  te: 'Telugu',
  hi: 'Hindi',
  en: 'English',
  ta: 'Tamil',
};

const VALID_LANGUAGES = new Set<LanguageCode>(['te', 'hi', 'en', 'ta']);

const PRICING = {
  Silver: 180,
  Gold: 290,
  Recliner: 490,
  convenienceFeePerSeat: 30,
  gstRate: 0.18,
};

// Sample theatre & multi-screen auditorium layouts imported from ./shared/auditoriums

function getUpcomingDates(): { value: string; label: string; dayName: string; dateNum: string }[] {
  const out: { value: string; label: string; dayName: string; dateNum: string }[] = [];
  const base = new Date();
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(base);
    d.setDate(base.getDate() + i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const value = `${yyyy}-${mm}-${dd}`;
    const dayName = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-US', { weekday: 'short' });
    const monthShort = d.toLocaleDateString('en-US', { month: 'short' });
    out.push({
      value,
      label: `${dayName}, ${monthShort} ${dd}`,
      dayName,
      dateNum: `${monthShort} ${dd}`,
    });
  }
  return out;
}

// Authoritative seat pricing lookup
function getSeatTierAndPrice(seatId: string): { tier: SeatTier; price: number } | null {
  const match = /^([A-I])(\d{1,2})$/.exec(seatId.trim().toUpperCase());
  if (!match) return null;
  const row = match[1];
  const num = Number(match[2]);
  if (row === 'A' || row === 'B' || row === 'C') {
    if (num < 1 || num > 10) return null;
    return { tier: 'Silver', price: PRICING.Silver };
  }
  if (row === 'D' || row === 'E' || row === 'F' || row === 'G') {
    if (num < 1 || num > 10) return null;
    return { tier: 'Gold', price: PRICING.Gold };
  }
  if (row === 'H' || row === 'I') {
    if (num < 1 || num > 8) return null;
    return { tier: 'Recliner', price: PRICING.Recliner };
  }
  return null;
}

// Persistent JSON Store with path confinement and atomic writes
function ensureStore(): StoreData {
  if (!STORE_PATH.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid store path');
  }
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    const initial: StoreData = { users: [], bookings: [] };
    fs.writeFileSync(STORE_PATH, JSON.stringify(initial, null, 2), 'utf-8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<StoreData>;
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      bookings: Array.isArray(parsed.bookings) ? parsed.bookings : [],
    };
  } catch {
    return { users: [], bookings: [] };
  }
}

function writeStore(data: StoreData): void {
  if (!STORE_PATH.startsWith(DATA_DIR + path.sep)) {
    throw new Error('Invalid store path');
  }
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  const tmpPath = path.resolve(DATA_DIR, `store.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, STORE_PATH);
}

// Async mutex lock to strictly prevent race-condition double booking
let bookingMutex: Promise<void> = Promise.resolve();
function withStoreLock<T>(fn: () => Promise<T> | T): Promise<T> {
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prev = bookingMutex;
  bookingMutex = prev.then(() => next);
  return prev.then(fn).finally(() => release());
}

// Password hashing via Node crypto.scrypt + timingSafeEqual
function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) reject(err);
      else resolve(`${salt}:${derived.toString('hex')}`);
    });
  });
}

function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve) => {
    const parts = storedHash.split(':');
    if (parts.length !== 2) return resolve(false);
    const [salt, keyHex] = parts;
    if (!salt || !keyHex) return resolve(false);
    crypto.scrypt(password, salt, 64, (err, derived) => {
      if (err) return resolve(false);
      const expected = Buffer.from(keyHex, 'hex');
      if (expected.length !== derived.length) return resolve(false);
      resolve(crypto.timingSafeEqual(expected, derived));
    });
  });
}

// HMAC-SHA256 signed session tokens
interface TokenPayload {
  uid: string;
  email: string;
  phone?: string;
  exp: number;
}

function normalizePhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\s\-().]/g, '').trim();
  if (!cleaned) return '';
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) return cleaned;
  if (/^[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned}`;
  if (/^91[6-9]\d{9}$/.test(cleaned)) return `+${cleaned}`;
  return '';
}

function signToken(payload: TokenPayload): string {
  const data = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  if (!data || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  const a = Buffer.from(sig, 'utf-8');
  const b = Buffer.from(expectedSig, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf-8')) as TokenPayload;
    if (!payload.uid || (!payload.email && !payload.phone) || typeof payload.exp !== 'number') return null;
    if (Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

interface AuthedRequest extends Request {
  user?: StoredUser;
}

function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) {
    res.status(401).json({ error: 'Please sign in to continue.' });
    return;
  }
  const payload = verifyToken(match[1].trim());
  if (!payload) {
    res.status(401).json({ error: 'Your session expired. Please sign in again.' });
    return;
  }
  const store = ensureStore();
  const user = store.users.find((u) => u.id === payload.uid);
  if (!user) {
    res.status(401).json({ error: 'Account not found. Please sign in again.' });
    return;
  }
  req.user = user;
  next();
}

function sanitizeUser(user: StoredUser) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone || '',
    createdAt: user.createdAt,
    snsSubscription: user.snsSubscription,
  };
}

// Amazon SNS helper
function cleanSecret(raw: string | undefined, envName?: string): string {
  let val = (raw || '').trim();
  val = val.replace(/^['"]+|['"]+$/g, '').trim();
  if (envName) {
    const prefixRe = new RegExp(`^${envName}\\s*=\\s*`, 'i');
    val = val.replace(prefixRe, '').trim();
    val = val.replace(/^['"]+|['"]+$/g, '').trim();
  }
  val = val.replace(/[.,;\s]+$/g, '');
  return val;
}

function getMissingAwsVars(includeTopic = true): string[] {
  const missing: string[] = [];
  if (!cleanSecret(process.env.AWS_ACCESS_KEY_ID, 'AWS_ACCESS_KEY_ID')) missing.push('AWS_ACCESS_KEY_ID');
  if (!cleanSecret(process.env.AWS_SECRET_ACCESS_KEY, 'AWS_SECRET_ACCESS_KEY')) missing.push('AWS_SECRET_ACCESS_KEY');
  if (!getCleanAwsRegion()) missing.push('AWS_REGION');
  if (includeTopic && !cleanSecret(process.env.SNS_TOPIC_ARN, 'SNS_TOPIC_ARN')) missing.push('SNS_TOPIC_ARN');
  return missing;
}

function getCleanAwsRegion(): string {
  return cleanSecret(process.env.AWS_REGION, 'AWS_REGION');
}

function getCleanTopicArn(): string {
  return cleanSecret(process.env.SNS_TOPIC_ARN, 'SNS_TOPIC_ARN');
}

function createSnsClient(): SNSClient {
  const accessKeyId = cleanSecret(process.env.AWS_ACCESS_KEY_ID, 'AWS_ACCESS_KEY_ID');
  const secretAccessKey = cleanSecret(process.env.AWS_SECRET_ACCESS_KEY, 'AWS_SECRET_ACCESS_KEY');
  const sessionToken = cleanSecret(process.env.AWS_SESSION_TOKEN, 'AWS_SESSION_TOKEN');
  return new SNSClient({
    region: getCleanAwsRegion(),
    credentials: sessionToken
      ? { accessKeyId, secretAccessKey, sessionToken }
      : { accessKeyId, secretAccessKey },
  });
}

function describeAwsError(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'Amazon SNS error.';
  const lower = raw.toLowerCase();
  if (lower.includes('security token included in the request is invalid') || lower.includes('invalidclienttokenid') || lower.includes('unrecognizedclientexception')) {
    const key = cleanSecret(process.env.AWS_ACCESS_KEY_ID, 'AWS_ACCESS_KEY_ID');
    const secret = cleanSecret(process.env.AWS_SECRET_ACCESS_KEY, 'AWS_SECRET_ACCESS_KEY');
    const hasSession = Boolean(cleanSecret(process.env.AWS_SESSION_TOKEN, 'AWS_SESSION_TOKEN'));
    if (key.length < 16 || secret.length < 30) {
      return `Your AWS credentials in Settings → Secrets look incomplete (AWS_ACCESS_KEY_ID is ${key.length} chars, expected ~20; AWS_SECRET_ACCESS_KEY is ${secret.length} chars, expected ~40). Paste the full IAM Access Key and Secret Key, then click Retry SMS/Email.`;
    }
    if (key.startsWith('ASIA') && !hasSession) {
      return `${raw} Your key starts with "ASIA" (temporary STS key) and requires AWS_SESSION_TOKEN, or create a permanent IAM Access Key starting with "AKIA".`;
    }
    return `${raw} Check AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY in Settings → Secrets (no extra spaces/dots, and make sure the IAM key is Active and not deleted).`;
  }
  if (lower.includes('signaturedoesnotmatch')) {
    return `${raw} AWS_SECRET_ACCESS_KEY does not match AWS_ACCESS_KEY_ID. Paste the exact Secret Access Key from IAM.`;
  }
  if (lower.includes('not authorized') || lower.includes('accessdenied')) {
    return `${raw} Attach an IAM policy allowing sns:Publish (Resource: "*") to this IAM user.`;
  }
  if (lower.includes('sandbox')) {
    return `${raw} Your AWS SNS SMS account is in Sandbox mode — verify this mobile number in AWS SNS → Text messaging (SMS) → Sandbox destination phone numbers, or request production access.`;
  }
  return raw;
}

async function subscribeEmailToSns(email: string): Promise<EmailNotificationStatus> {
  const missingVars = getMissingAwsVars(true);
  if (missingVars.length > 0) {
    return {
      status: 'missing_secrets',
      missingVars,
      message: `Email notifications are not configured yet (missing ${missingVars.join(', ')}). Your account is ready to book tickets.`,
    };
  }
  try {
    const client = createSnsClient();
    const result = await client.send(
      new SubscribeCommand({
        TopicArn: getCleanTopicArn(),
        Protocol: 'email',
        Endpoint: email,
        Attributes: {
          FilterPolicy: JSON.stringify({ email: [email] }),
        },
        ReturnSubscriptionArn: true,
      })
    );
    return {
      status: 'subscribed_pending_confirmation',
      subscriptionArn: result.SubscriptionArn,
      message: `We sent an AWS confirmation email to ${email}. Click the confirmation link in your inbox so you only receive your own Movie Magic tickets.`,
    };
  } catch (err) {
    return {
      status: 'failed',
      message: `SNS subscription failed: ${describeAwsError(err)}`,
    };
  }
}

async function publishSmsToSns(booking: StoredBooking): Promise<EmailNotificationStatus> {
  const missingVars = getMissingAwsVars(false);
  if (missingVars.length > 0) {
    return {
      status: 'missing_secrets',
      missingVars,
      message: `Booking saved, but SMS could not be sent to ${booking.userPhone} because AWS secrets are missing (${missingVars.join(', ')}).`,
    };
  }
  try {
    const client = createSnsClient();
    const seatList = booking.seats.map((s) => s.id).join(', ');
    const smsText = `Movie Magic Confirmed! ID: ${booking.id} | ${booking.movieTitle} (${booking.languageLabel}) | ${booking.theatreName} | ${booking.date} ${booking.time} | Seats: ${seatList} | Paid: INR ${booking.total.toFixed(0)}`;
    const result = await client.send(
      new PublishCommand({
        PhoneNumber: booking.userPhone!,
        Message: smsText,
        MessageAttributes: {
          'AWS.SNS.SMS.SMSType': {
            DataType: 'String',
            StringValue: 'Transactional',
          },
        },
      })
    );
    return {
      status: 'sent',
      messageId: result.MessageId,
      message: `Ticket SMS sent via Amazon SNS to ${booking.userPhone}.`,
    };
  } catch (err) {
    return {
      status: 'failed',
      message: `Booking confirmed, but SMS delivery to ${booking.userPhone} failed: ${describeAwsError(err)}`,
    };
  }
}

async function publishBookingToSns(booking: StoredBooking): Promise<EmailNotificationStatus> {
  if (booking.userPhone) {
    const smsRes = await publishSmsToSns(booking);
    if (!booking.userEmail) {
      return smsRes;
    }
    const emailRes = await publishEmailToSns(booking);
    if (smsRes.status === 'sent' && emailRes.status === 'sent') {
      return {
        status: 'sent',
        messageId: smsRes.messageId || emailRes.messageId,
        message: `Ticket SMS sent to ${booking.userPhone} and email published to ${booking.userEmail}.`,
      };
    }
    if (smsRes.status === 'sent') return smsRes;
    if (emailRes.status === 'sent') return emailRes;
    return smsRes;
  }
  return publishEmailToSns(booking);
}

async function publishEmailToSns(booking: StoredBooking): Promise<EmailNotificationStatus> {
  const missingVars = getMissingAwsVars(true);
  if (missingVars.length > 0) {
    return {
      status: 'missing_secrets',
      missingVars,
      message: `Booking saved, but email could not be sent because AWS secrets are missing (${missingVars.join(', ')}).`,
    };
  }
  try {
    const client = createSnsClient();
    const seatList = booking.seats.map((s) => `${s.id} (${s.tier})`).join(', ');
    const body = [
      `MOVIE MAGIC — MIDNIGHT PREMIERE E-TICKET`,
      `----------------------------------------`,
      `Booking ID : ${booking.id}`,
      `Guest      : ${booking.userName}`,
      `Movie      : ${booking.movieTitle}`,
      `Language   : ${booking.languageLabel}`,
      `City       : ${booking.city}`,
      `Theatre    : ${booking.theatreName} (${booking.screenLabel})`,
      `Date       : ${booking.date}`,
      `Showtime   : ${booking.time}`,
      `Seats      : ${seatList}`,
      `Subtotal   : INR ${booking.subtotal.toFixed(2)}`,
      `Fees & GST : INR ${(booking.convenienceFee + booking.gst).toFixed(2)}`,
      `Total Paid : INR ${booking.total.toFixed(2)}`,
      `Payment Ref: ${booking.paymentRef}`,
      ``,
      `Show the QR code in My Bookings at the cinema entrance.`,
    ].join('\n');

    const subject = `Movie Magic Ticket ${booking.id} - ${booking.movieTitle}`.slice(0, 99);

    const result = await client.send(
      new PublishCommand({
        TopicArn: getCleanTopicArn(),
        Subject: subject,
        Message: body,
        MessageAttributes: {
          email: {
            DataType: 'String',
            StringValue: booking.userEmail,
          },
        },
      })
    );

    return {
      status: 'sent',
      messageId: result.MessageId,
      message: `Published to Amazon SNS for ${booking.userEmail}. If you have already clicked the AWS confirmation link, check your inbox shortly.`,
    };
  } catch (err) {
    return {
      status: 'failed',
      message: `Booking confirmed, but email delivery failed: ${describeAwsError(err)}`,
    };
  }
}

// TMDB helpers with server-side secret & short TTL cache
const TMDB_BASE = 'https://api.themoviedb.org/3';
const TMDB_IMG_W500 = 'https://image.tmdb.org/t/p/w500';
const TMDB_IMG_W1280 = 'https://image.tmdb.org/t/p/w1280';
const TMDB_PROFILE_W185 = 'https://image.tmdb.org/t/p/w185';

function getTmdbKey(): string {
  return cleanSecret(process.env.TMDB_API_KEY, 'TMDB_API_KEY')
    .replace(/^Bearer\s+/i, '')
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/\s+/g, '');
}

function isTmdbBearerToken(key: string): boolean {
  return key.startsWith('eyJ') && key.split('.').length === 3;
}

function describeTmdbIssue(): string {
  const key = getTmdbKey();
  if (!key) {
    return 'No TMDB_API_KEY found yet. Showing curated movies with official trailers & artwork.';
  }
  if (isTmdbBearerToken(key)) {
    return `TMDB rejected your Read Access Token (${key.length} chars). Copy a fresh v4 token or 32-char v3 API Key from themoviedb.org/settings/api into Settings → Secrets.`;
  }
  if (/^[a-f0-9]{32}$/i.test(key)) {
    return 'TMDB rejected this 32-character v3 API key (401 Invalid API key). Copy the active API Key from themoviedb.org/settings/api into Settings → Secrets.';
  }
  return `Saved TMDB_API_KEY (${key.length} chars) is not a valid TMDB v3 key (32 hex chars) or v4 Read Access Token. Update it in Settings → Secrets for live HD TMDB posters.`;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const tmdbCache = new Map<string, CacheEntry<unknown>>();
function getCached<T>(key: string): T | null {
  const entry = tmdbCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    tmdbCache.delete(key);
    return null;
  }
  return entry.value as T;
}

function setCached<T>(key: string, value: T, ttlMs = 5 * 60 * 1000): void {
  if (tmdbCache.size > 150) {
    const firstKey = tmdbCache.keys().next().value;
    if (firstKey) tmdbCache.delete(firstKey);
  }
  tmdbCache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

async function tmdbFetch<T>(endpoint: string, params: Record<string, string | number> = {}): Promise<T> {
  const key = getTmdbKey();
  if (!key) {
    throw new Error('TMDB_API_KEY_MISSING');
  }

  const doRequest = async (useBearer: boolean) => {
    const url = new URL(`${TMDB_BASE}${endpoint}`);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (useBearer) {
      headers.Authorization = `Bearer ${key}`;
    } else {
      url.searchParams.set('api_key', key);
    }
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
    const res = await fetch(url.toString(), { headers });
    return { res, url };
  };

  const baseUrl = new URL(`${TMDB_BASE}${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    baseUrl.searchParams.set(k, String(v));
  }
  const cacheKey = baseUrl.pathname + '?' + [...baseUrl.searchParams.entries()].sort().map(([k, v]) => `${k}=${v}`).join('&');
  const cached = getCached<T>(cacheKey);
  if (cached) return cached;

  const preferBearer = isTmdbBearerToken(key);
  let { res: response } = await doRequest(preferBearer);
  if (response.status === 401) {
    const retry = await doRequest(!preferBearer);
    if (retry.res.ok) {
      response = retry.res;
    }
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`TMDB responded ${response.status}: ${errText.slice(0, 160)}`);
  }
  const data = (await response.json()) as T;
  setCached(cacheKey, data);
  return data;
}

interface TmdbGenreResp {
  genres: { id: number; name: string }[];
}

interface TmdbMovieRaw {
  id: number;
  title?: string;
  original_title?: string;
  original_language?: string;
  overview?: string;
  release_date?: string;
  vote_average?: number;
  vote_count?: number;
  popularity?: number;
  poster_path?: string | null;
  backdrop_path?: string | null;
  genre_ids?: number[];
  genres?: { id: number; name: string }[];
  adult?: boolean;
}

async function getGenreMap(): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  try {
    const resp = await tmdbFetch<TmdbGenreResp>('/genre/movie/list', { language: 'en-US' });
    for (const g of resp.genres || []) {
      map.set(g.id, g.name);
    }
  } catch {
    // non-fatal
  }
  return map;
}

const FALLBACK_GENRES: { id: number; name: string }[] = [
  { id: 28, name: 'Action' },
  { id: 12, name: 'Adventure' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 18, name: 'Drama' },
  { id: 27, name: 'Horror' },
  { id: 878, name: 'Science Fiction' },
  { id: 53, name: 'Thriller' },
];

interface FallbackMovieDef {
  id: number;
  title: string;
  originalTitle: string;
  language: LanguageCode;
  status: 'now_playing' | 'upcoming';
  releaseDate: string;
  voteAverage: number;
  voteCount: number;
  popularity: number;
  genreIds: number[];
  genres: string[];
  runtime: number;
  tagline: string;
  director: string;
  overview: string;
  cast: { id: number; name: string; character: string }[];
  trailerKey: string;
  trailerName: string;
}

const CURATED_FALLBACK_MOVIES: FallbackMovieDef[] = [
  // TELUGU (te)
  {
    id: 900001,
    title: 'Pushpa 2: The Rule',
    originalTitle: 'పుష్ప 2: ది రూల్',
    language: 'te',
    status: 'now_playing',
    releaseDate: '2024-12-05',
    voteAverage: 8.1,
    voteCount: 4820,
    popularity: 98,
    genreIds: [28, 80, 18],
    genres: ['Action', 'Crime', 'Drama'],
    runtime: 201,
    tagline: 'Wildfire never slows down.',
    director: 'Sukumar',
    overview: 'Pushpa Raj tightens his grip on the red sandalwood syndicate while facing ruthless rivals and an unrelenting police officer.',
    cast: [
      { id: 101, name: 'Allu Arjun', character: 'Pushpa Raj' },
      { id: 102, name: 'Rashmika Mandanna', character: 'Srivalli' },
      { id: 103, name: 'Fahadh Faasil', character: 'Bhanwar Singh Shekhawat' },
    ],
    trailerKey: 'g3JUbgOHgdw',
    trailerName: 'Pushpa 2: The Rule — Official Telugu Trailer',
  },
  {
    id: 900002,
    title: 'Devara: Part 1',
    originalTitle: 'దేవర',
    language: 'te',
    status: 'now_playing',
    releaseDate: '2024-09-27',
    voteAverage: 7.4,
    voteCount: 2940,
    popularity: 92,
    genreIds: [28, 18, 53],
    genres: ['Action', 'Drama', 'Thriller'],
    runtime: 176,
    tagline: 'Fear guards the coast.',
    director: 'Koratala Siva',
    overview: 'Along a secluded coastal village ruled by smugglers, a fearless chieftain confronts betrayal to protect the sea and his people.',
    cast: [
      { id: 104, name: 'N. T. Rama Rao Jr.', character: 'Devara / Vara' },
      { id: 105, name: 'Saif Ali Khan', character: 'Bhaira' },
      { id: 106, name: 'Janhvi Kapoor', character: 'Thangam' },
    ],
    trailerKey: '5cx7rvMvAWo',
    trailerName: 'Devara: Part 1 — Official Telugu Trailer',
  },
  {
    id: 900003,
    title: 'Guntur Kaaram',
    originalTitle: 'గుంటూరు కారం',
    language: 'te',
    status: 'now_playing',
    releaseDate: '2024-01-12',
    voteAverage: 7.1,
    voteCount: 1860,
    popularity: 85,
    genreIds: [28, 18, 35],
    genres: ['Action', 'Drama', 'Comedy'],
    runtime: 159,
    tagline: 'Highly inflammable mass drama.',
    director: 'Trivikram Srinivas',
    overview: 'Estranged from his mother for years, a fiery Guntur local is pulled into a tangled family and political feud.',
    cast: [
      { id: 107, name: 'Mahesh Babu', character: 'Venkata Ramana' },
      { id: 108, name: 'Sreeleela', character: 'Amukta' },
      { id: 109, name: 'Ramya Krishna', character: 'Vasundhara' },
    ],
    trailerKey: 'DYLG65xz55U',
    trailerName: 'Guntur Kaaram — Official Telugu Trailer',
  },
  {
    id: 900004,
    title: 'RRR',
    originalTitle: 'రౌద్రం రణం రుధిరం',
    language: 'te',
    status: 'now_playing',
    releaseDate: '2022-03-25',
    voteAverage: 8.4,
    voteCount: 7420,
    popularity: 96,
    genreIds: [28, 12, 18],
    genres: ['Action', 'Adventure', 'Drama'],
    runtime: 187,
    tagline: 'Rise, roar, revolt.',
    director: 'S. S. Rajamouli',
    overview: 'Two legendary revolutionaries forge an unbreakable friendship before discovering they stand on opposite sides of a colonial storm.',
    cast: [
      { id: 110, name: 'N. T. Rama Rao Jr.', character: 'Komaram Bheem' },
      { id: 111, name: 'Ram Charan', character: 'Alluri Sitarama Raju' },
      { id: 112, name: 'Alia Bhatt', character: 'Sita' },
    ],
    trailerKey: 'NgBoMJy386M',
    trailerName: 'RRR — Official Telugu Trailer',
  },
  {
    id: 900005,
    title: 'Salaar: Cease Fire - Part 1',
    originalTitle: 'సలార్',
    language: 'te',
    status: 'upcoming',
    releaseDate: '2025-12-22',
    voteAverage: 7.9,
    voteCount: 3180,
    popularity: 91,
    genreIds: [28, 80, 53],
    genres: ['Action', 'Crime', 'Thriller'],
    runtime: 175,
    tagline: 'The most violent men called him one man — Salaar.',
    director: 'Prashanth Neel',
    overview: 'Inside the walled city-state of Khansaar, a solemn promise binds two childhood friends through a brutal struggle for the throne.',
    cast: [
      { id: 113, name: 'Prabhas', character: 'Deva' },
      { id: 114, name: 'Prithviraj Sukumaran', character: 'Vardharaja Mannar' },
      { id: 115, name: 'Shruti Haasan', character: 'Aadhya' },
    ],
    trailerKey: 'piaih23wv_U',
    trailerName: 'Salaar — Official Telugu Trailer',
  },
  {
    id: 900006,
    title: 'Baahubali 2: The Conclusion',
    originalTitle: 'బాహుబలి 2: ది కన్‌క్లూజన్',
    language: 'te',
    status: 'upcoming',
    releaseDate: '2025-10-18',
    voteAverage: 8.6,
    voteCount: 8910,
    popularity: 94,
    genreIds: [28, 12, 18],
    genres: ['Action', 'Adventure', 'Drama'],
    runtime: 167,
    tagline: 'Special IMAX Re-Release Premiere.',
    director: 'S. S. Rajamouli',
    overview: 'Mahendra Baahubali uncovers the truth about his noble father and returns to Mahishmati to reclaim the kingdom.',
    cast: [
      { id: 116, name: 'Prabhas', character: 'Amarendra / Mahendra Baahubali' },
      { id: 117, name: 'Rana Daggubati', character: 'Bhallaladeva' },
      { id: 118, name: 'Anushka Shetty', character: 'Devasena' },
    ],
    trailerKey: 'G62HrubdD6o',
    trailerName: 'Baahubali 2 — Official Telugu Trailer',
  },

  // HINDI (hi)
  {
    id: 900007,
    title: 'Stree 2',
    originalTitle: 'स्त्री 2',
    language: 'hi',
    status: 'now_playing',
    releaseDate: '2024-08-15',
    voteAverage: 7.8,
    voteCount: 3640,
    popularity: 95,
    genreIds: [27, 35],
    genres: ['Horror', 'Comedy'],
    runtime: 147,
    tagline: 'Sarkate ka aatank returns to Chanderi.',
    director: 'Amar Kaushik',
    overview: 'When a headless menace begins abducting the women of Chanderi, Vicky and his gang reunite with a mysterious ally.',
    cast: [
      { id: 201, name: 'Rajkummar Rao', character: 'Vicky' },
      { id: 202, name: 'Shraddha Kapoor', character: 'Stree' },
      { id: 203, name: 'Pankaj Tripathi', character: 'Rudra' },
    ],
    trailerKey: 'VlvOgk5BHS4',
    trailerName: 'Stree 2 — Official Hindi Trailer',
  },
  {
    id: 900008,
    title: 'Jawan',
    originalTitle: 'जवान',
    language: 'hi',
    status: 'now_playing',
    releaseDate: '2023-09-07',
    voteAverage: 7.6,
    voteCount: 4120,
    popularity: 90,
    genreIds: [28, 53, 80],
    genres: ['Action', 'Thriller', 'Crime'],
    runtime: 169,
    tagline: 'Ready for the mission.',
    director: 'Atlee',
    overview: 'A vigilante driven by a deeply personal oath leads a team of women on daring heists to expose systemic injustice.',
    cast: [
      { id: 204, name: 'Shah Rukh Khan', character: 'Vikram Rathore / Azad' },
      { id: 205, name: 'Nayanthara', character: 'Narmada' },
      { id: 206, name: 'Vijay Sethupathi', character: 'Kalee' },
    ],
    trailerKey: 'COv52Qyctws',
    trailerName: 'Jawan — Official Hindi Trailer',
  },
  {
    id: 900009,
    title: 'Animal',
    originalTitle: 'एनिमल',
    language: 'hi',
    status: 'now_playing',
    releaseDate: '2023-12-01',
    voteAverage: 7.2,
    voteCount: 3890,
    popularity: 88,
    genreIds: [28, 80, 18],
    genres: ['Action', 'Crime', 'Drama'],
    runtime: 201,
    tagline: 'A father-son obsession pushed to the edge.',
    director: 'Sandeep Reddy Vanga',
    overview: 'After an attempt on his industrialist father’s life, a fiercely devoted son descends into a violent underworld war.',
    cast: [
      { id: 207, name: 'Ranbir Kapoor', character: 'Ranvijay Singh' },
      { id: 208, name: 'Anil Kapoor', character: 'Balbir Singh' },
      { id: 209, name: 'Bobby Deol', character: 'Abrar Haque' },
    ],
    trailerKey: '8FkLRUJj-o0',
    trailerName: 'Animal — Official Hindi Trailer',
  },
  {
    id: 900010,
    title: 'Pathaan',
    originalTitle: 'पठान',
    language: 'hi',
    status: 'upcoming',
    releaseDate: '2025-11-14',
    voteAverage: 7.3,
    voteCount: 3250,
    popularity: 86,
    genreIds: [28, 12, 53],
    genres: ['Action', 'Adventure', 'Thriller'],
    runtime: 146,
    tagline: 'Special Encore Screening.',
    director: 'Siddharth Anand',
    overview: 'An exiled intelligence operative teams up with a rogue agent to stop a mercenary plotting a devastating attack.',
    cast: [
      { id: 210, name: 'Shah Rukh Khan', character: 'Pathaan' },
      { id: 211, name: 'Deepika Padukone', character: 'Rubina' },
      { id: 212, name: 'John Abraham', character: 'Jim' },
    ],
    trailerKey: 'vqu4z34wENw',
    trailerName: 'Pathaan — Official Hindi Trailer',
  },

  // ENGLISH (en)
  {
    id: 900011,
    title: 'Dune: Part Two',
    originalTitle: 'Dune: Part Two',
    language: 'en',
    status: 'now_playing',
    releaseDate: '2024-03-01',
    voteAverage: 8.6,
    voteCount: 9420,
    popularity: 99,
    genreIds: [878, 12, 18],
    genres: ['Science Fiction', 'Adventure', 'Drama'],
    runtime: 166,
    tagline: 'Long live the fighters.',
    director: 'Denis Villeneuve',
    overview: 'Paul Atreides unites with Chani and the Fremen while seeking revenge against the conspirators who destroyed his family.',
    cast: [
      { id: 301, name: 'Timothée Chalamet', character: 'Paul Atreides' },
      { id: 302, name: 'Zendaya', character: 'Chani' },
      { id: 303, name: 'Rebecca Ferguson', character: 'Lady Jessica' },
    ],
    trailerKey: 'Way9Dexny3w',
    trailerName: 'Dune: Part Two — Official Trailer',
  },
  {
    id: 900012,
    title: 'Oppenheimer',
    originalTitle: 'Oppenheimer',
    language: 'en',
    status: 'now_playing',
    releaseDate: '2023-07-21',
    voteAverage: 8.5,
    voteCount: 11200,
    popularity: 95,
    genreIds: [18, 53],
    genres: ['Drama', 'Thriller'],
    runtime: 180,
    tagline: 'The world forever changes.',
    director: 'Christopher Nolan',
    overview: 'The gripping story of physicist J. Robert Oppenheimer and his role in developing the atomic bomb.',
    cast: [
      { id: 304, name: 'Cillian Murphy', character: 'J. Robert Oppenheimer' },
      { id: 305, name: 'Emily Blunt', character: 'Kitty Oppenheimer' },
      { id: 306, name: 'Robert Downey Jr.', character: 'Lewis Strauss' },
    ],
    trailerKey: 'uYPbbksJxIg',
    trailerName: 'Oppenheimer — Official Trailer',
  },
  {
    id: 900013,
    title: 'The Batman',
    originalTitle: 'The Batman',
    language: 'en',
    status: 'now_playing',
    releaseDate: '2022-03-04',
    voteAverage: 8.0,
    voteCount: 10540,
    popularity: 92,
    genreIds: [80, 28, 53],
    genres: ['Crime', 'Action', 'Thriller'],
    runtime: 176,
    tagline: 'Unmask the truth.',
    director: 'Matt Reeves',
    overview: 'When a sadistic killer targets Gotham’s elite, Batman follows a trail of cryptic clues into the city’s darkest corners.',
    cast: [
      { id: 307, name: 'Robert Pattinson', character: 'Bruce Wayne / Batman' },
      { id: 308, name: 'Zoë Kravitz', character: 'Selina Kyle' },
      { id: 309, name: 'Paul Dano', character: 'The Riddler' },
    ],
    trailerKey: 'u34gHaRiBIU',
    trailerName: 'The Batman — Official Main Trailer',
  },
  {
    id: 900014,
    title: 'Avatar: The Way of Water',
    originalTitle: 'Avatar: The Way of Water',
    language: 'en',
    status: 'upcoming',
    releaseDate: '2025-12-12',
    voteAverage: 7.9,
    voteCount: 12300,
    popularity: 93,
    genreIds: [878, 12, 28],
    genres: ['Science Fiction', 'Adventure', 'Action'],
    runtime: 192,
    tagline: 'Return to Pandora in 3D.',
    director: 'James Cameron',
    overview: 'Jake Sully and Neytiri must protect their family as an ancient threat forces them to seek refuge among Pandora’s reef clans.',
    cast: [
      { id: 310, name: 'Sam Worthington', character: 'Jake Sully' },
      { id: 311, name: 'Zoe Saldaña', character: 'Neytiri' },
      { id: 312, name: 'Sigourney Weaver', character: 'Kiri' },
    ],
    trailerKey: 'o5F8MOz_IDw',
    trailerName: 'Avatar: The Way of Water — Official Trailer',
  },
  {
    id: 900015,
    title: 'Interstellar',
    originalTitle: 'Interstellar',
    language: 'en',
    status: 'upcoming',
    releaseDate: '2025-11-07',
    voteAverage: 8.7,
    voteCount: 34500,
    popularity: 96,
    genreIds: [878, 12, 18],
    genres: ['Science Fiction', 'Adventure', 'Drama'],
    runtime: 169,
    tagline: 'Anniversary IMAX Showcase.',
    director: 'Christopher Nolan',
    overview: 'A team of explorers journeys beyond our galaxy through a wormhole to discover whether mankind has a future among the stars.',
    cast: [
      { id: 313, name: 'Matthew McConaughey', character: 'Joseph Cooper' },
      { id: 314, name: 'Anne Hathaway', character: 'Amelia Brand' },
      { id: 315, name: 'Jessica Chastain', character: 'Murph' },
    ],
    trailerKey: 'zSWdZVtXT7E',
    trailerName: 'Interstellar — Official Trailer',
  },

  // TAMIL (ta)
  {
    id: 900016,
    title: 'Amaran',
    originalTitle: 'அமரன்',
    language: 'ta',
    status: 'now_playing',
    releaseDate: '2024-10-31',
    voteAverage: 8.4,
    voteCount: 3210,
    popularity: 97,
    genreIds: [28, 18],
    genres: ['Action', 'Drama'],
    runtime: 167,
    tagline: 'A tribute to unmatched courage.',
    director: 'Rajkumar Periasamy',
    overview: 'Inspired by the extraordinary life of Major Mukund Varadarajan, celebrating bravery, sacrifice, and love.',
    cast: [
      { id: 401, name: 'Sivakarthikeyan', character: 'Major Mukund Varadarajan' },
      { id: 402, name: 'Sai Pallavi', character: 'Indhu Rebecca Varghese' },
      { id: 403, name: 'Bhuvan Arora', character: 'Sepoy Vikram Singh' },
    ],
    trailerKey: 'hylIXfZeB4c',
    trailerName: 'Amaran — Official Tamil Trailer',
  },
  {
    id: 900017,
    title: 'The Greatest of All Time',
    originalTitle: 'கோட்',
    language: 'ta',
    status: 'now_playing',
    releaseDate: '2024-09-05',
    voteAverage: 7.5,
    voteCount: 2890,
    popularity: 91,
    genreIds: [28, 878, 53],
    genres: ['Action', 'Science Fiction', 'Thriller'],
    runtime: 183,
    tagline: 'One past, two legends.',
    director: 'Venkat Prabhu',
    overview: 'A former anti-terrorism squad leader is forced out of retirement when ghosts from an overseas mission return.',
    cast: [
      { id: 404, name: 'Vijay', character: 'Gandhi / Jeevan' },
      { id: 405, name: 'Prashanth', character: 'Sunil' },
      { id: 406, name: 'Prabhu Deva', character: 'Kalyan' },
    ],
    trailerKey: 'jxCRlebiebw',
    trailerName: 'The GOAT — Official Tamil Trailer',
  },
  {
    id: 900018,
    title: 'Leo',
    originalTitle: 'லியோ',
    language: 'ta',
    status: 'now_playing',
    releaseDate: '2023-10-19',
    voteAverage: 7.6,
    voteCount: 3980,
    popularity: 90,
    genreIds: [28, 80, 53],
    genres: ['Action', 'Crime', 'Thriller'],
    runtime: 164,
    tagline: 'Bloody sweet.',
    director: 'Lokesh Kanagaraj',
    overview: 'A mild-mannered cafe owner in Himachal draws the deadly attention of a cartel who claim he is someone else.',
    cast: [
      { id: 407, name: 'Vijay', character: 'Parthiban / Leo Das' },
      { id: 408, name: 'Trisha Krishnan', character: 'Sathya' },
      { id: 409, name: 'Sanjay Dutt', character: 'Antony Das' },
    ],
    trailerKey: 'Po3jStA673E',
    trailerName: 'Leo — Official Tamil Trailer',
  },
  {
    id: 900019,
    title: 'Jailer',
    originalTitle: 'ஜெயிலர்',
    language: 'ta',
    status: 'upcoming',
    releaseDate: '2025-11-28',
    voteAverage: 7.8,
    voteCount: 3440,
    popularity: 89,
    genreIds: [28, 80, 35],
    genres: ['Action', 'Crime', 'Comedy'],
    runtime: 168,
    tagline: 'Tiger ka hukum.',
    director: 'Nelson Dilipkumar',
    overview: 'A retired jailer unleashes his formidable past when an idol-smuggling syndicate threatens his family.',
    cast: [
      { id: 410, name: 'Rajinikanth', character: 'Muthuvel Pandian' },
      { id: 411, name: 'Vinayakan', character: 'Varman' },
      { id: 412, name: 'Ramya Krishna', character: 'Vijaya' },
    ],
    trailerKey: 'zulsL0x1qhA',
    trailerName: 'Jailer — Official Tamil Trailer',
  },
  {
    id: 900020,
    title: 'Vikram',
    originalTitle: 'விக்ரம்',
    language: 'ta',
    status: 'upcoming',
    releaseDate: '2025-10-03',
    voteAverage: 8.3,
    voteCount: 5120,
    popularity: 93,
    genreIds: [28, 80, 53],
    genres: ['Action', 'Crime', 'Thriller'],
    runtime: 175,
    tagline: 'Once upon a time there lived a ghost.',
    director: 'Lokesh Kanagaraj',
    overview: 'A black-ops investigator uncovers a masked vigilante war while hunting a dangerous drug empire.',
    cast: [
      { id: 413, name: 'Kamal Haasan', character: 'Karnan / Vikram' },
      { id: 414, name: 'Vijay Sethupathi', character: 'Santhanam' },
      { id: 415, name: 'Fahadh Faasil', character: 'Amar' },
    ],
    trailerKey: 'OKBMCL-frPU',
    trailerName: 'Vikram — Official Tamil Trailer',
  },
];

function toFallbackMovieItem(m: FallbackMovieDef) {
  return {
    id: m.id,
    title: m.title,
    originalTitle: m.originalTitle,
    language: m.language,
    languageLabel: LANGUAGE_LABELS[m.language] || m.language.toUpperCase(),
    overview: m.overview,
    releaseDate: m.releaseDate,
    voteAverage: m.voteAverage,
    voteCount: m.voteCount,
    popularity: m.popularity,
    posterUrl: `https://i.ytimg.com/vi/${m.trailerKey}/hqdefault.jpg`,
    backdropUrl: `https://i.ytimg.com/vi/${m.trailerKey}/hqdefault.jpg`,
    genreIds: m.genreIds,
    genres: m.genres,
    adult: false,
  };
}

function toFallbackMovieDetail(m: FallbackMovieDef) {
  return {
    ...toFallbackMovieItem(m),
    runtime: m.runtime,
    tagline: m.tagline,
    director: m.director,
    cast: m.cast.map((c) => ({ ...c, profileUrl: null })),
    trailer: {
      key: m.trailerKey,
      name: m.trailerName,
      site: 'YouTube',
      official: true,
    },
  };
}

function queryFallbackMovies(
  language: LanguageCode,
  status: 'now_playing' | 'upcoming',
  query: string,
  genreId: string
) {
  const q = query.toLowerCase().trim();
  const gid = genreId ? Number.parseInt(genreId, 10) : null;
  let pool = CURATED_FALLBACK_MOVIES.slice();

  if (q) {
    const langAlias: Record<string, LanguageCode> = {
      telugu: 'te',
      hindi: 'hi',
      english: 'en',
      tamil: 'ta',
    };
    if (langAlias[q]) {
      pool = pool.filter((m) => m.language === langAlias[q]);
    } else {
      pool = pool.filter(
        (m) =>
          m.title.toLowerCase().includes(q) ||
          m.originalTitle.toLowerCase().includes(q) ||
          m.director.toLowerCase().includes(q) ||
          m.genres.some((g) => g.toLowerCase().includes(q)) ||
          LANGUAGE_LABELS[m.language].toLowerCase().includes(q)
      );
    }
  } else {
    pool = pool.filter((m) => m.language === language && m.status === status);
  }

  if (gid && Number.isFinite(gid)) {
    pool = pool.filter((m) => m.genreIds.includes(gid));
  }

  // If a status+genre filter came back empty, broaden across both statuses for the selected language
  if (pool.length === 0 && !q && gid) {
    pool = CURATED_FALLBACK_MOVIES.filter((m) => m.language === language && m.genreIds.includes(gid));
  }

  return pool.map(toFallbackMovieItem);
}

function safeTmdbImage(base: string, filePath?: string | null): string | null {
  if (!filePath || typeof filePath !== 'string') return null;
  if (!/^\/[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$/i.test(filePath)) return null;
  return `${base}${filePath}`;
}

function mapMovie(raw: TmdbMovieRaw, fallbackLang: LanguageCode, genreMap: Map<number, string>) {
  const rawLang = (raw.original_language || fallbackLang) as LanguageCode;
  const lang: LanguageCode = VALID_LANGUAGES.has(rawLang) ? rawLang : fallbackLang;
  const genreIds = Array.isArray(raw.genre_ids)
    ? raw.genre_ids
    : Array.isArray(raw.genres)
      ? raw.genres.map((g) => g.id)
      : [];
  const genres = Array.isArray(raw.genres)
    ? raw.genres.map((g) => g.name)
    : genreIds.map((id) => genreMap.get(id)).filter((n): n is string => Boolean(n));

  return {
    id: raw.id,
    title: raw.title || raw.original_title || 'Untitled Film',
    originalTitle: raw.original_title || raw.title || 'Untitled Film',
    language: lang,
    languageLabel: LANGUAGE_LABELS[lang] || lang.toUpperCase(),
    overview: raw.overview || 'No synopsis is currently available for this premiere.',
    releaseDate: raw.release_date || '',
    voteAverage: typeof raw.vote_average === 'number' ? Number(raw.vote_average.toFixed(1)) : 0,
    voteCount: typeof raw.vote_count === 'number' ? raw.vote_count : 0,
    popularity: typeof raw.popularity === 'number' ? raw.popularity : 0,
    posterUrl: safeTmdbImage(TMDB_IMG_W500, raw.poster_path),
    backdropUrl: safeTmdbImage(TMDB_IMG_W1280, raw.backdrop_path),
    genreIds,
    genres,
    adult: Boolean(raw.adult),
  };
}

function fmtIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function safeOriginCheck(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
  if (!host) return true;
  try {
    const parsed = new URL(origin);
    return parsed.host === host.split(',')[0].trim();
  } catch {
    return false;
  }
}

const authAttempts = new Map<string, { count: number; resetAt: number }>();
function authRateLimit(req: Request, res: Response, next: NextFunction): void {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = authAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    authAttempts.set(key, { count: 1, resetAt: now + 15 * 60 * 1000 });
    next();
    return;
  }
  if (entry.count >= 25) {
    res.status(429).json({ error: 'Too many authentication attempts. Please wait a few minutes and try again.' });
    return;
  }
  entry.count += 1;
  next();
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !safeOriginCheck(req)) {
      res.status(403).json({ error: 'Cross-origin request blocked.' });
      return;
    }
    next();
  });

  // Health & readiness endpoint (no secrets exposed)
  app.get('/api/health', (_req, res) => {
    const store = ensureStore();
    res.json({
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      tmdbConfigured: Boolean(getTmdbKey()),
      snsConfigured: getMissingAwsVars().length === 0,
      usersCount: store.users.length,
      bookingsCount: store.bookings.length,
    });
  });

  // Config status (never exposes secrets)
  app.get('/api/config/status', (_req, res) => {
    const missingAwsVars = getMissingAwsVars();
    res.json({
      tmdbConfigured: Boolean(getTmdbKey()),
      snsConfigured: missingAwsVars.length === 0,
      snsRegion: getCleanAwsRegion() || null,
      missingAwsVars,
    });
  });

  // Auth routes (supports Mobile Phone SMS and/or Email)
  app.post('/api/auth/register', authRateLimit, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const phone = normalizePhone(req.body?.phone);
      const rawPhoneProvided = typeof req.body?.phone === 'string' && req.body.phone.trim().length > 0;
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (name.length < 2 || name.length > 80) {
        res.status(400).json({ error: 'Please enter your full name (2–80 characters).' });
        return;
      }
      if (!rawEmail && !rawPhoneProvided) {
        res.status(400).json({ error: 'Please enter a mobile number or an email address.' });
        return;
      }
      if (rawEmail && (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail) || rawEmail.length > 120)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (rawPhoneProvided && !phone) {
        res.status(400).json({ error: 'Enter a valid 10-digit mobile number (or E.164 like +919876543210).' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Password must be at least 6 characters.' });
        return;
      }

      const passwordHash = await hashPassword(password);
      const userId = `usr_${crypto.randomBytes(8).toString('hex')}`;

      const created = await withStoreLock(async () => {
        const store = ensureStore();
        if (rawEmail && store.users.some((u) => u.email && u.email === rawEmail)) {
          return { conflict: 'An account with this email already exists. Please sign in.', user: null };
        }
        if (phone && store.users.some((u) => u.phone && u.phone === phone)) {
          return { conflict: 'An account with this mobile number already exists. Please sign in.', user: null };
        }
        const user: StoredUser = {
          id: userId,
          name,
          email: rawEmail,
          phone: phone || undefined,
          passwordHash,
          createdAt: new Date().toISOString(),
        };
        store.users.push(user);
        writeStore(store);
        return { conflict: null, user };
      });

      if (created.conflict || !created.user) {
        res.status(409).json({ error: created.conflict || 'Account already exists.' });
        return;
      }

      let snsSubscription: EmailNotificationStatus;
      if (rawEmail) {
        snsSubscription = await subscribeEmailToSns(rawEmail);
        if (phone && snsSubscription.status !== 'subscribed_pending_confirmation') {
          snsSubscription = {
            status: 'sent',
            message: `No email confirmation needed — ticket SMS alerts will be sent to ${phone} when you book.`,
          };
        }
      } else {
        const missingSms = getMissingAwsVars(false);
        const key = cleanSecret(process.env.AWS_ACCESS_KEY_ID, 'AWS_ACCESS_KEY_ID');
        const secret = cleanSecret(process.env.AWS_SECRET_ACCESS_KEY, 'AWS_SECRET_ACCESS_KEY');
        const keysLookValid = key.length >= 16 && secret.length >= 30;
        snsSubscription =
          missingSms.length > 0
            ? {
                status: 'missing_secrets',
                missingVars: missingSms,
                message: `Mobile number ${phone} saved! Add AWS secrets (${missingSms.join(', ')}) to enable live SMS ticket messages.`,
              }
            : !keysLookValid
              ? {
                  status: 'failed',
                  message: `Mobile number ${phone} saved, but AWS credentials in Settings → Secrets look incomplete (AWS_ACCESS_KEY_ID is ${key.length} chars, expected ~20; AWS_SECRET_ACCESS_KEY is ${secret.length} chars, expected ~40). Update them to receive real SMS messages.`,
                }
              : {
                  status: 'sent',
                  message: `Mobile number ${phone} registered! No confirmation link needed — ticket SMS alerts will go directly to your phone.`,
                };
      }

      await withStoreLock(() => {
        const store = ensureStore();
        const found = store.users.find((u) => u.id === created.user!.id);
        if (found) {
          found.snsSubscription = snsSubscription;
          writeStore(store);
        }
      });

      const token = signToken({
        uid: created.user.id,
        email: created.user.email,
        phone: created.user.phone,
        exp: Date.now() + SESSION_TTL_MS,
      });
      res.status(201).json({
        token,
        user: sanitizeUser({ ...created.user, snsSubscription }),
      });
    } catch {
      res.status(500).json({ error: 'Could not complete registration. Please try again.' });
    }
  });

  app.post('/api/auth/login', authRateLimit, async (req, res) => {
    try {
      const rawIdentifier =
        typeof req.body?.identifier === 'string'
          ? req.body.identifier.trim()
          : typeof req.body?.email === 'string'
            ? req.body.email.trim()
            : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!rawIdentifier || !password) {
        res.status(400).json({ error: 'Please enter your mobile number/email and password.' });
        return;
      }

      const lowerEmail = rawIdentifier.toLowerCase();
      const normalizedPhone = normalizePhone(rawIdentifier);

      const store = ensureStore();
      const user = store.users.find(
        (u) =>
          (u.email && u.email === lowerEmail) ||
          (normalizedPhone && u.phone && u.phone === normalizedPhone)
      );
      if (!user) {
        res.status(401).json({ error: 'Invalid mobile number/email or password.' });
        return;
      }

      const valid = await verifyPassword(password, user.passwordHash);
      if (!valid) {
        res.status(401).json({ error: 'Invalid mobile number/email or password.' });
        return;
      }

      const token = signToken({
        uid: user.id,
        email: user.email,
        phone: user.phone,
        exp: Date.now() + SESSION_TTL_MS,
      });
      res.json({ token, user: sanitizeUser(user) });
    } catch {
      res.status(500).json({ error: 'Could not sign in right now. Please try again.' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: sanitizeUser(req.user!) });
  });

  app.post('/api/auth/sns-resubscribe', requireAuth, async (req: AuthedRequest, res) => {
    if (!req.user!.email) {
      res.json({
        snsSubscription: {
          status: 'sent',
          message: req.user!.phone
            ? `Your account uses SMS on ${req.user!.phone}. No confirmation link is needed!`
            : 'No email address is linked to this account.',
        },
      });
      return;
    }
    const snsSubscription = await subscribeEmailToSns(req.user!.email);
    await withStoreLock(() => {
      const store = ensureStore();
      const found = store.users.find((u) => u.id === req.user!.id);
      if (found) {
        found.snsSubscription = snsSubscription;
        writeStore(store);
      }
    });
    res.json({ snsSubscription });
  });

  // TMDB genres (with fallback list if TMDB is unavailable)
  app.get('/api/genres', async (_req, res) => {
    if (!getTmdbKey()) {
      res.json({ tmdbConfigured: false, usingFallback: true, genres: FALLBACK_GENRES });
      return;
    }
    try {
      const resp = await tmdbFetch<TmdbGenreResp>('/genre/movie/list', { language: 'en-US' });
      res.json({ tmdbConfigured: true, genres: resp.genres || FALLBACK_GENRES });
    } catch {
      res.json({
        tmdbConfigured: true,
        usingFallback: true,
        genres: FALLBACK_GENRES,
      });
    }
  });

  // TMDB movies listing / search with pagination (falls back to curated trailer-ready catalog if TMDB fails)
  app.get('/api/movies', async (req, res) => {
    const rawLang = typeof req.query.language === 'string' ? req.query.language.toLowerCase() : 'te';
    const language: LanguageCode = VALID_LANGUAGES.has(rawLang as LanguageCode) ? (rawLang as LanguageCode) : 'te';
    const status = req.query.status === 'upcoming' ? 'upcoming' : 'now_playing';
    const page = Math.max(1, Math.min(20, Number.parseInt(String(req.query.page || '1'), 10) || 1));
    const query = typeof req.query.query === 'string' ? req.query.query.trim().slice(0, 80) : '';
    const genreId = typeof req.query.genreId === 'string' && /^\d+$/.test(req.query.genreId) ? req.query.genreId : '';

    if (!getTmdbKey()) {
      const fallbackMovies = page === 1 ? queryFallbackMovies(language, status, query, genreId) : [];
      res.json({
        tmdbConfigured: false,
        usingFallback: true,
        message: 'Showing curated catalog with official YouTube trailers. Add TMDB_API_KEY in Settings → Secrets for live TMDB HD posters and new releases.',
        language,
        status,
        page: 1,
        totalPages: 1,
        totalResults: fallbackMovies.length,
        movies: fallbackMovies,
      });
      return;
    }

    try {
      const genreMap = await getGenreMap();
      const today = new Date();
      const pastWindow = new Date(today);
      pastWindow.setDate(today.getDate() - 120);
      const tomorrow = new Date(today);
      tomorrow.setDate(today.getDate() + 1);
      const futureWindow = new Date(today);
      futureWindow.setDate(today.getDate() + 240);

      let targetLang: LanguageCode | null = language;
      let effectiveQuery = query;
      let effectiveGenreId = genreId;

      // Support searching by language name or genre keyword smoothly
      if (query) {
        const lower = query.toLowerCase();
        const langAlias: Record<string, LanguageCode> = {
          telugu: 'te',
          hindi: 'hi',
          english: 'en',
          tamil: 'ta',
        };
        if (langAlias[lower]) {
          targetLang = langAlias[lower];
          effectiveQuery = '';
        } else {
          for (const [gid, gname] of genreMap.entries()) {
            if (gname.toLowerCase() === lower) {
              effectiveGenreId = String(gid);
              effectiveQuery = '';
              break;
            }
          }
        }
      }

      if (effectiveQuery) {
        // Search by title across TMDB (prioritizing selected language matches first)
        const searchResp = await tmdbFetch<{
          page: number;
          total_pages: number;
          total_results: number;
          results: TmdbMovieRaw[];
        }>('/search/movie', {
          query: effectiveQuery,
          page,
          include_adult: 'false',
          language: 'en-US',
        });

        const mapped = (searchResp.results || []).map((m) => mapMovie(m, language, genreMap));
        mapped.sort((a, b) => {
          const aMatch = a.language === targetLang ? 1 : 0;
          const bMatch = b.language === targetLang ? 1 : 0;
          if (aMatch !== bMatch) return bMatch - aMatch;
          return b.popularity - a.popularity;
        });

        res.json({
          tmdbConfigured: true,
          language,
          status,
          page: searchResp.page || page,
          totalPages: Math.min(20, searchResp.total_pages || 1),
          totalResults: searchResp.total_results || mapped.length,
          movies: mapped,
        });
        return;
      }

      const discoverParams: Record<string, string | number> = {
        include_adult: 'false',
        include_video: 'false',
        language: 'en-US',
        page,
        with_original_language: targetLang || language,
        sort_by: status === 'upcoming' ? 'popularity.desc' : 'popularity.desc',
      };

      if (effectiveGenreId) {
        discoverParams.with_genres = effectiveGenreId;
      }

      if (status === 'now_playing') {
        discoverParams['primary_release_date.gte'] = fmtIsoDate(pastWindow);
        discoverParams['primary_release_date.lte'] = fmtIsoDate(today);
      } else {
        discoverParams['primary_release_date.gte'] = fmtIsoDate(tomorrow);
        discoverParams['primary_release_date.lte'] = fmtIsoDate(futureWindow);
      }

      let discoverResp = await tmdbFetch<{
        page: number;
        total_pages: number;
        total_results: number;
        results: TmdbMovieRaw[];
      }>('/discover/movie', discoverParams);

      // Broaden window cleanly if a regional language has fewer dated entries on page 1
      if (page === 1 && (!discoverResp.results || discoverResp.results.length === 0)) {
        const broadParams: Record<string, string | number> = {
          include_adult: 'false',
          include_video: 'false',
          language: 'en-US',
          page: 1,
          with_original_language: targetLang || language,
          sort_by: status === 'upcoming' ? 'primary_release_date.desc' : 'popularity.desc',
        };
        if (effectiveGenreId) broadParams.with_genres = effectiveGenreId;
        discoverResp = await tmdbFetch('/discover/movie', broadParams);
      }

      const movies = (discoverResp.results || []).map((m) => mapMovie(m, language, genreMap));

      res.json({
        tmdbConfigured: true,
        language,
        status,
        page: discoverResp.page || page,
        totalPages: Math.min(20, discoverResp.total_pages || 1),
        totalResults: discoverResp.total_results || movies.length,
        movies,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : '';
      const isAuthErr = errMsg.includes('401') || errMsg.toLowerCase().includes('invalid api key');
      const fallbackMovies = page === 1 ? queryFallbackMovies(language, status, query, genreId) : [];
      res.json({
        tmdbConfigured: true,
        usingFallback: true,
        message: isAuthErr
          ? describeTmdbIssue()
          : 'TMDB is temporarily unreachable. Showing curated movies with official trailers & artwork.',
        language,
        status,
        page: 1,
        totalPages: 1,
        totalResults: fallbackMovies.length,
        movies: fallbackMovies,
      });
    }
  });

  // Movie detail + cast + official YouTube trailer
  app.get('/api/movies/:id', async (req, res) => {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid movie ID.' });
      return;
    }

    const fallbackMatch = CURATED_FALLBACK_MOVIES.find((m) => m.id === id);
    if (fallbackMatch) {
      res.json(toFallbackMovieDetail(fallbackMatch));
      return;
    }

    if (!getTmdbKey()) {
      res.status(503).json({ tmdbConfigured: false, error: 'TMDB_API_KEY is not configured on the server.' });
      return;
    }
    try {
      const genreMap = await getGenreMap();
      const raw = await tmdbFetch<
        TmdbMovieRaw & {
          runtime?: number | null;
          tagline?: string;
          credits?: {
            cast?: { id: number; name: string; character?: string; profile_path?: string | null }[];
            crew?: { job?: string; name?: string }[];
          };
          videos?: {
            results?: { key?: string; name?: string; site?: string; type?: string; official?: boolean }[];
          };
        }
      >(`/movie/${id}`, {
        language: 'en-US',
        append_to_response: 'credits,videos',
      });

      const base = mapMovie(raw, (raw.original_language as LanguageCode) || 'en', genreMap);
      const director = raw.credits?.crew?.find((c) => c.job === 'Director')?.name || null;
      const cast = (raw.credits?.cast || []).slice(0, 10).map((c) => ({
        id: c.id,
        name: c.name,
        character: c.character || '',
        profileUrl: safeTmdbImage(TMDB_PROFILE_W185, c.profile_path),
      }));

      const ytVideos = (raw.videos?.results || []).filter(
        (v) => v.site === 'YouTube' && v.key && /^[A-Za-z0-9_-]{6,20}$/.test(v.key)
      );
      const pickedVideo =
        ytVideos.find((v) => v.official && v.type === 'Trailer') ||
        ytVideos.find((v) => v.type === 'Trailer') ||
        ytVideos.find((v) => v.type === 'Teaser') ||
        ytVideos[0] ||
        null;

      res.json({
        ...base,
        runtime: typeof raw.runtime === 'number' && raw.runtime > 0 ? raw.runtime : null,
        tagline: raw.tagline || '',
        director,
        cast,
        trailer: pickedVideo
          ? {
              key: pickedVideo.key!,
              name: pickedVideo.name || 'Official Trailer',
              site: 'YouTube',
              official: Boolean(pickedVideo.official),
            }
          : null,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to load movie details from TMDB.',
      });
    }
  });

  // Multi-theatre & multi-screen auditorium catalog
  app.get('/api/showtimes', (req, res) => {
    const cityParam = typeof req.query.city === 'string' ? req.query.city.trim() : CITIES[0];
    const selectedCity = CITIES.includes(cityParam) ? cityParam : CITIES[0];
    res.json({
      cities: CITIES,
      selectedCity,
      dates: getUpcomingDates(),
      theatres: getTheatresForCity(selectedCity),
      pricing: PRICING,
    });
  });

  // Individual auditorium 3D layout & seat coordinate blueprint
  app.get('/api/theatres/:theatreId/screens/:screenId/layout', (req, res) => {
    const theatreId = String(req.params.theatreId || '').trim();
    const screenId = String(req.params.screenId || '').trim();
    const cityParam = typeof req.query.city === 'string' ? req.query.city.trim() : '';
    const found = cityParam
      ? findTheatreAndScreen(cityParam, theatreId, screenId)
      : findScreenByIdGlobal(theatreId, screenId);
    if (!found || found.screen.id !== screenId) {
      res.status(404).json({ error: 'Theatre screen layout not found.' });
      return;
    }
    res.json({
      theatreId: found.theatre.id,
      theatreName: found.theatre.name,
      city: found.theatre.city,
      screen: found.screen,
    });
  });

  // Live booked seats for a specific showtime & screen
  app.get('/api/bookings/availability', (req, res) => {
    const movieId = Number.parseInt(String(req.query.movieId || ''), 10);
    const theatreId = typeof req.query.theatreId === 'string' ? req.query.theatreId.trim() : '';
    const screenId = typeof req.query.screenId === 'string' ? req.query.screenId.trim() : '';
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : '';
    const time = typeof req.query.time === 'string' ? req.query.time.trim() : '';

    if (!Number.isFinite(movieId) || !theatreId || !date || !time) {
      res.status(400).json({ error: 'Missing showtime details.' });
      return;
    }

    const store = ensureStore();
    const bookedSeats = store.bookings
      .filter(
        (b) =>
          b.movieId === movieId &&
          b.theatreId === theatreId &&
          b.date === date &&
          b.time === time &&
          (!screenId || !b.screenId || b.screenId === screenId)
      )
      .flatMap((b) => b.seats.map((s) => s.id));

    res.json({ bookedSeats: [...new Set(bookedSeats)] });
  });

  // Create booking (server strictly blocks double booking via mutex lock)
  app.post('/api/bookings', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.user!;
      const body = req.body || {};

      const movieId = Number.parseInt(String(body.movieId || ''), 10);
      const movieTitle = typeof body.movieTitle === 'string' ? body.movieTitle.trim().slice(0, 140) : '';
      const rawLang = typeof body.language === 'string' ? body.language.toLowerCase() : 'en';
      const language: LanguageCode = VALID_LANGUAGES.has(rawLang as LanguageCode) ? (rawLang as LanguageCode) : 'en';
      const city = typeof body.city === 'string' ? body.city.trim() : '';
      const theatreId = typeof body.theatreId === 'string' ? body.theatreId.trim() : '';
      const screenId = typeof body.screenId === 'string' ? body.screenId.trim() : '';
      const date = typeof body.date === 'string' ? body.date.trim() : '';
      const time = typeof body.time === 'string' ? body.time.trim() : '';
      const paymentMethod = typeof body.paymentMethod === 'string' ? body.paymentMethod.trim().slice(0, 40) : 'Demo UPI';
      const isAllowedArt = (u: unknown): u is string =>
        typeof u === 'string' &&
        (u.startsWith('https://image.tmdb.org/t/p/') || u.startsWith('https://i.ytimg.com/vi/'));
      const posterUrl = isAllowedArt(body.posterUrl) ? body.posterUrl : null;
      const backdropUrl = isAllowedArt(body.backdropUrl) ? body.backdropUrl : null;

      if (!Number.isFinite(movieId) || movieId <= 0 || !movieTitle) {
        res.status(400).json({ error: 'Invalid movie selection.' });
        return;
      }
      if (!CITIES.includes(city)) {
        res.status(400).json({ error: 'Please select a supported city.' });
        return;
      }
      const match = findTheatreAndScreen(city, theatreId, screenId || undefined);
      if (!match) {
        res.status(400).json({ error: 'Please select a valid theatre and screen for the chosen city.' });
        return;
      }
      const { theatre, screen } = match;
      const validDates = new Set(getUpcomingDates().map((d) => d.value));
      if (!validDates.has(date)) {
        res.status(400).json({ error: 'Please select a valid show date.' });
        return;
      }
      if (!screen.times.includes(time)) {
        res.status(400).json({ error: 'Please select a valid showtime for this screen.' });
        return;
      }

      const rawSeats: unknown[] = Array.isArray(body.seats) ? body.seats : [];
      const uniqueSeatIds: string[] = Array.from(
        new Set<string>(rawSeats.map((s: unknown) => String(s).trim().toUpperCase()))
      ).filter(Boolean);
      if (uniqueSeatIds.length === 0) {
        res.status(400).json({ error: 'Please select at least one seat.' });
        return;
      }
      if (uniqueSeatIds.length > 10) {
        res.status(400).json({ error: 'You can book up to 10 seats per transaction.' });
        return;
      }

      const screenSeatMap = getScreenSeatMap(screen);
      const pricedSeats: { id: string; tier: SeatTier; price: number }[] = [];
      for (const sid of uniqueSeatIds) {
        const seatItem = screenSeatMap.get(sid);
        if (!seatItem) {
          const fallback = getSeatTierAndPrice(sid);
          if (!fallback) {
            res.status(400).json({ error: `Invalid seat code ${sid} for ${screen.name}.` });
            return;
          }
          pricedSeats.push({ id: sid, tier: fallback.tier, price: fallback.price });
        } else {
          pricedSeats.push({ id: sid, tier: seatItem.tier, price: seatItem.price });
        }
      }

      // Server-side authoritative pricing using the selected screen's pricing
      const subtotal = pricedSeats.reduce((sum, s) => sum + s.price, 0);
      const convenienceFee = pricedSeats.length * screen.pricing.convenienceFeePerSeat;
      const gst = Number(((subtotal + convenienceFee) * screen.pricing.gstRate).toFixed(2));
      const total = Number((subtotal + convenienceFee + gst).toFixed(2));

      const bookingId = `MM-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const paymentRef = `PAY-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

      const lockResult = await withStoreLock(() => {
        const store = ensureStore();
        const takenSet = new Set(
          store.bookings
            .filter(
              (b) =>
                b.movieId === movieId &&
                b.theatreId === theatreId &&
                b.date === date &&
                b.time === time &&
                (!b.screenId || b.screenId === screen.id)
            )
            .flatMap((b) => b.seats.map((s) => s.id))
        );

        const conflicts = uniqueSeatIds.filter((sid) => takenSet.has(sid));
        if (conflicts.length > 0) {
          return { conflict: conflicts, booking: null as StoredBooking | null };
        }

        const pendingEmail: EmailNotificationStatus = {
          status: 'missing_secrets',
          message: 'Dispatching notification...',
        };

        const qrPayload = JSON.stringify({
          id: bookingId,
          movie: movieTitle,
          theatre: theatre.name,
          screen: screen.name,
          date,
          time,
          seats: uniqueSeatIds,
          total,
        });

        const booking: StoredBooking = {
          id: bookingId,
          userId: user.id,
          userName: user.name,
          userEmail: user.email,
          userPhone: user.phone,
          movieId,
          movieTitle,
          language,
          languageLabel: LANGUAGE_LABELS[language],
          posterUrl,
          backdropUrl,
          city,
          theatreId: theatre.id,
          theatreName: theatre.name,
          screenId: screen.id,
          screenLabel: screen.name,
          date,
          time,
          seats: pricedSeats,
          subtotal,
          convenienceFee,
          gst,
          total,
          paymentMethod,
          paymentRef,
          createdAt: new Date().toISOString(),
          qrPayload,
          emailNotification: pendingEmail,
        };

        store.bookings.unshift(booking);
        writeStore(store);
        return { conflict: [] as string[], booking };
      });

      if (lockResult.conflict.length > 0 || !lockResult.booking) {
        res.status(409).json({
          error: `Seat${lockResult.conflict.length > 1 ? 's' : ''} ${lockResult.conflict.join(', ')} already booked by another guest. Please pick different seats.`,
          conflicts: lockResult.conflict,
        });
        return;
      }

      // Publish to Amazon SNS AFTER booking is durably saved; never roll back booking on email failure
      const emailNotification = await publishBookingToSns(lockResult.booking);
      const finalBooking: StoredBooking = {
        ...lockResult.booking,
        emailNotification,
      };

      await withStoreLock(() => {
        const store = ensureStore();
        const idx = store.bookings.findIndex((b) => b.id === finalBooking.id);
        if (idx >= 0) {
          store.bookings[idx].emailNotification = emailNotification;
          writeStore(store);
        }
      });

      res.status(201).json({ booking: finalBooking });
    } catch {
      res.status(500).json({ error: 'Unable to complete booking right now. Please try again.' });
    }
  });

  // User's booking history
  app.get('/api/bookings/my', requireAuth, (req: AuthedRequest, res) => {
    const store = ensureStore();
    const mine = store.bookings.filter((b) => b.userId === req.user!.id);
    res.json({ bookings: mine });
  });

  // Retry SMS / Email delivery for an existing booking
  app.post('/api/bookings/:id/resend-notification', requireAuth, async (req: AuthedRequest, res) => {
    const bookingId = String(req.params.id || '').trim();
    const store = ensureStore();
    const found = store.bookings.find((b) => b.id === bookingId && b.userId === req.user!.id);
    if (!found) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }
    const emailNotification = await publishBookingToSns(found);
    let updated: StoredBooking = { ...found, emailNotification };
    await withStoreLock(() => {
      const latest = ensureStore();
      const idx = latest.bookings.findIndex((b) => b.id === bookingId && b.userId === req.user!.id);
      if (idx >= 0) {
        latest.bookings[idx].emailNotification = emailNotification;
        updated = latest.bookings[idx];
        writeStore(latest);
      }
    });
    res.json({ booking: updated });
  });

  // Cancel a booking and immediately unlock its seats for other guests
  app.delete('/api/bookings/:id', requireAuth, async (req: AuthedRequest, res) => {
    const bookingId = String(req.params.id || '').trim();
    const removed = await withStoreLock(() => {
      const store = ensureStore();
      const idx = store.bookings.findIndex((b) => b.id === bookingId && b.userId === req.user!.id);
      if (idx < 0) return null;
      const [deleted] = store.bookings.splice(idx, 1);
      writeStore(store);
      return deleted;
    });
    if (!removed) {
      res.status(404).json({ error: 'Booking not found.' });
      return;
    }
    res.json({
      cancelled: true,
      bookingId: removed.id,
      releasedSeats: removed.seats.map((s) => s.id),
    });
  });

  // Clean JSON 404 for unknown API routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Clean JSON error handler (e.g. malformed JSON request bodies)
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    res.status(500).json({ error: 'Unexpected server error.' });
  });

  // Mount Vite in dev, static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Movie Magic server listening on http://localhost:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start Movie Magic server:', err);
  process.exit(1);
});
