import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  ArrowLeft,
  Box,
  Building2,
  Calendar,
  Check,
  CreditCard,
  Eye,
  Grid,
  Info,
  MapPin,
  MonitorPlay,
  ShieldCheck,
  Smartphone,
  Star,
  Ticket,
  Volume2,
  X,
} from 'lucide-react';
import {
  ApiError,
  createBooking,
  fetchBookedSeats,
  fetchShowtimes,
  formatInr,
} from '../lib/api';
import {
  createFirestoreBooking,
  getShowtimeBookedSeats,
  SeatConflictError,
} from '../lib/firestoreDb';
import { getScreenSeatMap } from '../../shared/auditoriums';
import type {
  AuditoriumScreenDef,
  BookingRecord,
  MovieItem,
  ShowtimesResponse,
  TheatreCatalogItem,
  UserProfile,
} from '../types';
import { Auditorium3D, type AuditoriumCameraMode } from './three/Auditorium3D';
import { SeatMap } from './SeatMap';
import { BookingSuccessTicket } from './BookingSuccessTicket';

interface BookingFlowViewProps {
  movie: MovieItem;
  city: string;
  user: UserProfile | null;
  snsConfigured?: boolean;
  onCityChange: (city: string) => void;
  onRequireAuth: (note: string) => void;
  onBack: () => void;
  onOpenMyBookings: () => void;
}

type BookingStage = 'showtime' | 'seats' | 'payment' | 'success';

const PAYMENT_OPTIONS = [
  { id: 'Demo UPI', label: 'UPI (Demo)', icon: Smartphone, desc: 'Instant demo confirmation' },
  { id: 'Demo Card', label: 'Card (Demo)', icon: CreditCard, desc: 'Visa / Mastercard demo' },
  { id: 'Demo NetBanking', label: 'NetBanking (Demo)', icon: Building2, desc: 'Simulated bank checkout' },
];

const LAYOUT_BADGE_STYLES: Record<AuditoriumScreenDef['layoutType'], string> = {
  standard_rect: 'bg-[#172554]/80 border-[#38bdf8]/45 text-[#bae6fd]',
  luxury_recliner: 'bg-[#2e1065]/80 border-[#c084fc]/50 text-[#e9d5ff]',
  imax_mega: 'bg-[#2b2009]/85 border-[#f4c44e]/55 text-[#fde68a]',
  premium_amphitheatre: 'bg-[#3b0b2d]/85 border-[#f02aa6]/55 text-[#fbcfe8]',
};

export function BookingFlowView({
  movie,
  city,
  user,
  snsConfigured = false,
  onCityChange,
  onRequireAuth,
  onBack,
  onOpenMyBookings,
}: BookingFlowViewProps) {
  const [stage, setStage] = useState<BookingStage>('showtime');
  const [showtimesData, setShowtimesData] = useState<ShowtimesResponse | null>(null);
  const [loadingShowtimes, setLoadingShowtimes] = useState(true);

  const [selectedTheatreId, setSelectedTheatreId] = useState('');
  const [selectedScreenByTheatre, setSelectedScreenByTheatre] = useState<Record<string, string>>({});
  const [selectedScreenId, setSelectedScreenId] = useState('');
  const [expandedInfoId, setExpandedInfoId] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState('');
  const [selectedTime, setSelectedTime] = useState('');

  const [bookedSeats, setBookedSeats] = useState<string[]>([]);
  const [loadingSeats, setLoadingSeats] = useState(false);
  const [selectedSeats, setSelectedSeats] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<'3d' | '2d'>('3d');
  const [cameraMode, setCameraMode] = useState<AuditoriumCameraMode>('overview');
  const [povSeatId, setPovSeatId] = useState<string | null>(null);

  const [paymentMethod, setPaymentMethod] = useState('Demo UPI');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoToast, setInfoToast] = useState<string | null>(null);
  const [confirmedBooking, setConfirmedBooking] = useState<BookingRecord | null>(null);

  // Load multi-theatre & multi-screen catalog for selected city
  useEffect(() => {
    let cancelled = false;
    setLoadingShowtimes(true);
    setError(null);
    fetchShowtimes(city)
      .then((res) => {
        if (cancelled) return;
        setShowtimesData(res);
        setSelectedDate((prev) =>
          res.dates.some((d) => d.value === prev) ? prev : res.dates[0]?.value || ''
        );

        const defaultTheatre =
          res.theatres.find((t) => t.id === selectedTheatreId) || res.theatres[0];
        if (defaultTheatre) {
          setSelectedTheatreId(defaultTheatre.id);
          const screenMap: Record<string, string> = {};
          res.theatres.forEach((t) => {
            screenMap[t.id] = t.screens[0]?.id || '';
          });
          setSelectedScreenByTheatre(screenMap);
          const defaultScreen = defaultTheatre.screens[0];
          if (defaultScreen) {
            setSelectedScreenId(defaultScreen.id);
            setSelectedTime(defaultScreen.times[0] || '');
          }
        }
      })
      .catch(() => {
        if (!cancelled) setError('Could not load theatres, screens, and showtimes.');
      })
      .finally(() => {
        if (!cancelled) setLoadingShowtimes(false);
      });
    return () => {
      cancelled = true;
    };
  }, [city]);

  const activeTheatre: TheatreCatalogItem | null = useMemo(
    () => showtimesData?.theatres.find((t) => t.id === selectedTheatreId) || null,
    [showtimesData, selectedTheatreId]
  );

  const activeScreen: AuditoriumScreenDef | null = useMemo(() => {
    if (!activeTheatre) return null;
    return (
      activeTheatre.screens.find((s) => s.id === selectedScreenId) ||
      activeTheatre.screens[0] ||
      null
    );
  }, [activeTheatre, selectedScreenId]);

  const seatLookup = useMemo(() => {
    if (!activeScreen) return new Map();
    return getScreenSeatMap(activeScreen);
  }, [activeScreen]);

  // Load real booked seats scoped to (movieId, theatreId, screenId, date, time)
  useEffect(() => {
    if (!selectedTheatreId || !selectedScreenId || !selectedDate || !selectedTime) return;
    let cancelled = false;
    setLoadingSeats(true);
    setSelectedSeats([]);
    setPovSeatId(null);
    setCameraMode('overview');

    const params = {
      movieId: movie.id,
      theatreId: selectedTheatreId,
      screenId: selectedScreenId,
      date: selectedDate,
      time: selectedTime,
    };
    Promise.all([
      getShowtimeBookedSeats(params).catch(() => [] as string[]),
      fetchBookedSeats(params)
        .then((r) => r.bookedSeats)
        .catch(() => [] as string[]),
    ])
      .then(([fbSeats, serverSeats]) => {
        if (!cancelled) {
          setBookedSeats(Array.from(new Set([...fbSeats, ...serverSeats])));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSeats(false);
      });
    return () => {
      cancelled = true;
    };
  }, [movie.id, selectedTheatreId, selectedScreenId, selectedDate, selectedTime]);

  const pricing = activeScreen?.pricing ||
    showtimesData?.pricing || {
      Silver: 180,
      Gold: 290,
      Recliner: 490,
      convenienceFeePerSeat: 30,
      gstRate: 0.18,
    };

  const priceSummary = useMemo(() => {
    const subtotal = selectedSeats.reduce(
      (sum, sid) => sum + (seatLookup.get(sid)?.price || 0),
      0
    );
    const convenienceFee = selectedSeats.length * pricing.convenienceFeePerSeat;
    const gst = Number(((subtotal + convenienceFee) * pricing.gstRate).toFixed(2));
    const total = Number((subtotal + convenienceFee + gst).toFixed(2));
    return { subtotal, convenienceFee, gst, total };
  }, [selectedSeats, seatLookup, pricing]);

  const handleToggleSeat = (seatId: string) => {
    setError(null);
    setInfoToast(null);
    setSelectedSeats((prev) => {
      if (prev.includes(seatId)) {
        const next = prev.filter((id) => id !== seatId);
        if (povSeatId === seatId) {
          setPovSeatId(next[next.length - 1] || null);
          if (next.length === 0) setCameraMode('overview');
        }
        return next;
      }
      if (prev.length >= 10) {
        setError('You can select up to 10 seats per booking.');
        return prev;
      }
      setPovSeatId(seatId);
      return [...prev, seatId];
    });
  };

  const handleExperienceView = (targetSeatId?: string) => {
    const chosen = targetSeatId || povSeatId || selectedSeats[selectedSeats.length - 1] || null;
    if (!chosen) {
      setInfoToast('Tap any available seat first, then click "Experience Your View" to sit in it!');
      return;
    }
    setInfoToast(null);
    setPovSeatId(chosen);
    setViewMode('3d');
    setCameraMode('pov');
  };

  const handleSelectScreenInTheatre = (theatreId: string, screenId: string) => {
    setSelectedScreenByTheatre((prev) => ({ ...prev, [theatreId]: screenId }));
    setSelectedTheatreId(theatreId);
    setSelectedScreenId(screenId);
  };

  const handleEnterAuditorium = (
    theatre: TheatreCatalogItem,
    screen: AuditoriumScreenDef,
    time: string
  ) => {
    setError(null);
    setInfoToast(null);
    setSelectedTheatreId(theatre.id);
    setSelectedScreenByTheatre((prev) => ({ ...prev, [theatre.id]: screen.id }));
    setSelectedScreenId(screen.id);
    setSelectedTime(time);
    setCameraMode('overview');
    setStage('seats');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleProceedToPayment = () => {
    setError(null);
    setInfoToast(null);
    if (selectedSeats.length === 0) {
      setError('Select at least one seat to continue.');
      return;
    }
    if (!user) {
      onRequireAuth('Sign in or create an account to lock your seats and receive your QR e-ticket.');
      return;
    }
    setStage('payment');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePayAndBook = async () => {
    if (!user) {
      onRequireAuth('Please sign in to complete your booking.');
      return;
    }
    if (!activeTheatre || !activeScreen) {
      setError('Please select a theatre and screen first.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      // Revalidate fresh availability right before atomic booking write
      const checkParams = {
        movieId: movie.id,
        theatreId: activeTheatre.id,
        screenId: activeScreen.id,
        date: selectedDate,
        time: selectedTime,
      };
      const [preFb, preServer] = await Promise.all([
        getShowtimeBookedSeats(checkParams).catch(() => [] as string[]),
        fetchBookedSeats(checkParams)
          .then((r) => r.bookedSeats)
          .catch(() => [] as string[]),
      ]);
      const preLocked = new Set([...preFb, ...preServer]);
      const preConflicts = selectedSeats.filter((sid) => preLocked.has(sid));
      if (preConflicts.length > 0) {
        throw new SeatConflictError(preConflicts);
      }

      if (user.authProvider === 'firebase') {
        const booking = await createFirestoreBooking(
          user,
          {
            movieId: movie.id,
            movieTitle: movie.title,
            language: movie.language,
            city,
            theatreId: activeTheatre.id,
            theatreName: activeTheatre.name,
            screenId: activeScreen.id,
            screenLabel: activeScreen.name,
            date: selectedDate,
            time: selectedTime,
            seats: selectedSeats,
            paymentMethod,
            snsConfigured,
          },
          activeScreen.pricing
        );
        setConfirmedBooking(booking);
        setStage('success');
      } else {
        const res = await createBooking({
          movieId: movie.id,
          movieTitle: movie.title,
          language: movie.language,
          posterUrl: movie.posterUrl,
          backdropUrl: movie.backdropUrl,
          city,
          theatreId: activeTheatre.id,
          screenId: activeScreen.id,
          date: selectedDate,
          time: selectedTime,
          seats: selectedSeats,
          paymentMethod,
        });
        setConfirmedBooking(res.booking);
        setStage('success');
      }
    } catch (err) {
      if (err instanceof SeatConflictError || (err instanceof ApiError && err.status === 409)) {
        setError(err.message);
        const params = {
          movieId: movie.id,
          theatreId: activeTheatre.id,
          screenId: activeScreen.id,
          date: selectedDate,
          time: selectedTime,
        };
        const [fbSeats, serverSeats] = await Promise.all([
          getShowtimeBookedSeats(params).catch(() => [] as string[]),
          fetchBookedSeats(params)
            .then((r) => r.bookedSeats)
            .catch(() => [] as string[]),
        ]);
        const merged = Array.from(new Set([...fbSeats, ...serverSeats]));
        setBookedSeats(merged);
        const locked = new Set(merged);
        setSelectedSeats((prev) => prev.filter((id) => !locked.has(id)));
        setStage('seats');
      } else if (err instanceof ApiError && err.status === 401) {
        onRequireAuth('Your session expired. Please sign in again to finish booking.');
      } else {
        setError(err instanceof Error ? err.message : 'Unable to complete booking.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (stage === 'success' && confirmedBooking) {
    return (
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        <BookingSuccessTicket
          booking={confirmedBooking}
          onViewMyBookings={onOpenMyBookings}
          onBookAnother={onBack}
        />
      </section>
    );
  }

  return (
    <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-6">
      {/* Top breadcrumb bar + Booking Stepper */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={
            stage === 'showtime'
              ? onBack
              : () => setStage(stage === 'payment' ? 'seats' : 'showtime')
          }
          className="inline-flex items-center gap-2 text-sm font-medium text-[#c9c0df] hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          {stage === 'showtime'
            ? 'Back to Movies'
            : stage === 'seats'
              ? 'Change Theatre / Screen'
              : 'Back to 3D Auditorium'}
        </button>

        <ol className="flex items-center gap-2 sm:gap-4 text-xs font-medium">
          {[
            { id: 'showtime', label: 'Theatre & Screen' },
            { id: 'seats', label: '3D Auditorium' },
            { id: 'payment', label: 'Summary & Pay' },
          ].map((step, idx) => {
            const order = ['showtime', 'seats', 'payment'];
            const currentIdx = order.indexOf(stage);
            const active = idx === currentIdx;
            const done = idx < currentIdx;
            return (
              <li key={step.id} className="flex items-center gap-2">
                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center font-mono-tech text-[11px] font-semibold border ${
                    done
                      ? 'bg-[#f4c44e] border-[#f4c44e] text-[#110820]'
                      : active
                        ? 'bg-[#f02aa6] border-[#f02aa6] text-white'
                        : 'bg-white/6 border-white/15 text-[#8f82ab]'
                  }`}
                >
                  {done ? <Check className="w-3.5 h-3.5" /> : idx + 1}
                </span>
                <span
                  className={
                    active ? 'text-white' : done ? 'text-[#f4c44e]' : 'text-[#8f82ab]'
                  }
                >
                  {step.label}
                </span>
              </li>
            );
          })}
        </ol>
      </div>

      {/* Movie summary banner */}
      <div className="mm-glass rounded-2xl p-4 sm:p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="font-mono-tech text-[11px] text-[#f4c44e]">
            {movie.languageLabel.toUpperCase()} ·{' '}
            {movie.genres.slice(0, 2).join(', ') || 'FEATURE FILM'}
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-extrabold text-white leading-none">
            {movie.title}
          </h1>
          <p className="text-xs sm:text-sm text-[#bfb4d8]">
            {stage === 'showtime'
              ? `Choose from ${showtimesData?.theatres.length || 4} unique theatres with individual 3D auditoriums in ${city}`
              : `${activeTheatre?.name || city} · ${activeScreen?.name || ''} · ${selectedDate} · ${selectedTime}`}
          </p>
        </div>

        <label className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#0c0717] border border-white/14 shrink-0">
          <MapPin className="w-4 h-4 text-[#f02aa6]" />
          <select
            value={city}
            onChange={(e) => {
              onCityChange(e.target.value);
              setStage('showtime');
            }}
            aria-label="Select city"
            className="bg-transparent text-sm font-medium text-white outline-none pr-1"
          >
            {(showtimesData?.cities || [city]).map((c) => (
              <option key={c} value={c} className="bg-[#120b20] text-white">
                {c}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && (
        <div className="rounded-xl bg-rose-500/12 border border-rose-400/35 px-4 py-3 text-sm text-rose-100 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-300" />
            <span>{error}</span>
          </div>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">
            <X className="w-4 h-4 opacity-70 hover:opacity-100" />
          </button>
        </div>
      )}

      {infoToast && (
        <div className="rounded-xl bg-[#f4c44e]/12 border border-[#f4c44e]/40 px-4 py-3 text-sm text-[#fde68a] flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <Eye className="w-4 h-4 shrink-0" />
            <span>{infoToast}</span>
          </div>
          <button type="button" onClick={() => setInfoToast(null)} aria-label="Dismiss notice">
            <X className="w-4 h-4 opacity-70 hover:opacity-100" />
          </button>
        </div>
      )}

      <AnimatePresence mode="wait">
        {/* STAGE 1: MULTI-THEATRE, MULTI-SCREEN, DATE & SHOWTIME */}
        {stage === 'showtime' && (
          <motion.div
            key="stage-showtime"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.25 }}
            className="space-y-6"
          >
            {loadingShowtimes ? (
              <div className="space-y-4">
                <div className="h-16 rounded-2xl mm-skeleton" />
                <div className="h-44 rounded-2xl mm-skeleton" />
                <div className="h-44 rounded-2xl mm-skeleton" />
              </div>
            ) : (
              <>
                {/* Date Selector */}
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-medium text-[#b8abcf]">
                    <Calendar className="w-4 h-4 text-[#f4c44e]" />
                    <span>Select Show Date</span>
                  </div>
                  <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                    {showtimesData?.dates.map((d) => {
                      const active = selectedDate === d.value;
                      return (
                        <button
                          key={d.value}
                          type="button"
                          onClick={() => setSelectedDate(d.value)}
                          className={`px-4 py-2.5 rounded-xl border text-left transition-all shrink-0 ${
                            active
                              ? 'bg-gradient-to-b from-[#f02aa6] to-[#be187f] border-[#f4c44e]/75 text-white shadow-[0_8px_22px_rgba(240,42,166,0.35)]'
                              : 'bg-[#120b21] border-white/10 text-[#cbbfe5] hover:border-white/25 hover:text-white'
                          }`}
                        >
                          <div className="text-[11px] opacity-85">{d.dayName}</div>
                          <div className="font-mono-tech text-sm font-semibold">{d.dateNum}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* BookMyShow-Style Multiple Theatre Cards */}
                <div className="grid gap-5">
                  {showtimesData?.theatres.map((theatre) => {
                    const chosenScreenId =
                      selectedScreenByTheatre[theatre.id] || theatre.screens[0]?.id;
                    const chosenScreen =
                      theatre.screens.find((s) => s.id === chosenScreenId) || theatre.screens[0];
                    const infoOpen = expandedInfoId === theatre.id;
                    const isCurrentTheatre = selectedTheatreId === theatre.id;

                    return (
                      <article
                        key={theatre.id}
                        className={`mm-glass rounded-2xl p-5 sm:p-6 space-y-5 border transition-colors ${
                          isCurrentTheatre ? 'border-[#f4c44e]/50' : 'border-white/10'
                        }`}
                      >
                        {/* Theatre header */}
                        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <h2 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight">
                                {theatre.name}
                              </h2>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#f4c44e]/15 border border-[#f4c44e]/40 font-mono-tech text-[11px] font-semibold text-[#f4c44e]">
                                <Star className="w-3 h-3 fill-current" />
                                {theatre.rating.toFixed(1)}
                              </span>
                              <span className="px-2 py-0.5 rounded-lg bg-emerald-500/12 border border-emerald-400/35 text-[11px] font-medium text-emerald-200">
                                Available · {movie.languageLabel}
                              </span>
                            </div>

                            <p className="text-xs text-[#b5a9ce] flex flex-wrap items-center gap-x-2 gap-y-1">
                              <span className="inline-flex items-center gap-1">
                                <MapPin className="w-3.5 h-3.5 text-[#f02aa6]" />
                                {theatre.area}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{theatre.screens.length} Unique Screens</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tech text-[#f4c44e]">
                                From {formatInr(theatre.startingPrice)}
                              </span>
                            </p>

                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                              {theatre.amenities.map((a) => (
                                <span
                                  key={a}
                                  className="px-2.5 py-0.5 rounded-md bg-white/6 border border-white/10 text-[11px] text-[#d4cae8]"
                                >
                                  {a}
                                </span>
                              ))}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setExpandedInfoId(infoOpen ? null : theatre.id)
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/6 hover:bg-white/12 border border-white/12 text-xs font-medium text-[#e5dcf9] self-start shrink-0 transition-colors"
                          >
                            <Info className="w-3.5 h-3.5 text-[#f4c44e]" />
                            {infoOpen ? 'Hide Details' : 'Theatre Info & Pricing'}
                          </button>
                        </div>

                        {/* Expandable Theatre Information & Dimensions */}
                        {infoOpen && (
                          <div className="rounded-xl bg-[#0b0615]/90 border border-white/10 p-4 text-xs text-[#cbbfe5] grid sm:grid-cols-2 gap-4">
                            <div className="space-y-1.5">
                              <p className="font-semibold text-white">About this Theatre</p>
                              <p className="leading-relaxed">{theatre.info}</p>
                              <p className="text-[#9e91ba]">{theatre.address}</p>
                            </div>
                            {chosenScreen && (
                              <div className="space-y-1.5">
                                <p className="font-semibold text-white">
                                  Selected Screen Specs ({chosenScreen.shortLabel})
                                </p>
                                <p>
                                  Hall: {chosenScreen.dimensions.width}m × {chosenScreen.dimensions.depth}m · Screen:{' '}
                                  {chosenScreen.screen.width}m × {chosenScreen.screen.height}m (
                                  {chosenScreen.screen.curvature > 0 ? 'Curved' : 'Flat'})
                                </p>
                                <p className="flex items-center gap-1.5">
                                  <Volume2 className="w-3.5 h-3.5 text-[#f02aa6]" />
                                  {chosenScreen.soundSystem} · {chosenScreen.format}
                                </p>
                                <p className="font-mono-tech text-[#f4c44e]">
                                  Blue {formatInr(chosenScreen.pricing.Silver)} · Gold{' '}
                                  {formatInr(chosenScreen.pricing.Gold)} · Recliner{' '}
                                  {formatInr(chosenScreen.pricing.Recliner)}
                                </p>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Multi-Screen Selector Tabs inside Theatre */}
                        <div className="space-y-3 pt-3 border-t border-white/8">
                          <div className="flex items-center gap-2 text-[11px] font-mono-tech text-[#a99cc4]">
                            <MonitorPlay className="w-3.5 h-3.5 text-[#f02aa6]" />
                            <span>SELECT SCREEN</span>
                          </div>

                          <div className="grid sm:grid-cols-2 gap-3">
                            {theatre.screens.map((scr) => {
                              const selected = chosenScreen?.id === scr.id;
                              return (
                                <button
                                  key={scr.id}
                                  type="button"
                                  onClick={() => handleSelectScreenInTheatre(theatre.id, scr.id)}
                                  className={`p-3.5 rounded-xl border text-left transition-all ${
                                    selected
                                      ? 'bg-[#f02aa6]/14 border-[#f02aa6] text-white'
                                      : 'bg-[#0b0615]/75 border-white/10 text-[#cbbfe5] hover:border-white/25'
                                  }`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-sm font-semibold text-white">
                                      {scr.name}
                                    </span>
                                    <span
                                      className={`px-2 py-0.5 rounded-md border text-[10px] font-mono-tech ${
                                        LAYOUT_BADGE_STYLES[scr.layoutType]
                                      }`}
                                    >
                                      {scr.layoutLabel}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-[#a79cbf] mt-1">
                                    {scr.format} · {scr.soundSystem} · {scr.totalSeats} seats
                                  </p>
                                  <p className="font-mono-tech text-[11px] text-[#f4c44e] mt-1.5">
                                    Prices: {formatInr(scr.pricing.Silver)} –{' '}
                                    {formatInr(scr.pricing.Recliner)}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Showtime Chips for the Chosen Screen */}
                        {chosenScreen && (
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
                            <div className="flex flex-wrap items-center gap-2.5">
                              {chosenScreen.times.map((time) => {
                                const isActiveTime =
                                  isCurrentTheatre &&
                                  selectedScreenId === chosenScreen.id &&
                                  selectedTime === time;
                                return (
                                  <button
                                    key={time}
                                    type="button"
                                    onClick={() =>
                                      handleEnterAuditorium(theatre, chosenScreen, time)
                                    }
                                    className={`px-4 py-2 rounded-xl border font-mono-tech text-xs font-semibold transition-all whitespace-nowrap ${
                                      isActiveTime
                                        ? 'bg-[#f4c44e] border-[#f4c44e] text-[#110820]'
                                        : 'bg-[#0b0616] border-white/15 text-[#f4e9ff] hover:border-[#f02aa6] hover:bg-[#f02aa6]/20'
                                    }`}
                                  >
                                    {time}
                                  </button>
                                );
                              })}
                            </div>
                            <span className="text-[11px] text-[#9e91ba] whitespace-nowrap">
                              Click a showtime to enter 3D auditorium
                            </span>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </>
            )}
          </motion.div>
        )}

        {/* STAGE 2: INDIVIDUAL 3D HOLOGRAPHIC AUDITORIUM + AUDIENCE POV */}
        {stage === 'seats' && activeTheatre && activeScreen && (
          <motion.div
            key="stage-seats"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.25 }}
            className="space-y-5"
          >
            {/* Quick screen switcher + 3D/2D mode bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {activeTheatre.screens.map((scr) => (
                  <button
                    key={scr.id}
                    type="button"
                    onClick={() => {
                      setSelectedScreenId(scr.id);
                      if (!scr.times.includes(selectedTime)) {
                        setSelectedTime(scr.times[0] || '');
                      }
                      setCameraMode('overview');
                    }}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                      scr.id === activeScreen.id
                        ? 'bg-[#f02aa6] border-[#f02aa6] text-white'
                        : 'bg-[#120b21] border-white/12 text-[#cbbfe5] hover:text-white'
                    }`}
                  >
                    {scr.shortLabel} · {scr.layoutLabel}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setViewMode('3d')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                    viewMode === '3d'
                      ? 'bg-[#f4c44e] border-[#f4c44e] text-[#110820]'
                      : 'bg-[#120b21] border-white/12 text-[#cbbfe5] hover:text-white'
                  }`}
                >
                  <Box className="w-3.5 h-3.5" />
                  3D Hologram
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('2d')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                    viewMode === '2d'
                      ? 'bg-[#f4c44e] border-[#f4c44e] text-[#110820]'
                      : 'bg-[#120b21] border-white/12 text-[#cbbfe5] hover:text-white'
                  }`}
                >
                  <Grid className="w-3.5 h-3.5" />
                  2D Map
                </button>
              </div>
            </div>

            {/* Main Auditorium Viewport */}
            <div className="rounded-3xl bg-[#07050c] border border-white/12 overflow-hidden shadow-[0_24px_60px_rgba(0,0,0,0.65)]">
              {viewMode === '3d' ? (
                <Auditorium3D
                  screen={activeScreen}
                  theatreName={activeTheatre.name}
                  movieTitle={movie.title}
                  languageLabel={movie.languageLabel}
                  showtimeLabel={`${selectedDate} · ${selectedTime}`}
                  bookedSeats={bookedSeats}
                  selectedSeats={selectedSeats}
                  povSeatId={povSeatId}
                  cameraMode={cameraMode}
                  onCameraModeChange={setCameraMode}
                  onRequestPov={() => handleExperienceView()}
                  onToggleSeat={handleToggleSeat}
                  onSwitchTo2D={() => setViewMode('2d')}
                  onWebglFallback={() => setViewMode('2d')}
                />
              ) : (
                <div className="px-4 sm:px-8 py-6">
                  <SeatMap
                    screen={activeScreen}
                    bookedSeats={bookedSeats}
                    selectedSeats={selectedSeats}
                    onToggleSeat={handleToggleSeat}
                    onConfirmSeats={handleProceedToPayment}
                    loading={loadingSeats}
                  />
                </div>
              )}

              {/* Compact Seat Color Legend Strip below viewport */}
              {viewMode === '3d' && (
                <div className="px-4 py-3 bg-[#0e081c] border-t border-white/10 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-[11px] sm:text-xs text-[#cbbfe5]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-sm bg-[#2563eb] border border-[#38bdf8]" />
                    Available · Blue ({formatInr(activeScreen.pricing.Silver)})
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-sm bg-[#d4a017] border border-[#f4c44e]" />
                    Premium · Gold ({formatInr(activeScreen.pricing.Gold)})
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3.5 h-3 rounded-sm bg-[#9333ea] border border-[#c084fc]" />
                    Recliner · Purple ({formatInr(activeScreen.pricing.Recliner)})
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-sm bg-[#16a34a] border border-[#4ade80]" />
                    Selected · Green
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-sm bg-[#7f1d1d] border border-[#ef4444]" />
                    Booked · Red
                  </span>
                </div>
              )}
            </div>

            {/* Selected Seat Chips + POV Preview Picker */}
            {selectedSeats.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#a89cc0] mr-1">Selected (tap seat to jump POV):</span>
                {selectedSeats.map((sid) => {
                  const item = seatLookup.get(sid);
                  const isPov = cameraMode === 'pov' && povSeatId === sid;
                  return (
                    <div
                      key={sid}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-mono-tech ${
                        isPov
                          ? 'bg-[#16a34a]/25 border-[#4ade80] text-white'
                          : 'bg-[#160f28] border-white/15 text-[#e5dcf9]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleExperienceView(sid)}
                        className="inline-flex items-center gap-1 hover:text-[#4ade80]"
                      >
                        <Eye className="w-3 h-3" />
                        {sid} · {item?.tier || 'Seat'} · {formatInr(item?.price || 0)}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleSeat(sid)}
                        aria-label={`Remove seat ${sid}`}
                        className="text-[#9e91ba] hover:text-rose-300"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Action Bar */}
            <div className="mm-glass-strong rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
              <div className="space-y-0.5">
                <p className="text-xs text-[#a89cc0]">
                  {selectedSeats.length > 0
                    ? `${selectedSeats.length} seat${selectedSeats.length > 1 ? 's' : ''} in ${activeScreen.name}`
                    : `Drag to rotate · Scroll/pinch to zoom · Click any seat in ${activeScreen.shortLabel}`}
                </p>
                <p className="font-mono-tech text-2xl font-bold text-white">
                  {selectedSeats.length > 0 ? formatInr(priceSummary.total) : '₹0'}
                  {selectedSeats.length > 0 && (
                    <span className="text-xs font-normal text-[#a79cbf] ml-2">
                      incl. fees & 18% GST
                    </span>
                  )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => handleExperienceView()}
                  className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-sm font-semibold text-white transition-colors whitespace-nowrap"
                >
                  <Eye className="w-4 h-4 text-[#4ade80]" />
                  Experience Your View
                </button>
                <button
                  type="button"
                  data-cursor="book"
                  disabled={selectedSeats.length === 0}
                  onClick={handleProceedToPayment}
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] disabled:opacity-45 disabled:pointer-events-none text-sm font-semibold text-white shadow-[0_8px_24px_rgba(240,42,166,0.38)] transition-all whitespace-nowrap"
                >
                  <Ticket className="w-4 h-4" />
                  Continue to Summary
                </button>
              </div>
            </div>
          </motion.div>
        )}

        {/* STAGE 3: BOOKING SUMMARY & PAYMENT */}
        {stage === 'payment' && activeTheatre && activeScreen && (
          <motion.div
            key="stage-payment"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ duration: 0.25 }}
            className="grid lg:grid-cols-5 gap-6 items-start"
          >
            {/* Demo payment selector */}
            <div className="lg:col-span-3 mm-glass rounded-2xl p-5 sm:p-6 space-y-5">
              <div>
                <p className="font-mono-tech text-[11px] text-[#f4c44e]">DEMO CHECKOUT</p>
                <h2 className="font-display text-3xl font-bold text-white mt-0.5">
                  Choose Payment Method
                </h2>
                <p className="text-xs text-[#a79cbf] mt-1">
                  No real money is charged. Seats are atomically revalidated right before locking your booking.
                </p>
              </div>

              <div className="space-y-2.5">
                {PAYMENT_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = paymentMethod === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPaymentMethod(opt.id)}
                      className={`w-full p-4 rounded-xl border flex items-center justify-between gap-4 text-left transition-all ${
                        active
                          ? 'bg-[#f02aa6]/14 border-[#f02aa6] text-white'
                          : 'bg-[#0c0717] border-white/10 text-[#cbbfe5] hover:border-white/25'
                      }`}
                    >
                      <div className="flex items-center gap-3.5">
                        <div
                          className={`p-2.5 rounded-lg ${
                            active ? 'bg-[#f02aa6] text-white' : 'bg-white/6 text-[#f4c44e]'
                          }`}
                        >
                          <Icon className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-white">{opt.label}</p>
                          <p className="text-xs text-[#a79cbf]">{opt.desc}</p>
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                          active ? 'border-[#f4c44e] bg-[#f4c44e]' : 'border-white/25'
                        }`}
                      >
                        {active && <Check className="w-3 h-3 text-[#120820]" />}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 text-xs text-[#b5a9ce] pt-2">
                <ShieldCheck className="w-4 h-4 text-[#f4c44e] shrink-0" />
                <span>
                  {user?.authProvider === 'firebase'
                    ? `Booking saved atomically in Cloud Firestore under ${user.email}.`
                    : `Ticket confirmation will be sent via Amazon SNS to ${
                        user?.phone ? `${user.phone} (SMS)` : user?.email
                      }.`}
                </span>
              </div>
            </div>

            {/* Price summary card */}
            <aside className="lg:col-span-2 mm-glass rounded-2xl p-5 sm:p-6 space-y-4">
              <h3 className="font-display text-2xl font-bold text-white">Booking Summary</h3>

              <div className="text-xs space-y-1.5 text-[#cbbfe5] pb-3 border-b border-white/10">
                <p className="text-sm font-semibold text-white">{movie.title}</p>
                <p>{activeTheatre.name}</p>
                <p className="text-[#f4c44e]">
                  {activeScreen.name} ({activeScreen.layoutLabel})
                </p>
                <p className="font-mono-tech">
                  {selectedDate} · {selectedTime}
                </p>
              </div>

              <div className="space-y-1.5 pb-3 border-b border-white/10">
                <p className="text-[11px] font-mono-tech text-[#a89cc0]">SEATS ({selectedSeats.length})</p>
                {selectedSeats.map((sid) => {
                  const s = seatLookup.get(sid);
                  return (
                    <div key={sid} className="flex justify-between text-xs font-mono-tech">
                      <span className="text-[#e5dcf9]">
                        {sid} · {s?.tier || 'Seat'} ({s?.category || 'standard'})
                      </span>
                      <span className="text-white">{formatInr(s?.price || 0)}</span>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2 text-sm">
                <div className="flex justify-between text-[#cbbfe5]">
                  <span>Tickets Subtotal</span>
                  <span className="font-mono-tech">{formatInr(priceSummary.subtotal)}</span>
                </div>
                <div className="flex justify-between text-[#cbbfe5]">
                  <span>Convenience fee ({selectedSeats.length}×{formatInr(pricing.convenienceFeePerSeat)})</span>
                  <span className="font-mono-tech">{formatInr(priceSummary.convenienceFee)}</span>
                </div>
                <div className="flex justify-between text-[#cbbfe5]">
                  <span>GST ({Math.round(pricing.gstRate * 100)}%)</span>
                  <span className="font-mono-tech">{formatInr(priceSummary.gst)}</span>
                </div>
                <div className="flex justify-between text-base font-bold text-white pt-3 border-t border-white/10">
                  <span>Total Payable</span>
                  <span className="font-mono-tech text-[#f4c44e]">
                    {formatInr(priceSummary.total)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                data-cursor="book"
                disabled={submitting}
                onClick={handlePayAndBook}
                className="w-full py-3 px-4 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] disabled:opacity-60 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(240,42,166,0.4)] transition-all"
              >
                {submitting
                  ? 'Revalidating & Locking Seats…'
                  : `Pay ${formatInr(priceSummary.total)} (Demo)`}
              </button>
            </aside>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}
