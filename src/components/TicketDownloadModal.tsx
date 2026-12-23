import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, Copy, Download, Share2, X } from 'lucide-react';
import {
  canShareFiles,
  formatBookingMessageText,
  shareTicketFile,
  triggerBlobDownload,
} from '../lib/downloadTicket';
import type { BookingRecord } from '../types';

export interface ReadyTicketImage {
  booking: BookingRecord;
  blob: Blob;
  dataUrl: string;
  filename: string;
}

interface TicketDownloadModalProps {
  ticket: ReadyTicketImage | null;
  onClose: () => void;
}

export function TicketDownloadModal({ ticket, onClose }: TicketDownloadModalProps) {
  const [canShare, setCanShare] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!ticket) {
      setCanShare(false);
      setCopied(false);
      return;
    }
    let cancelled = false;
    canShareFiles(ticket.blob, ticket.filename).then((ok) => {
      if (!cancelled) setCanShare(ok);
    });
    return () => {
      cancelled = true;
    };
  }, [ticket]);

  const handleCopy = async () => {
    if (!ticket) return;
    try {
      await navigator.clipboard.writeText(formatBookingMessageText(ticket.booking));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors on restricted contexts
    }
  };

  return (
    <AnimatePresence>
      {ticket && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="dialog"
          aria-modal="true"
          aria-label={`Save ticket ${ticket.booking.id}`}
          onClick={onClose}
          className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-[#05030a]/88 backdrop-blur-md no-print"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl bg-[#130b24] border border-[#f4c44e]/40 p-5 sm:p-6 space-y-4 shadow-[0_32px_90px_rgba(0,0,0,0.8)]"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-mono-tech text-[11px] text-[#f4c44e]">E-TICKET READY · {ticket.booking.id}</p>
                <h3 className="font-display text-2xl sm:text-3xl font-bold text-white leading-tight">
                  Save Ticket to Your Phone
                </h3>
                <p className="text-xs text-[#bdb1d6] mt-0.5">
                  On mobile, tap <span className="text-white font-medium">Download PNG</span>, <span className="text-white font-medium">Share</span>, or long-press the image below to save it to Photos.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close ticket preview"
                className="p-1.5 rounded-full bg-white/8 hover:bg-[#f02aa6] text-white transition-colors shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl overflow-hidden border border-white/12 bg-[#07050c]">
              <img
                src={ticket.dataUrl}
                alt={`Movie Magic e-ticket ${ticket.booking.id}`}
                className="w-full h-auto block select-auto"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/14 text-xs font-medium text-white transition-colors"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
                {copied ? 'Copied Text' : 'Copy SMS Text'}
              </button>

              {canShare && (
                <button
                  type="button"
                  onClick={() => shareTicketFile(ticket.blob, ticket.filename, ticket.booking.movieTitle)}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#f4c44e] hover:bg-[#ffd56e] text-xs font-semibold text-[#120820] transition-colors"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Share / Save
                </button>
              )}

              <button
                type="button"
                onClick={() => triggerBlobDownload(ticket.blob, ticket.filename)}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] text-xs font-semibold text-white transition-all"
              >
                <Download className="w-3.5 h-3.5" />
                Download PNG
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
