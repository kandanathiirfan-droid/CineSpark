import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Calendar, Clock, Film, Star, Ticket, User, X } from 'lucide-react';
import { fetchMovieDetail } from '../lib/api';
import type { MovieDetail, MovieItem } from '../types';

interface TrailerModalProps {
  movie: MovieItem | null;
  onClose: () => void;
  onBook: (movie: MovieItem) => void;
}

export function TrailerModal({ movie, onClose, onBook }: TrailerModalProps) {
  const [detail, setDetail] = useState<MovieDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!movie) {
      setDetail(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchMovieDetail(movie.id)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load trailer details.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [movie]);

  const activeData = detail || movie;

  return (
    <AnimatePresence>
      {movie && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-6 bg-[#05030a]/88 backdrop-blur-md no-print"
          role="dialog"
          aria-modal="true"
          aria-label={`${movie.title} trailer and details`}
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 12 }}
            transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-4xl max-h-[90vh] overflow-y-auto rounded-2xl bg-[#110a20] border border-white/15 shadow-[0_32px_90px_rgba(0,0,0,0.75)]"
          >
            {/* Header bar */}
            <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-white/10">
              <div className="min-w-0">
                <p className="text-[11px] font-mono-tech text-[#f4c44e]">
                  {movie.languageLabel.toUpperCase()} · OFFICIAL PREVIEW
                </p>
                <h2 className="font-display text-2xl sm:text-3xl font-bold text-white truncate">
                  {movie.title}
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close trailer popup"
                className="p-2 rounded-full bg-white/8 hover:bg-[#f02aa6] text-white transition-colors shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Video / Fallback Stage */}
            <div className="relative aspect-video bg-[#08040f] overflow-hidden">
              {loading ? (
                <div className="w-full h-full mm-skeleton flex items-center justify-center">
                  <span className="text-sm text-[#c7bddb]">Loading official trailer…</span>
                </div>
              ) : detail?.trailer?.key ? (
                <iframe
                  className="w-full h-full"
                  src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(detail.trailer.key)}?autoplay=1&rel=0&modestbranding=1`}
                  title={detail.trailer.name}
                  allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                  allowFullScreen
                />
              ) : (
                <div className="w-full h-full relative flex flex-col items-center justify-center p-6 text-center">
                  {activeData?.backdropUrl && (
                    <img
                      src={activeData.backdropUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover opacity-28"
                    />
                  )}
                  <div className="relative z-10 max-w-md space-y-2">
                    <Film className="w-11 h-11 mx-auto text-[#f4c44e]/85" />
                    <p className="font-display text-2xl font-bold text-white">
                      {error ? 'Trailer temporarily unavailable' : 'No official YouTube trailer yet'}
                    </p>
                    <p className="text-sm text-[#cbc1e0]">
                      {error || 'TMDB has not linked an official trailer for this release yet. You can still inspect the details and reserve seats.'}
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Movie meta, synopsis, cast */}
            <div className="p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-3 text-xs sm:text-sm text-[#c5badf]">
                  {activeData?.voteAverage ? (
                    <span className="inline-flex items-center gap-1 font-mono-tech text-[#f4c44e]">
                      <Star className="w-4 h-4 fill-current" />
                      {activeData.voteAverage.toFixed(1)}/10
                    </span>
                  ) : null}
                  {detail?.runtime ? (
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-4 h-4 text-[#f02aa6]" />
                      {detail.runtime} min
                    </span>
                  ) : null}
                  {activeData?.releaseDate ? (
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="w-4 h-4 text-[#a79cbf]" />
                      {activeData.releaseDate}
                    </span>
                  ) : null}
                  {detail?.director ? <span>Dir. {detail.director}</span> : null}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {detail?.trailer?.key && (
                    <a
                      href={`https://www.youtube.com/watch?v=${encodeURIComponent(detail.trailer.key)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/14 text-xs font-medium text-[#e7dff7] transition-colors whitespace-nowrap"
                    >
                      Open on YouTube
                    </a>
                  )}
                  <button
                    type="button"
                    data-cursor="book"
                    onClick={() => {
                      onClose();
                      onBook(movie);
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] text-xs font-semibold text-white shadow-[0_6px_22px_rgba(240,42,166,0.4)] transition-all whitespace-nowrap"
                  >
                    <Ticket className="w-4 h-4" />
                    Book Tickets
                  </button>
                </div>
              </div>

              {detail?.tagline && (
                <p className="text-sm italic text-[#f4c44e]/90">“{detail.tagline}”</p>
              )}

              <p className="text-sm leading-relaxed text-[#dbd2ee]">
                {activeData?.overview || 'No synopsis available.'}
              </p>

              {detail?.cast && detail.cast.length > 0 && (
                <div>
                  <h3 className="font-display text-xl font-bold text-white mb-3">Cast</h3>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {detail.cast.slice(0, 5).map((member) => (
                      <div key={member.id} className="flex flex-col items-center text-center gap-1.5">
                        <div className="w-16 h-16 rounded-full overflow-hidden bg-[#1e1436] border border-white/12 flex items-center justify-center">
                          {member.profileUrl ? (
                            <img
                              src={member.profileUrl}
                              alt={member.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <User className="w-6 h-6 text-[#8f82ab]" />
                          )}
                        </div>
                        <p className="text-xs font-medium text-white line-clamp-1">{member.name}</p>
                        {member.character && (
                          <p className="text-[11px] text-[#9f93ba] line-clamp-1">{member.character}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
