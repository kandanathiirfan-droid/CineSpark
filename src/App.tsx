import { useCallback, useEffect, useRef, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import {
  AlertCircle,
  Film,
  Keyboard,
  MapPin,
  Play,
  Search,
  Sparkles,
  Ticket,
  X,
} from 'lucide-react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import {
  fetchConfigStatus,
  fetchGenres,
  fetchMovies,
  fetchShowtimes,
  LANGUAGE_TABS,
  setAuthToken,
} from './lib/api';
import { auth } from './lib/firebase';
import { ensureUserProfile } from './lib/firestoreDb';
import type {
  AppView,
  GenreItem,
  LanguageCode,
  MovieItem,
  MovieStatus,
  ServerConfigStatus,
  UserProfile,
} from './types';
import { Header } from './components/Header';
import { HeroReelScene } from './components/three/HeroReelScene';
import { MovieCard3D } from './components/MovieCard3D';
import { SearchKeycaps } from './components/SearchKeycaps';
import { TrailerModal } from './components/TrailerModal';
import { ShortcutHelpModal } from './components/ShortcutHelpModal';
import { AuthModal } from './components/AuthModal';
import { CurtainTransition } from './components/CurtainTransition';
import { CustomCursor } from './components/CustomCursor';
import { BookingFlowView } from './components/BookingFlowView';
import { MyBookingsView } from './components/MyBookingsView';

export default function App() {
  const [view, setView] = useState<AppView>('discover');
  const [curtainActive, setCurtainActive] = useState(false);

  const [user, setUser] = useState<UserProfile | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [authContextNote, setAuthContextNote] = useState<string | null>(null);

  const [config, setConfig] = useState<ServerConfigStatus | null>(null);
  const [cities, setCities] = useState<string[]>(['Hyderabad', 'Mumbai', 'Bengaluru', 'Chennai', 'Delhi NCR', 'Kochi', 'Pune', 'Kolkata']);
  const [city, setCity] = useState('Hyderabad');

  const [language, setLanguage] = useState<LanguageCode>('te');
  const [status, setStatus] = useState<MovieStatus>('now_playing');
  const [genres, setGenres] = useState<GenreItem[]>([]);
  const [selectedGenreId, setSelectedGenreId] = useState('');

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [pressedKey, setPressedKey] = useState<string | null>(null);

  const [movies, setMovies] = useState<MovieItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingMovies, setLoadingMovies] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [tmdbConfigured, setTmdbConfigured] = useState(true);
  const [moviesMessage, setMoviesMessage] = useState<string | null>(null);

  const [trailerMovie, setTrailerMovie] = useState<MovieItem | null>(null);
  const [bookingMovie, setBookingMovie] = useState<MovieItem | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const catalogRef = useRef<HTMLElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const keyTimerRef = useRef<number | null>(null);
  const curtainTimerRef = useRef<number | null>(null);

  // Smooth velvet curtain navigation between views
  const transitionToView = useCallback(
    (nextView: AppView, opts?: { nextStatus?: MovieStatus; movie?: MovieItem | null }) => {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
      const apply = () => {
        setView(nextView);
        if (opts?.nextStatus) setStatus(opts.nextStatus);
        if (opts?.movie !== undefined) setBookingMovie(opts.movie);
        window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
      };

      if (reduced || nextView === view) {
        apply();
        return;
      }

      if (curtainTimerRef.current) window.clearTimeout(curtainTimerRef.current);
      setCurtainActive(true);
      curtainTimerRef.current = window.setTimeout(() => {
        apply();
        curtainTimerRef.current = window.setTimeout(() => {
          setCurtainActive(false);
        }, 180);
      }, 320);
    },
    [view]
  );

  // Initial config, cities, genres
  useEffect(() => {
    fetchConfigStatus()
      .then((c) => {
        setConfig(c);
        setTmdbConfigured(c.tmdbConfigured);
      })
      .catch(() => {});

    fetchShowtimes()
      .then((s) => {
        if (s.cities.length > 0) setCities(s.cities);
      })
      .catch(() => {});

    fetchGenres()
      .then((g) => setGenres(g.genres))
      .catch(() => {});
  }, []);

  // Restore Firebase Auth session (Google & Email/Password backed by Cloud Firestore)
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        setUser(null);
        return;
      }
      try {
        const profile = await ensureUserProfile(fbUser);
        setAuthToken(null);
        setUser(profile);
      } catch (err) {
        console.error('Could not hydrate Firebase user profile:', err);
        setAuthToken(null);
        setUser({
          id: fbUser.uid,
          name: (fbUser.displayName || fbUser.email?.split('@')[0] || 'Guest').slice(0, 80),
          email: (fbUser.email || '').trim().toLowerCase(),
          createdAt: new Date().toISOString(),
          authProvider: 'firebase',
        });
      }
    });
    return () => unsub();
  }, []);

  // Debounce search query
  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 320);
    return () => window.clearTimeout(id);
  }, [searchInput]);

  // Fetch page 1 whenever filters change
  useEffect(() => {
    let cancelled = false;
    setLoadingMovies(true);
    setMoviesMessage(null);
    setPage(1);

    fetchMovies({
      language,
      status,
      page: 1,
      query: debouncedQuery,
      genreId: selectedGenreId,
    })
      .then((res) => {
        if (cancelled) return;
        setTmdbConfigured(res.tmdbConfigured);
        setMovies(res.movies);
        setPage(res.page);
        setTotalPages(res.totalPages);
        setMoviesMessage(res.message || null);
      })
      .catch((err) => {
        if (cancelled) return;
        setMovies([]);
        setTotalPages(0);
        setMoviesMessage(err instanceof Error ? err.message : 'Unable to load movies right now.');
      })
      .finally(() => {
        if (!cancelled) setLoadingMovies(false);
      });

    return () => {
      cancelled = true;
    };
  }, [language, status, debouncedQuery, selectedGenreId]);

  // Infinite scroll pagination
  const loadNextPage = useCallback(() => {
    if (loadingMovies || loadingMore || !tmdbConfigured || page >= totalPages) return;
    const nextPage = page + 1;
    setLoadingMore(true);
    fetchMovies({
      language,
      status,
      page: nextPage,
      query: debouncedQuery,
      genreId: selectedGenreId,
    })
      .then((res) => {
        setMovies((prev) => {
          const existing = new Set(prev.map((m) => m.id));
          const uniqueNew = res.movies.filter((m) => !existing.has(m.id));
          return [...prev, ...uniqueNew];
        });
        setPage(res.page);
        setTotalPages(res.totalPages);
      })
      .catch(() => {})
      .finally(() => setLoadingMore(false));
  }, [loadingMovies, loadingMore, tmdbConfigured, page, totalPages, language, status, debouncedQuery, selectedGenreId]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || view !== 'discover' && view !== 'upcoming') return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          loadNextPage();
        }
      },
      { rootMargin: '320px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [loadNextPage, view]);

  // Global keyboard shortcuts: /, ?, Esc
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);

      if (e.key === 'Escape') {
        if (shortcutsOpen) setShortcutsOpen(false);
        else if (trailerMovie) setTrailerMovie(null);
        else if (authOpen) setAuthOpen(false);
        return;
      }

      if (!inEditable && e.key === '/') {
        e.preventDefault();
        if (view !== 'discover' && view !== 'upcoming') {
          transitionToView('discover', { nextStatus: 'now_playing' });
        }
        window.setTimeout(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 80);
      } else if (!inEditable && e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcutsOpen, trailerMovie, authOpen, view, transitionToView]);

  const handleSearchKeyDown = (key: string) => {
    if (key.length === 1 || key === 'Backspace' || key === ' ') {
      setPressedKey(key);
      if (keyTimerRef.current) window.clearTimeout(keyTimerRef.current);
      keyTimerRef.current = window.setTimeout(() => setPressedKey(null), 180);
    }
  };

  const handleNavigate = (targetView: AppView) => {
    if (targetView === 'discover') {
      transitionToView('discover', { nextStatus: 'now_playing' });
    } else if (targetView === 'upcoming') {
      transitionToView('upcoming', { nextStatus: 'upcoming' });
    } else if (targetView === 'bookings') {
      transitionToView('bookings');
    } else if (targetView === 'booking' && bookingMovie) {
      transitionToView('booking');
    }
  };

  const handleBookMovie = (movie: MovieItem) => {
    transitionToView('booking', { movie });
  };

  const handleLogout = () => {
    setAuthToken(null);
    if (user?.authProvider === 'firebase' || auth.currentUser) {
      void signOut(auth).catch(() => {});
    }
    setUser(null);
    if (view === 'bookings') {
      transitionToView('discover', { nextStatus: 'now_playing' });
    }
  };

  const featuredMovie = movies[0] || null;
  const activeLangMeta = LANGUAGE_TABS.find((t) => t.code === language) || LANGUAGE_TABS[0];

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen flex flex-col bg-[#07050c] text-[#f8f5ff] relative overflow-x-clip">
        <CustomCursor />
        <CurtainTransition active={curtainActive} />

        <Header
          view={view}
          user={user}
          onNavigate={handleNavigate}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onOpenAuth={() => {
            setAuthContextNote(null);
            setAuthOpen(true);
          }}
          onLogout={handleLogout}
        />

        <main className="flex-1">
          {/* DISCOVER & UPCOMING VIEWS */}
          {(view === 'discover' || view === 'upcoming') && (
            <>
              {/* MIDNIGHT PREMIERE 3D HERO */}
              <section className="relative overflow-hidden border-b border-white/8 min-h-[500px] sm:min-h-[560px] flex items-center">
                <HeroReelScene />

                {/* Subtle readability scrim behind left typography */}
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-r from-[#07050c] via-[#07050c]/75 to-transparent pointer-events-none"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-t from-[#07050c] via-transparent to-[#07050c]/45 pointer-events-none"
                />

                <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14 sm:py-20 w-full">
                  <div className="max-w-2xl space-y-6">
                    <p className="font-mono-tech text-xs text-[#f4c44e] tracking-widest">
                      {status === 'upcoming' ? 'UPCOMING RELEASES' : 'MIDNIGHT PREMIERE'} · {city.toUpperCase()}
                    </p>

                    <h1 className="font-display text-5xl sm:text-7xl lg:text-[5.25rem] font-extrabold text-white leading-[0.94] tracking-tight mm-headline-balance">
                      Cinema Reimagined in Every Dimension
                    </h1>

                    <p className="text-sm sm:text-base text-[#cfc6e6] leading-relaxed max-w-xl">
                      Book Telugu, Hindi, English, and Tamil premieres with live TMDB posters and trailers, a curved 3D auditorium seat map, and instant QR e-tickets.
                    </p>

                    {/* Primary action + City selector */}
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <button
                        type="button"
                        data-cursor="book"
                        onClick={() => {
                          if (featuredMovie) {
                            handleBookMovie(featuredMovie);
                          } else {
                            catalogRef.current?.scrollIntoView({ behavior: 'smooth' });
                          }
                        }}
                        className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] text-sm font-semibold text-white shadow-[0_10px_28px_rgba(240,42,166,0.42)] transition-all whitespace-nowrap"
                      >
                        <Ticket className="w-4 h-4" />
                        {featuredMovie ? `Book ${featuredMovie.title}` : 'Browse Showtimes'}
                      </button>

                      {featuredMovie && (
                        <button
                          type="button"
                          data-cursor="trailer"
                          onClick={() => setTrailerMovie(featuredMovie)}
                          className="inline-flex items-center gap-2 px-5 py-3 rounded-xl mm-webgl-overlay hover:border-[#f4c44e]/65 text-sm font-medium text-white transition-colors whitespace-nowrap"
                        >
                          <Play className="w-4 h-4 fill-current text-[#f4c44e]" />
                          Watch Trailer
                        </button>
                      )}

                      <label className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl mm-webgl-overlay">
                        <MapPin className="w-4 h-4 text-[#f4c44e]" />
                        <select
                          value={city}
                          onChange={(e) => setCity(e.target.value)}
                          aria-label="Choose city"
                          className="bg-transparent text-sm font-medium text-white outline-none pr-1"
                        >
                          {cities.map((c) => (
                            <option key={c} value={c} className="bg-[#120b20] text-white">
                              {c}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#a79cbf] pt-2">
                      <span>Telugu · Hindi · English · Tamil</span>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => setShortcutsOpen(true)}
                        className="inline-flex items-center gap-1 hover:text-[#f4c44e] transition-colors"
                      >
                        <Keyboard className="w-3.5 h-3.5" />
                        Press <kbd className="font-mono-tech text-[#f4c44e]">/</kbd> to search,{' '}
                        <kbd className="font-mono-tech text-[#f4c44e]">?</kbd> for shortcuts
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              {/* CATALOG, SEARCH & ANIMATED KEYCAPS */}
              <section
                ref={catalogRef}
                className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-14 space-y-8"
              >
                {/* Controls Row: Language Tabs + Now Showing / Upcoming */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  {/* Language Tabs */}
                  <div
                    role="tablist"
                    aria-label="Movie language"
                    className="flex items-center gap-1.5 p-1 rounded-2xl bg-[#120b21] border border-white/10 overflow-x-auto"
                  >
                    {LANGUAGE_TABS.map((tab) => {
                      const active = language === tab.code;
                      return (
                        <button
                          key={tab.code}
                          role="tab"
                          type="button"
                          aria-selected={active}
                          onClick={() => {
                            setLanguage(tab.code);
                            setSelectedGenreId('');
                          }}
                          className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all whitespace-nowrap shrink-0 flex items-center gap-2 ${
                            active
                              ? 'bg-gradient-to-r from-[#f02aa6] to-[#c91b86] text-white shadow-[0_6px_18px_rgba(240,42,166,0.35)]'
                              : 'text-[#b9add2] hover:text-white hover:bg-white/6'
                          }`}
                        >
                          <span>{tab.label}</span>
                          <span className={`text-[11px] ${active ? 'text-[#ffe6a6]' : 'text-[#877aa3]'}`}>
                            {tab.native}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Now Showing / Upcoming Toggle */}
                  <div className="flex items-center gap-1 p-1 rounded-2xl bg-[#120b21] border border-white/10 self-start lg:self-auto">
                    <button
                      type="button"
                      onClick={() => {
                        setStatus('now_playing');
                        setView('discover');
                      }}
                      className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                        status === 'now_playing'
                          ? 'bg-[#f4c44e] text-[#110820]'
                          : 'text-[#b9add2] hover:text-white'
                      }`}
                    >
                      Now Showing
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStatus('upcoming');
                        setView('upcoming');
                      }}
                      className={`px-4 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                        status === 'upcoming'
                          ? 'bg-[#f4c44e] text-[#110820]'
                          : 'text-[#b9add2] hover:text-white'
                      }`}
                    >
                      Upcoming
                    </button>
                  </div>
                </div>

                {/* Search + Genre + Animated Keycaps */}
                <div className="mm-glass rounded-2xl p-4 sm:p-5 space-y-2">
                  <div className="flex flex-col sm:flex-row gap-3">
                    <div className="relative flex-1">
                      <Search className="w-4 h-4 text-[#f02aa6] absolute left-4 top-1/2 -translate-y-1/2" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        value={searchInput}
                        onFocus={() => setSearchFocused(true)}
                        onBlur={() => setSearchFocused(false)}
                        onKeyDown={(e) => handleSearchKeyDown(e.key)}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder={`Search ${activeLangMeta.label} titles, genres (e.g. Action), or language…`}
                        aria-label="Search movies by title, genre, city, or language"
                        className="w-full pl-11 pr-10 py-3 rounded-xl bg-[#0a0614] border border-white/12 focus:border-[#f02aa6] text-sm text-white placeholder-[#7d7099] outline-none transition-colors"
                      />
                      {searchInput && (
                        <button
                          type="button"
                          onClick={() => setSearchInput('')}
                          aria-label="Clear search"
                          className="absolute right-3 top-1/2 -translate-y-1/2 text-[#9b8eb7] hover:text-white"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>

                    {genres.length > 0 && (
                      <select
                        value={selectedGenreId}
                        onChange={(e) => setSelectedGenreId(e.target.value)}
                        aria-label="Filter by genre"
                        className="px-4 py-3 rounded-xl bg-[#0a0614] border border-white/12 focus:border-[#f02aa6] text-sm text-white outline-none sm:w-48"
                      >
                        <option value="" className="bg-[#120b20]">
                          All Genres
                        </option>
                        {genres.map((g) => (
                          <option key={g.id} value={String(g.id)} className="bg-[#120b20]">
                            {g.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {/* Animated on-screen keycaps reacting to search typing */}
                  <SearchKeycaps pressedKey={pressedKey} searchFocused={searchFocused} />
                </div>

                {/* Section heading */}
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="font-display text-3xl sm:text-4xl font-extrabold text-white">
                      {debouncedQuery
                        ? `Results for “${debouncedQuery}”`
                        : `${activeLangMeta.label} · ${status === 'upcoming' ? 'Upcoming' : 'Now Showing'}`}
                    </h2>
                    <p className="text-xs text-[#a498be] mt-0.5">
                      City: {city}
                      <span aria-hidden="true"> · </span>
                      Hover posters to tilt in 3D · Tap info icon to flip for details
                    </p>
                  </div>

                  {config && !config.snsConfigured && (
                    <span className="text-xs text-[#f4c44e]/90 inline-flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5" />
                      AWS SNS email alerts pending setup
                    </span>
                  )}
                </div>

                {/* Loading Skeletons */}
                {loadingMovies ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <div key={i} className="h-[420px] rounded-2xl mm-skeleton border border-white/8" />
                    ))}
                  </div>
                ) : movies.length === 0 && (!tmdbConfigured || moviesMessage) ? (
                  <div className="mm-glass rounded-3xl p-8 sm:p-12 text-center max-w-2xl mx-auto space-y-4">
                    <Film className="w-12 h-12 mx-auto text-[#f4c44e]" />
                    <h3 className="font-display text-3xl font-bold text-white">
                      {!tmdbConfigured ? 'Connect TMDB to Load Live Movies' : 'No Matching Releases Found'}
                    </h3>
                    <p className="text-sm text-[#c7bddb] leading-relaxed">
                      {moviesMessage ||
                        'Try switching language tabs, clearing your search filter, or selecting a different genre.'}
                    </p>
                    {!tmdbConfigured && (
                      <div className="pt-2 text-xs font-mono-tech text-[#f4c44e] bg-[#0a0614] border border-[#f4c44e]/30 rounded-xl px-4 py-3 inline-block">
                        Set server secret: TMDB_API_KEY
                      </div>
                    )}
                    {(debouncedQuery || selectedGenreId) && (
                      <div>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchInput('');
                            setSelectedGenreId('');
                          }}
                          className="px-5 py-2.5 rounded-xl bg-[#f02aa6] hover:bg-[#ff42b9] text-xs font-semibold text-white transition-colors"
                        >
                          Clear Filters
                        </button>
                      </div>
                    )}
                  </div>
                ) : movies.length === 0 ? (
                  <div className="mm-glass rounded-2xl p-10 text-center space-y-3">
                    <AlertCircle className="w-9 h-9 mx-auto text-[#f4c44e]" />
                    <p className="font-display text-2xl font-bold text-white">No movies found</p>
                    <p className="text-sm text-[#b3a7cd]">Try another search term or switch language tabs.</p>
                  </div>
                ) : (
                  <>
                    {moviesMessage && (
                      <div className="flex items-start justify-between gap-3 rounded-2xl bg-[#181029]/90 border border-[#f4c44e]/30 px-4 py-3 text-xs sm:text-sm text-[#e7ddf7]">
                        <div className="flex items-start gap-3">
                          <AlertCircle className="w-4 h-4 text-[#f4c44e] shrink-0 mt-0.5" />
                          <p className="leading-relaxed">{moviesMessage}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setMoviesMessage(null)}
                          aria-label="Dismiss notice"
                          className="text-[#9e91ba] hover:text-white shrink-0 p-0.5"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                      {movies.map((movie) => (
                        <MovieCard3D
                          key={movie.id}
                          movie={movie}
                          onBook={handleBookMovie}
                          onWatchTrailer={(m) => setTrailerMovie(m)}
                        />
                      ))}
                    </div>

                    {/* Infinite scroll sentinel */}
                    <div ref={sentinelRef} className="pt-6 flex justify-center">
                      {loadingMore && (
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 w-full">
                          {Array.from({ length: 4 }).map((_, i) => (
                            <div key={i} className="h-[340px] rounded-2xl mm-skeleton" />
                          ))}
                        </div>
                      )}
                      {!loadingMore && page < totalPages && (
                        <button
                          type="button"
                          onClick={loadNextPage}
                          className="px-6 py-2.5 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-xs font-semibold text-white transition-colors"
                        >
                          Load More Movies
                        </button>
                      )}
                      {!loadingMore && page >= totalPages && movies.length > 0 && (
                        <p className="text-xs text-[#8f82ab]">You’ve reached the end of this list.</p>
                      )}
                    </div>
                  </>
                )}
              </section>
            </>
          )}

          {/* BOOKING FLOW VIEW */}
          {view === 'booking' && bookingMovie && (
            <BookingFlowView
              movie={bookingMovie}
              city={city}
              user={user}
              snsConfigured={Boolean(config?.snsConfigured)}
              onCityChange={setCity}
              onRequireAuth={(note) => {
                setAuthContextNote(note);
                setAuthOpen(true);
              }}
              onBack={() => transitionToView('discover', { nextStatus: status })}
              onOpenMyBookings={() => transitionToView('bookings')}
            />
          )}

          {/* MY BOOKINGS VIEW */}
          {view === 'bookings' && (
            <MyBookingsView
              user={user}
              onUserUpdated={setUser}
              onOpenAuth={() => {
                setAuthContextNote('Sign in to view your saved bookings and QR tickets.');
                setAuthOpen(true);
              }}
              onExplore={() => transitionToView('discover', { nextStatus: 'now_playing' })}
            />
          )}
        </main>

        {/* Footer with required TMDB attribution */}
        <footer className="border-t border-white/10 bg-[#06040b] py-8 px-4 sm:px-6 lg:px-8 no-print">
          <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[#9c90b8]">
            <div className="flex flex-col sm:flex-row items-center gap-2 sm:gap-4 text-center sm:text-left">
              <span className="font-display text-xl font-bold text-white tracking-wider">Movie Magic</span>
              <span>This product uses the TMDB API but is not endorsed or certified by TMDB.</span>
            </div>
            <div className="flex items-center gap-5">
              <button
                type="button"
                onClick={() => setShortcutsOpen(true)}
                className="hover:text-[#f4c44e] transition-colors"
              >
                Keyboard Shortcuts
              </button>
              <button
                type="button"
                onClick={() => handleNavigate('bookings')}
                className="hover:text-[#f4c44e] transition-colors"
              >
                My Bookings
              </button>
            </div>
          </div>
        </footer>

        {/* Modals */}
        <TrailerModal
          movie={trailerMovie}
          onClose={() => setTrailerMovie(null)}
          onBook={(m) => handleBookMovie(m)}
        />

        <ShortcutHelpModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

        <AuthModal
          open={authOpen}
          contextNote={authContextNote}
          onClose={() => setAuthOpen(false)}
          onAuthenticated={(authedUser) => {
            setUser(authedUser);
            setAuthContextNote(null);
          }}
        />
      </div>
    </MotionConfig>
  );
}
