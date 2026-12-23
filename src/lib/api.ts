import type {
  BookingRecord,
  EmailNotificationStatus,
  GenreItem,
  LanguageCode,
  MovieDetail,
  MoviesApiResponse,
  MovieStatus,
  PricingConfig,
  SeatDef,
  ServerConfigStatus,
  ShowtimesResponse,
  UserProfile,
} from '../types';

// Optional external Flask API base URL (empty by default so relative /api routes stay active)
const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

// In-memory auth token store (never written to localStorage/sessionStorage)
let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export class ApiError extends Error {
  status: number;
  conflicts?: string[];
  constructor(message: string, status: number, conflicts?: string[]) {
    super(message);
    this.status = status;
    this.conflicts = conflicts;
  }
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  const targetUrl = API_BASE && url.startsWith('/api/') ? `${API_BASE}${url}` : url;
  const res = await fetch(targetUrl, { ...options, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    const message = typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    const conflicts = Array.isArray(data.conflicts) ? (data.conflicts as string[]) : undefined;
    throw new ApiError(message, res.status, conflicts);
  }
  return data as T;
}

export function fetchConfigStatus(): Promise<ServerConfigStatus> {
  return apiFetch<ServerConfigStatus>('/api/config/status');
}

export function registerAccount(input: {
  name: string;
  email?: string;
  phone?: string;
  password: string;
}): Promise<{ token: string; user: UserProfile }> {
  return apiFetch('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function loginAccount(input: {
  identifier: string;
  password: string;
}): Promise<{ token: string; user: UserProfile }> {
  return apiFetch('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function fetchMe(): Promise<{ user: UserProfile }> {
  return apiFetch('/api/auth/me');
}

export function resubscribeSns(): Promise<{ snsSubscription: EmailNotificationStatus }> {
  return apiFetch('/api/auth/sns-resubscribe', { method: 'POST' });
}

export function fetchGenres(): Promise<{ tmdbConfigured: boolean; genres: GenreItem[] }> {
  return apiFetch('/api/genres');
}

export function fetchMovies(params: {
  language: LanguageCode;
  status: MovieStatus;
  page?: number;
  query?: string;
  genreId?: string;
}): Promise<MoviesApiResponse> {
  const qs = new URLSearchParams({
    language: params.language,
    status: params.status,
    page: String(params.page || 1),
  });
  if (params.query) qs.set('query', params.query);
  if (params.genreId) qs.set('genreId', params.genreId);
  return apiFetch<MoviesApiResponse>(`/api/movies?${qs.toString()}`);
}

export function fetchMovieDetail(movieId: number): Promise<MovieDetail> {
  return apiFetch<MovieDetail>(`/api/movies/${movieId}`);
}

export function fetchShowtimes(city?: string): Promise<ShowtimesResponse> {
  const qs = city ? `?city=${encodeURIComponent(city)}` : '';
  return apiFetch<ShowtimesResponse>(`/api/showtimes${qs}`);
}

export function fetchScreenLayout(
  theatreId: string,
  screenId: string,
  city?: string
): Promise<{ theatreId: string; screen: import('../../shared/auditoriums').AuditoriumScreenDef }> {
  const qs = city ? `?city=${encodeURIComponent(city)}` : '';
  return apiFetch(
    `/api/theatres/${encodeURIComponent(theatreId)}/screens/${encodeURIComponent(screenId)}/layout${qs}`
  );
}

export function fetchBookedSeats(params: {
  movieId: number;
  theatreId: string;
  screenId?: string;
  date: string;
  time: string;
}): Promise<{ bookedSeats: string[] }> {
  const qs = new URLSearchParams({
    movieId: String(params.movieId),
    theatreId: params.theatreId,
    date: params.date,
    time: params.time,
  });
  if (params.screenId) qs.set('screenId', params.screenId);
  return apiFetch(`/api/bookings/availability?${qs.toString()}`);
}

export function createBooking(payload: {
  movieId: number;
  movieTitle: string;
  language: LanguageCode;
  posterUrl: string | null;
  backdropUrl: string | null;
  city: string;
  theatreId: string;
  screenId?: string;
  date: string;
  time: string;
  seats: string[];
  paymentMethod: string;
}): Promise<{ booking: BookingRecord }> {
  return apiFetch('/api/bookings', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchMyBookings(): Promise<{ bookings: BookingRecord[] }> {
  return apiFetch('/api/bookings/my');
}

export function resendBookingNotification(bookingId: string): Promise<{ booking: BookingRecord }> {
  return apiFetch(`/api/bookings/${encodeURIComponent(bookingId)}/resend-notification`, {
    method: 'POST',
  });
}

export function cancelBooking(bookingId: string): Promise<{ cancelled: boolean; bookingId: string; releasedSeats: string[] }> {
  return apiFetch(`/api/bookings/${encodeURIComponent(bookingId)}`, {
    method: 'DELETE',
  });
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: amount % 1 === 0 ? 0 : 2,
  }).format(amount);
}

export function buildSeatRows(pricing: PricingConfig): { row: string; tier: 'Silver' | 'Gold' | 'Recliner'; price: number; seats: SeatDef[] }[] {
  const rows: { row: string; tier: 'Silver' | 'Gold' | 'Recliner'; count: number }[] = [
    { row: 'A', tier: 'Silver', count: 10 },
    { row: 'B', tier: 'Silver', count: 10 },
    { row: 'C', tier: 'Silver', count: 10 },
    { row: 'D', tier: 'Gold', count: 10 },
    { row: 'E', tier: 'Gold', count: 10 },
    { row: 'F', tier: 'Gold', count: 10 },
    { row: 'G', tier: 'Gold', count: 10 },
    { row: 'H', tier: 'Recliner', count: 8 },
    { row: 'I', tier: 'Recliner', count: 8 },
  ];

  return rows.map((r) => {
    const mid = Math.floor(r.count / 2);
    const price = pricing[r.tier];
    const seats: SeatDef[] = [];
    for (let i = 1; i <= r.count; i += 1) {
      seats.push({
        id: `${r.row}${i}`,
        row: r.row,
        number: i,
        tier: r.tier,
        price,
        aisleAfter: i === mid,
      });
    }
    return { row: r.row, tier: r.tier, price, seats };
  });
}

export const LANGUAGE_TABS: { code: LanguageCode; label: string; native: string }[] = [
  { code: 'te', label: 'Telugu', native: 'తెలుగు' },
  { code: 'hi', label: 'Hindi', native: 'हिन्दी' },
  { code: 'en', label: 'English', native: 'English' },
  { code: 'ta', label: 'Tamil', native: 'தமிழ்' },
];
