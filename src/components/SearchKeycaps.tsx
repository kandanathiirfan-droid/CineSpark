import { motion } from 'framer-motion';

interface SearchKeycapsProps {
  pressedKey: string | null;
  searchFocused: boolean;
}

const ROWS = [
  ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
  ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
  ['Z', 'X', 'C', 'V', 'B', 'N', 'M', 'SPACE', 'BACK'],
];

export function SearchKeycaps({ pressedKey, searchFocused }: SearchKeycapsProps) {
  const normalized = pressedKey
    ? pressedKey === ' '
      ? 'SPACE'
      : pressedKey === 'Backspace'
        ? 'BACK'
        : pressedKey.toUpperCase()
    : null;

  return (
    <div
      aria-hidden="true"
      className={`hidden sm:flex flex-col items-center gap-1.5 pt-3 transition-opacity duration-300 ${
        searchFocused || normalized ? 'opacity-100' : 'opacity-60'
      }`}
    >
      {ROWS.map((row, rowIdx) => (
        <div key={rowIdx} className="flex items-center justify-center gap-1.5">
          {row.map((keyLabel) => {
            const isActive = normalized === keyLabel;
            const isWide = keyLabel === 'SPACE';
            const isMed = keyLabel === 'BACK';
            return (
              <motion.div
                key={keyLabel}
                animate={
                  isActive
                    ? { y: 3, scale: 0.94 }
                    : { y: 0, scale: 1 }
                }
                transition={{ type: 'spring', stiffness: 650, damping: 28 }}
                className={`h-7 px-2 rounded-md border font-mono-tech text-[10px] font-semibold flex items-center justify-center select-none transition-colors duration-100 ${
                  isWide ? 'w-28' : isMed ? 'w-14' : 'w-7'
                } ${
                  isActive
                    ? 'bg-gradient-to-b from-[#f02aa6] to-[#b8167c] border-[#f4c44e] text-white shadow-[0_0_16px_rgba(240,42,166,0.7)]'
                    : 'bg-[#171028]/90 border-white/14 text-[#b3a8cd] shadow-[0_3px_0_rgba(0,0,0,0.65)]'
                }`}
              >
                {keyLabel === 'SPACE' ? 'Space' : keyLabel === 'BACK' ? 'Del' : keyLabel}
              </motion.div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
