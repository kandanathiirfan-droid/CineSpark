import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Lock } from 'lucide-react';
import { formatInr } from '../lib/api';
import {
  groupSeatsByRow,
  type AuditoriumScreenDef,
  type SeatCategory,
} from '../../shared/auditoriums';

interface SeatMapProps {
  screen: AuditoriumScreenDef;
  bookedSeats: string[];
  selectedSeats: string[];
  maxSeats?: number;
  onToggleSeat: (seatId: string) => void;
  onConfirmSeats: () => void;
  loading?: boolean;
}

const CATEGORY_STYLES: Record<SeatCategory, string> = {
  standard:
    'bg-[#172554] border-[#38bdf8]/70 text-[#dbeafe] hover:bg-[#1e3a8a] hover:border-[#7dd3fc]',
  premium:
    'bg-[#2b2009] border-[#f4c44e]/75 text-[#fef08a] hover:bg-[#42300a] hover:border-[#fde047]',
  recliner:
    'bg-[#2e1065] border-[#c084fc]/80 text-[#f3e8ff] hover:bg-[#4c1d95] hover:border-[#e9d5ff]',
};

export function SeatMap({
  screen,
  bookedSeats,
  selectedSeats,
  maxSeats = 10,
  onToggleSeat,
  onConfirmSeats,
  loading,
}: SeatMapProps) {
  const rows = useMemo(() => groupSeatsByRow(screen), [screen]);
  const bookedSet = useMemo(() => new Set(bookedSeats), [bookedSeats]);
  const selectedSet = useMemo(() => new Set(selectedSeats), [selectedSeats]);

  const [focusCoord, setFocusCoord] = useState<{ r: number; c: number }>({
    r: Math.min(2, Math.max(0, rows.length - 1)),
    c: 0,
  });
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  useEffect(() => {
    setFocusCoord({ r: Math.min(2, Math.max(0, rows.length - 1)), c: 0 });
  }, [screen.id, rows.length]);

  useEffect(() => {
    const rowObj = rows[focusCoord.r];
    if (!rowObj) return;
    const clampedC = Math.min(focusCoord.c, rowObj.seats.length - 1);
    const seat = rowObj.seats[clampedC];
    if (seat) {
      buttonRefs.current.get(seat.id)?.focus({ preventScroll: true });
    }
  }, [focusCoord, rows]);

  const handleSeatKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    rIdx: number,
    cIdx: number,
    seatId: string
  ) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setFocusCoord({ r: rIdx, c: Math.min(rows[rIdx].seats.length - 1, cIdx + 1) });
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setFocusCoord({ r: rIdx, c: Math.max(0, cIdx - 1) });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nr = Math.min(rows.length - 1, rIdx + 1);
      setFocusCoord({ r: nr, c: Math.min(rows[nr].seats.length - 1, cIdx) });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const nr = Math.max(0, rIdx - 1);
      setFocusCoord({ r: nr, c: Math.min(rows[nr].seats.length - 1, cIdx) });
    } else if (e.key === ' ') {
      e.preventDefault();
      if (!bookedSet.has(seatId)) onToggleSeat(seatId);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedSeats.length > 0) onConfirmSeats();
      else if (!bookedSet.has(seatId)) onToggleSeat(seatId);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3 py-6">
        {Array.from({ length: 6 }).map((_, idx) => (
          <div key={idx} className="h-9 max-w-xl mx-auto rounded-lg mm-skeleton" />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Screen indicator matching curved vs flat layout */}
      <div className="max-w-xl mx-auto pt-2 text-center space-y-1">
        <div
          className={`h-2.5 mx-auto bg-gradient-to-r from-[#f02aa6]/40 via-[#f4c44e] to-[#38bdf8]/50 ${
            screen.screen.curvature > 0 ? 'w-[92%] rounded-t-[100%]' : 'w-[80%] rounded-full'
          }`}
        />
        <p className="font-mono-tech text-[10px] tracking-widest text-[#b5a9ce]">
          {screen.name.toUpperCase()} · {screen.screen.curvature > 0 ? 'CURVED SCREEN' : 'FLAT SCREEN'} THIS WAY
        </p>
      </div>

      {/* Color-coded legend matching 3D auditorium exactly */}
      <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-[#c7bddb]">
        <span className="inline-flex items-center gap-2">
          <span className="w-4 h-4 rounded-sm bg-[#172554] border border-[#38bdf8]/80" />
          Available · Blue ({formatInr(screen.pricing.Silver)})
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="w-4 h-4 rounded-sm bg-[#2b2009] border border-[#f4c44e]/85" />
          Premium · Gold ({formatInr(screen.pricing.Gold)})
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="w-5 h-4 rounded-md bg-[#2e1065] border border-[#c084fc]/85" />
          Recliner · Purple ({formatInr(screen.pricing.Recliner)})
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="w-4 h-4 rounded-sm bg-[#16a34a] border border-[#4ade80]" />
          Selected · Green
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="w-4 h-4 rounded-sm bg-[#450a0a] border border-[#ef4444]/55 inline-flex items-center justify-center">
            <Lock className="w-2.5 h-2.5 text-[#fca5a5]" />
          </span>
          Booked · Red
        </span>
      </div>

      {/* Theatre-specific seat rows */}
      <div className="overflow-x-auto pb-2" role="grid" aria-label={`Seat map for ${screen.name}`}>
        <div className="min-w-[540px] flex flex-col items-center gap-2.5 px-2">
          {rows.map((rowObj, rIdx) => {
            const prevRow = rIdx > 0 ? rows[rIdx - 1] : null;
            const tierChanged = !prevRow || prevRow.tier !== rowObj.tier;
            const balconyStart = rowObj.isBalcony && !prevRow?.isBalcony;

            return (
              <div key={rowObj.row} className="w-full flex flex-col items-center">
                {(tierChanged || balconyStart) && (
                  <div className="w-full max-w-2xl flex items-center gap-3 my-2 text-[11px] font-mono-tech text-[#a89cc0]">
                    <span className="flex-1 h-px bg-white/10" />
                    <span>
                      {balconyStart ? 'VIP BALCONY · ' : ''}
                      {rowObj.tier.toUpperCase()} ({rowObj.category.toUpperCase()}) · {formatInr(rowObj.price)}
                    </span>
                    <span className="flex-1 h-px bg-white/10" />
                  </div>
                )}

                <div className="flex items-center justify-center gap-2" role="row">
                  <span className="w-6 text-center font-mono-tech text-xs font-semibold text-[#9d90b9] select-none">
                    {rowObj.row}
                  </span>

                  <div className="flex items-center gap-1.5 sm:gap-2">
                    {rowObj.seats.map((seat, cIdx) => {
                      const isBooked = bookedSet.has(seat.id);
                      const isSelected = selectedSet.has(seat.id);
                      const isRecliner = seat.category === 'recliner';

                      return (
                        <div
                          key={seat.id}
                          className={`flex items-center ${seat.aisleAfter ? 'mr-6 sm:mr-10' : ''}`}
                        >
                          <button
                            ref={(el) => {
                              if (el) buttonRefs.current.set(seat.id, el);
                              else buttonRefs.current.delete(seat.id);
                            }}
                            type="button"
                            role="gridcell"
                            aria-label={`Seat ${seat.id}, ${seat.tier}, ${formatInr(seat.price)}${
                              isBooked ? ', Booked' : isSelected ? ', Selected' : ', Available'
                            }`}
                            aria-selected={isSelected}
                            aria-disabled={isBooked}
                            disabled={isBooked}
                            tabIndex={focusCoord.r === rIdx && focusCoord.c === cIdx ? 0 : -1}
                            onKeyDown={(e) => handleSeatKeyDown(e, rIdx, cIdx, seat.id)}
                            onClick={() => {
                              setFocusCoord({ r: rIdx, c: cIdx });
                              onToggleSeat(seat.id);
                            }}
                            className={`relative flex items-center justify-center font-mono-tech text-[10px] font-semibold border transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f4c44e] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0b0714] ${
                              isRecliner
                                ? 'w-12 h-9 rounded-t-xl rounded-b-md'
                                : 'w-9 h-8 sm:w-10 sm:h-9 rounded-t-lg rounded-b-sm'
                            } ${
                              isBooked
                                ? 'bg-[#450a0a]/85 border-[#ef4444]/40 text-[#fca5a5]/70 cursor-not-allowed'
                                : isSelected
                                  ? 'bg-[#16a34a] border-[#86efac] text-white -translate-y-1.5 scale-105 shadow-[0_8px_18px_rgba(34,197,94,0.5)]'
                                  : `${CATEGORY_STYLES[seat.category]} hover:-translate-y-1 hover:scale-105`
                            }`}
                          >
                            {isBooked ? <Lock className="w-3 h-3 opacity-80" /> : <span>{seat.number}</span>}
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <span className="w-6 text-center font-mono-tech text-xs font-semibold text-[#9d90b9] select-none">
                    {rowObj.row}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <p className="text-center text-xs text-[#9e91ba]">
        Keyboard: Arrow keys move between seats · <kbd className="font-mono-tech text-[#f4c44e]">Space</kbd> selects ·{' '}
        <kbd className="font-mono-tech text-[#f4c44e]">Enter</kbd> confirms (max {maxSeats} seats)
      </p>
    </div>
  );
}
