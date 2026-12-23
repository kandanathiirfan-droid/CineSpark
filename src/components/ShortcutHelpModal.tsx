import { AnimatePresence, motion } from 'framer-motion';
import { Keyboard, X } from 'lucide-react';

interface ShortcutHelpModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS = [
  { keys: ['/'], desc: 'Focus the movie search bar' },
  { keys: ['↑', '↓', '←', '→'], desc: 'Move focus between cinema seats' },
  { keys: ['Space'], desc: 'Select or deselect the focused seat' },
  { keys: ['Enter'], desc: 'Confirm seats or submit active step' },
  { keys: ['Esc'], desc: 'Close trailers, modals, or help overlay' },
  { keys: ['?'], desc: 'Toggle this keyboard shortcuts guide' },
];

export function ShortcutHelpModal({ open, onClose }: ShortcutHelpModalProps) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
          onClick={onClose}
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-[#05030a]/85 backdrop-blur-md no-print"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-[#130c24] border border-white/15 p-6 shadow-[0_28px_72px_rgba(0,0,0,0.7)]"
          >
            <div className="flex items-center justify-between mb-5">
              <div className="flex items-center gap-2.5">
                <Keyboard className="w-5 h-5 text-[#f4c44e]" />
                <h2 className="font-display text-2xl font-bold text-white">Keyboard Shortcuts</h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close shortcuts help"
                className="p-1.5 rounded-full bg-white/8 hover:bg-[#f02aa6] text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="divide-y divide-white/8">
              {SHORTCUTS.map((s) => (
                <div key={s.desc} className="py-3 flex items-center justify-between gap-4">
                  <span className="text-sm text-[#d4cae8]">{s.desc}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {s.keys.map((k) => (
                      <kbd
                        key={k}
                        className="min-w-[28px] h-7 px-2 rounded-md bg-[#1f1636] border border-[#f4c44e]/40 text-xs font-mono-tech font-semibold text-[#f4c44e] flex items-center justify-center shadow-[0_2px_0_rgba(0,0,0,0.65)]"
                      >
                        {k}
                      </kbd>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <p className="mt-4 text-xs text-[#9e91ba]">
              Tip: Press <span className="font-mono-tech text-[#f4c44e]">Esc</span> anytime to dismiss dialogs.
            </p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
