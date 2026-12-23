import { useState, type MouseEvent } from 'react';
import { Film, Info, Play, RotateCcw, Star, Ticket } from 'lucide-react';
import type { MovieItem } from '../types';

interface MovieCard3DProps {
  movie: MovieItem;
  onBook: (movie: MovieItem) => void;
  onWatchTrailer: (movie: MovieItem) => void;
}

export function MovieCard3D({ movie, onBook, onWatchTrailer }: MovieCard3DProps) {
  const [flipped, setFlipped] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50, active: false });

  const handleMove = (e: MouseEvent<HTMLDivElement>) => {
    if (flipped) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    setTilt({
      rx: (0.5 - py) * 14,
      ry: (px - 0.5) * 14,
      gx: px * 100,
      gy: py * 100,
      active: true,
    });
  };

  const handleLeave = () => {
    setTilt({ rx: 0, ry: 0, gx: 50, gy: 50, active: false });
  };

  const releaseYear = movie.releaseDate ? movie.releaseDate.slice(0, 4) : 'TBA';
  const showFallbackPoster = !movie.posterUrl || imgError;

  return (
    <div
      className="mm-perspective group h-[420px] sm:h-[440px]"
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
    >
      <div
        className="relative w-full h-full mm-preserve-3d transition-transform duration-500 ease-out"
        style={{
          transform: flipped
            ? 'rotateY(180deg)'
            : `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg) scale(${tilt.active ? 1.02 : 1})`,
          transitionDuration: tilt.active && !flipped ? '120ms' : '480ms',
        }}
      >
        {/* FRONT FACE */}
        <article className="absolute inset-0 mm-backface-hidden rounded-2xl overflow-hidden bg-[#120b20] border border-white/10 shadow-[0_18px_42px_rgba(0,0,0,0.48)] flex flex-col">
          {/* Poster area */}
          <div className="relative flex-1 min-h-0 overflow-hidden bg-[#160c27]">
            {showFallbackPoster ? (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[radial-gradient(ellipse_at_top,rgba(240,42,166,0.34),rgba(20,10,36,0.96)_72%)] border-b border-white/6">
                <div className="w-12 h-12 rounded-2xl bg-[#f4c44e]/12 border border-[#f4c44e]/35 flex items-center justify-center mb-4">
                  <Film className="w-6 h-6 text-[#f4c44e]" />
                </div>
                <p className="font-mono-tech text-[10px] tracking-[0.22em] text-[#f4c44e] uppercase mb-1.5">
                  {movie.languageLabel} Premiere
                </p>
                <p className="font-display text-3xl font-extrabold text-white leading-[1.02] mm-headline-balance">
                  {movie.title}
                </p>
                <p className="mt-2.5 text-xs text-[#cbbfe5]">
                  {movie.genres.length > 0 ? movie.genres.slice(0, 2).join(' · ') : releaseYear}
                  <span aria-hidden="true"> · </span>
                  {releaseYear}
                </p>
              </div>
            ) : (
              <img
                src={movie.posterUrl!}
                alt={`${movie.title} movie poster`}
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setImgError(true)}
                className={`w-full h-full object-cover transition-transform duration-500 ${
                  movie.posterUrl!.includes('i.ytimg.com/')
                    ? 'scale-[1.36] group-hover:scale-[1.44]'
                    : 'group-hover:scale-105'
                }`}
              />
            )}

            {/* Measured contrast scrim */}
            <div className="absolute inset-0 bg-gradient-to-t from-[#0d0718] via-[#0d0718]/25 to-transparent pointer-events-none" />

            {/* Moving 3D glare */}
            <div
              aria-hidden="true"
              className="absolute inset-0 pointer-events-none transition-opacity duration-200"
              style={{
                opacity: tilt.active && !flipped ? 0.42 : 0,
                background: `radial-gradient(circle 220px at ${tilt.gx}% ${tilt.gy}%, rgba(255,255,255,0.42), rgba(244,196,78,0.14) 35%, transparent 72%)`,
              }}
            />

            {/* Top-right flip toggle */}
            <button
              type="button"
              onClick={() => setFlipped(true)}
              aria-label={`View details for ${movie.title}`}
              title="Flip for details"
              className="absolute top-3 right-3 w-9 h-9 rounded-full bg-[#090512]/80 hover:bg-[#f02aa6] border border-white/15 text-white flex items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f4c44e]"
            >
              <Info className="w-4 h-4" />
            </button>

            {/* Play trailer overlay trigger */}
            <button
              type="button"
              data-cursor="trailer"
              onClick={() => onWatchTrailer(movie)}
              aria-label={`Watch trailer for ${movie.title}`}
              className="absolute bottom-3 left-3 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#090512]/82 hover:bg-[#f02aa6] border border-white/18 text-xs font-medium text-white transition-colors"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Trailer
            </button>

            {movie.voteAverage > 0 && (
              <div className="absolute bottom-3 right-3 flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#090512]/82 border border-[#f4c44e]/35 text-xs font-mono-tech font-semibold text-[#f4c44e]">
                <Star className="w-3 h-3 fill-current" />
                {movie.voteAverage.toFixed(1)}
              </div>
            )}
          </div>

          {/* Info footer */}
          <div className="p-4 bg-[#100a1d] flex flex-col gap-2.5">
            <div>
              <h3 className="font-display text-2xl font-bold text-white leading-tight truncate">
                {movie.title}
              </h3>
              <p className="text-xs text-[#a79cbf] truncate mt-0.5">
                {movie.languageLabel}
                <span aria-hidden="true"> · </span>
                {movie.genres.length > 0 ? movie.genres.slice(0, 2).join(', ') : releaseYear}
              </p>
            </div>

            <button
              type="button"
              data-cursor="book"
              onClick={() => onBook(movie)}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] text-xs font-semibold text-white tracking-wide shadow-[0_6px_22px_rgba(240,42,166,0.3)] transition-all whitespace-nowrap"
            >
              <Ticket className="w-3.5 h-3.5" />
              Book Tickets
            </button>
          </div>
        </article>

        {/* BACK FACE (Flipped Details) */}
        <article className="absolute inset-0 mm-backface-hidden mm-rotate-y-180 rounded-2xl overflow-hidden bg-gradient-to-b from-[#1a1030] to-[#0e081a] border border-[#f4c44e]/30 p-5 flex flex-col justify-between shadow-[0_18px_42px_rgba(0,0,0,0.58)]">
          <div className="space-y-3 overflow-y-auto pr-1">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-mono-tech text-[#f4c44e]">
                  {movie.languageLabel.toUpperCase()} · {releaseYear}
                </p>
                <h3 className="font-display text-2xl font-bold text-white leading-tight mt-0.5">
                  {movie.title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setFlipped(false)}
                aria-label="Flip card back to poster"
                className="p-2 rounded-full bg-white/8 hover:bg-white/16 border border-white/12 text-white shrink-0"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-[#cbbfe5]">
              <span>Rating {movie.voteAverage > 0 ? `${movie.voteAverage.toFixed(1)}/10` : 'Unrated'}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tech">{movie.voteCount.toLocaleString()} votes</span>
            </div>

            {movie.genres.length > 0 && (
              <p className="text-xs text-[#f4c44e]/90">{movie.genres.join(' · ')}</p>
            )}

            <p className="text-sm leading-relaxed text-[#d7cee8]">
              {movie.overview || 'Synopsis will be updated closer to premiere night.'}
            </p>
          </div>

          <div className="pt-4 mt-3 border-t border-white/10 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              data-cursor="trailer"
              onClick={() => onWatchTrailer(movie)}
              className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-white/8 hover:bg-white/15 border border-white/12 text-xs font-semibold text-white transition-colors"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              Trailer
            </button>
            <button
              type="button"
              data-cursor="book"
              onClick={() => onBook(movie)}
              className="flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl bg-[#f4c44e] hover:bg-[#ffd56e] text-xs font-semibold text-[#110820] transition-colors"
            >
              <Ticket className="w-3.5 h-3.5" />
              Book Now
            </button>
          </div>
        </article>
      </div>
    </div>
  );
}
