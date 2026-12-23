import type {
  AuditoriumLayoutType,
  AuditoriumScreenDef,
  PricingConfig,
  SeatCategory,
  SeatLayoutItem,
  SeatTier,
  TheatreCatalogItem,
} from '../shared/auditoriums';

export type {
  AuditoriumLayoutType,
  AuditoriumScreenDef,
  PricingConfig,
  SeatCategory,
  SeatLayoutItem,
  SeatTier,
  TheatreCatalogItem,
};

export type LanguageCode = 'te' | 'hi' | 'en' | 'ta';

export type MovieStatus = 'now_playing' | 'upcoming';

export type AppView = 'discover' | 'upcoming' | 'booking' | 'bookings';

export interface EmailNotificationStatus {
  status: 'sent' | 'subscribed_pending_confirmation' | 'missing_secrets' | 'failed';
  message: string;
  messageId?: string;
  subscriptionArn?: string;
  missingVars?: string[];
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  phone?: string;
  createdAt: string;
  authProvider?: 'firebase' | 'server';
  snsSubscription?: EmailNotificationStatus;
}

export interface GenreItem {
  id: number;
  name: string;
}

export interface MovieItem {
  id: number;
  title: string;
  originalTitle: string;
  language: LanguageCode;
  languageLabel: string;
  overview: string;
  releaseDate: string;
  voteAverage: number;
  voteCount: number;
  popularity: number;
  posterUrl: string | null;
  backdropUrl: string | null;
  genreIds: number[];
  genres: string[];
  adult: boolean;
}

export interface CastMember {
  id: number;
  name: string;
  character: string;
  profileUrl: string | null;
}

export interface MovieDetail extends MovieItem {
  runtime: number | null;
  tagline: string;
  director: string | null;
  cast: CastMember[];
  trailer: {
    key: string;
    name: string;
    site: string;
    official: boolean;
  } | null;
}

export interface MoviesApiResponse {
  tmdbConfigured: boolean;
  usingFallback?: boolean;
  message?: string;
  language: LanguageCode;
  status: MovieStatus;
  page: number;
  totalPages: number;
  totalResults: number;
  movies: MovieItem[];
}

export type Theatre = TheatreCatalogItem;

export interface ShowtimesResponse {
  cities: string[];
  selectedCity: string;
  dates: { value: string; label: string; dayName: string; dateNum: string }[];
  theatres: TheatreCatalogItem[];
  pricing: PricingConfig;
}

export interface SeatDef {
  id: string;
  row: string;
  number: number;
  tier: SeatTier;
  price: number;
  aisleAfter?: boolean;
}

export interface BookingRecord {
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
  showtimeKey?: string;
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

export interface ServerConfigStatus {
  tmdbConfigured: boolean;
  snsConfigured: boolean;
  snsRegion: string | null;
  missingAwsVars: string[];
}
