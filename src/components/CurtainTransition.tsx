import { AnimatePresence, motion } from 'framer-motion';

interface CurtainTransitionProps {
  active: boolean;
}

export function CurtainTransition({ active }: CurtainTransitionProps) {
  return (
    <AnimatePresence>
      {active && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-[80] pointer-events-none flex overflow-hidden no-print"
        >
          <motion.div
            initial={{ x: '-100%' }}
            animate={{ x: '0%' }}
            exit={{ x: '-100%' }}
            transition={{ duration: 0.34, ease: [0.65, 0, 0.35, 1] }}
            className="w-1/2 h-full mm-curtain-left border-r-2 border-[#f4c44e]/75"
          />
          <motion.div
            initial={{ x: '100%' }}
            animate={{ x: '0%' }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.34, ease: [0.65, 0, 0.35, 1] }}
            className="w-1/2 h-full mm-curtain-right border-l-2 border-[#f4c44e]/75"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.06 }}
            transition={{ duration: 0.22 }}
            className="absolute inset-0 flex items-center justify-center"
          >
            <span className="font-display text-4xl sm:text-6xl font-extrabold tracking-widest text-[#f4c44e] drop-shadow-[0_4px_24px_rgba(240,42,166,0.65)]">
              MOVIE MAGIC
            </span>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
