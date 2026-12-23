import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import confetti from 'canvas-confetti';
import QRCode from 'qrcode';
import { AlertCircle, Check, CheckCircle2, Copy, Download, Mail, Printer, RefreshCw, Scissors, Ticket } from 'lucide-react';
import { formatInr, resendBookingNotification } from '../lib/api';
import { formatBookingMessageText, generateTicketPng, triggerBlobDownload } from '../lib/downloadTicket';
import { TicketDownloadModal, type ReadyTicketImage } from './TicketDownloadModal';
import type { BookingRecord } from '../types';

interface BookingSuccessTicketProps {
  booking: BookingRecord;
  onViewMyBookings: () => void;
  onBookAnother: () => void;
}

export function BookingSuccessTicket({
  booking,
  onViewMyBookings,
  onBookAnother,
}: BookingSuccessTicketProps) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [torn, setTorn] = useState(false);
  const [emailStatus, setEmailStatus] = useState(booking.emailNotification);
  const [retrying, setRetrying] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [ticketPreview, setTicketPreview] = useState<ReadyTicketImage | null>(null);

  useEffect(() => {
    setEmailStatus(booking.emailNotification);
  }, [booking]);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(booking.qrPayload, {
      width: 180,
      margin: 1,
      color: {
        dark: '#0c0617',
        light: '#f8f5ff',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      });

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (!reduced) {
      const t1 = window.setTimeout(() => {
        confetti({
          particleCount: 70,
          spread: 68,
          origin: { y: 0.56 },
          colors: ['#f02aa6', '#f4c44e', '#ff70cc', '#ffffff'],
        });
      }, 450);
      const t2 = window.setTimeout(() => {
        setTorn(true);
      }, 1500);
      return () => {
        cancelled = true;
        window.clearTimeout(t1);
        window.clearTimeout(t2);
      };
    }
    return () => {
      cancelled = true;
    };
  }, [booking]);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      const res = await resendBookingNotification(booking.id);
      setEmailStatus(res.booking.emailNotification);
    } catch (err) {
      setEmailStatus({
        status: 'failed',
        message: err instanceof Error ? err.message : 'Retry failed.',
      });
    } finally {
      setRetrying(false);
    }
  };

  const handleDownloadTicket = async () => {
    setDownloading(true);
    try {
      const rendered = await generateTicketPng(booking);
      triggerBlobDownload(rendered.blob, rendered.filename);
      setTicketPreview({ booking, ...rendered });
    } catch {
      setEmailStatus({
        status: 'failed',
        message: 'Could not generate ticket image on this device. Please try Print Ticket.',
      });
    } finally {
      setDownloading(false);
    }
  };

  const handleCopyTicket = async () => {
    try {
      await navigator.clipboard.writeText(formatBookingMessageText(booking));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors on restricted browsers
    }
  };

  const emailOk = emailStatus.status === 'sent';

  return (
    <div className="max-w-3xl mx-auto space-y-6 py-4">
      <div className="text-center space-y-2">
        <p className="font-mono-tech text-xs text-[#f4c44e] tracking-widest">
          CONFIRMED · {booking.id}
        </p>
        <h2 className="font-display text-4xl sm:text-5xl font-extrabold text-white mm-headline-balance">
          Your Seats Are Reserved
        </h2>
        <p className="text-sm text-[#c4b9dc]">
          Your 3D Midnight Premiere pass is printed below with a scannable entry QR code.
        </p>
      </div>

      {/* Printing slot */}
      <div className="relative flex flex-col items-center">
        <div
          aria-hidden="true"
          className="w-[92%] max-w-2xl h-3.5 rounded-full bg-gradient-to-b from-[#2b1e44] to-[#08040f] border border-white/15 shadow-[0_6px_18px_rgba(240,42,166,0.3)] z-10 no-print"
        />

        {/* 3D Printed & Perforated Stub Ticket */}
        <motion.div
          initial={{ y: -90, opacity: 0, rotateX: 28, scale: 0.94 }}
          animate={{ y: 0, opacity: 1, rotateX: 0, scale: 1 }}
          transition={{ duration: 0.72, ease: [0.16, 1, 0.3, 1] }}
          style={{ perspective: 1200, transformStyle: 'preserve-3d' }}
          className="relative w-full max-w-2xl -mt-1.5 flex flex-col sm:flex-row items-stretch drop-shadow-[0_24px_48px_rgba(0,0,0,0.65)]"
        >
          {/* Main Pass */}
          <div className="flex-1 rounded-t-2xl sm:rounded-l-2xl sm:rounded-tr-none bg-gradient-to-br from-[#1d1133] via-[#130b24] to-[#0c0617] border border-[#f4c44e]/45 p-6 space-y-5 relative overflow-hidden">
            <div
              aria-hidden="true"
              className="absolute -top-12 -right-12 w-40 h-40 rounded-full bg-[#f02aa6]/20 blur-2xl pointer-events-none"
            />
            <div className="flex items-start justify-between gap-4 relative z-10">
              <div>
                <p className="font-mono-tech text-[11px] text-[#f4c44e]">
                  MOVIE MAGIC · {booking.languageLabel.toUpperCase()}
                </p>
                <h3 className="font-display text-3xl sm:text-4xl font-extrabold text-white leading-tight mt-0.5">
                  {booking.movieTitle}
                </h3>
                <p className="text-xs text-[#cbbfe5] mt-1">
                  {booking.theatreName} · {booking.screenLabel}
                </p>
              </div>
              <Ticket className="w-7 h-7 text-[#f4c44e] shrink-0" />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 pt-3 border-t border-white/10 text-xs relative z-10">
              <div>
                <p className="text-[#9e91ba]">Date</p>
                <p className="font-mono-tech text-sm font-semibold text-white mt-0.5">{booking.date}</p>
              </div>
              <div>
                <p className="text-[#9e91ba]">Showtime</p>
                <p className="font-mono-tech text-sm font-semibold text-[#f4c44e] mt-0.5">{booking.time}</p>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <p className="text-[#9e91ba]">Total Paid</p>
                <p className="font-mono-tech text-sm font-semibold text-white mt-0.5">
                  {formatInr(booking.total)}
                </p>
              </div>
            </div>

            <div className="space-y-1 relative z-10">
              <p className="text-xs text-[#9e91ba]">
                Seats ({booking.seats.length})
              </p>
              <p className="font-mono-tech text-sm font-semibold text-[#ff70cc]">
                {booking.seats.map((s) => `${s.id} (${s.tier})`).join(', ')}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/10 text-[11px] font-mono-tech text-[#a79cbf] relative z-10">
              <span>{booking.userName} · {booking.city}</span>
              <span>Ref {booking.paymentRef}</span>
            </div>
          </div>

          {/* Perforated Tear Line (Desktop vertical / Mobile horizontal) */}
          <div className="hidden sm:flex flex-col items-center justify-center relative z-20 -mx-px">
            <div className="w-5 h-5 rounded-full bg-[#07050c] -mt-2.5 border-b border-[#f4c44e]/45" />
            <div className="flex-1 w-0.5 mm-perforation-vertical" />
            <div className="w-5 h-5 rounded-full bg-[#07050c] -mb-2.5 border-t border-[#f4c44e]/45" />
          </div>
          <div className="sm:hidden h-0.5 w-full mm-perforation" />

          {/* Detachable QR Stub */}
          <motion.div
            animate={
              torn
                ? { x: 14, y: 10, rotate: 5 }
                : { x: 0, y: 0, rotate: 0 }
            }
            transition={{ type: 'spring', stiffness: 260, damping: 20 }}
            className="sm:w-52 rounded-b-2xl sm:rounded-r-2xl sm:rounded-bl-none bg-gradient-to-b from-[#23143d] to-[#120922] border border-[#f02aa6]/45 p-5 flex flex-col items-center justify-center gap-3 text-center"
          >
            <div className="p-2 rounded-xl bg-white shadow-inner">
              {qrDataUrl ? (
                <img src={qrDataUrl} alt={`QR code for booking ${booking.id}`} className="w-28 h-28" />
              ) : (
                <div className="w-28 h-28 mm-skeleton rounded-md" />
              )}
            </div>
            <div>
              <p className="font-mono-tech text-[11px] text-[#f4c44e] font-semibold">ADMIT {booking.seats.length}</p>
              <p className="font-mono-tech text-xs text-white mt-0.5">{booking.id}</p>
            </div>
            <button
              type="button"
              onClick={() => setTorn((v) => !v)}
              className="no-print inline-flex items-center gap-1 text-[11px] text-[#d4cae8] hover:text-[#f4c44e] transition-colors"
            >
              <Scissors className="w-3 h-3" />
              {torn ? 'Re-attach stub' : 'Tear stub'}
            </button>
          </motion.div>
        </motion.div>
      </div>

      {/* Honest Amazon SNS Email/SMS Status */}
      <div
        className={`rounded-2xl p-4 sm:p-5 border flex flex-wrap items-start justify-between gap-3 ${
          emailOk
            ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-100'
            : emailStatus.status === 'missing_secrets'
              ? 'bg-[#f4c44e]/10 border-[#f4c44e]/35 text-[#fce8b2]'
              : 'bg-rose-500/10 border-rose-400/35 text-rose-100'
        }`}
      >
        <div className="flex items-start gap-3 flex-1 min-w-0">
          {emailOk ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
          ) : emailStatus.status === 'missing_secrets' ? (
            <Mail className="w-5 h-5 text-[#f4c44e] shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-5 h-5 text-rose-300 shrink-0 mt-0.5" />
          )}
          <div className="space-y-1 text-xs sm:text-sm leading-relaxed">
            <p className="font-semibold">
              {emailOk
                ? 'Amazon SNS Ticket Alert Sent'
                : booking.showtimeKey
                  ? 'Saved in Cloud Database — Download Ticket Below'
                  : emailStatus.status === 'missing_secrets'
                    ? 'Booking Saved — SMS/Email Not Sent (AWS Secrets Missing)'
                    : 'Booking Saved — Message Delivery Failed'}
            </p>
            <p className="opacity-90">{emailStatus.message}</p>
            {emailStatus.messageId && (
              <p className="font-mono-tech text-[11px] opacity-80">Message ID: {emailStatus.messageId}</p>
            )}
          </div>
        </div>
        {!emailOk && !booking.showtimeKey && (
          <button
            type="button"
            onClick={handleRetry}
            disabled={retrying}
            className="no-print inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/18 border border-white/18 text-xs font-medium text-white shrink-0 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${retrying ? 'animate-spin' : ''}`} />
            {retrying ? 'Sending…' : 'Retry SMS/Email'}
          </button>
        )}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-center gap-3 pt-2 no-print">
        <button
          type="button"
          onClick={handleDownloadTicket}
          disabled={downloading}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] disabled:opacity-60 text-sm font-semibold text-white shadow-[0_8px_24px_rgba(240,42,166,0.38)] transition-all"
        >
          <Download className="w-4 h-4" />
          {downloading ? 'Preparing…' : 'Download Ticket'}
        </button>
        <button
          type="button"
          onClick={handleCopyTicket}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/14 text-sm font-medium text-white transition-colors"
        >
          {copied ? <Check className="w-4 h-4 text-emerald-300" /> : <Copy className="w-4 h-4" />}
          {copied ? 'Copied!' : 'Copy Details'}
        </button>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/14 text-sm font-medium text-white transition-colors"
        >
          <Printer className="w-4 h-4" />
          Print
        </button>
        <button
          type="button"
          onClick={onViewMyBookings}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#f4c44e] hover:bg-[#ffd56e] text-sm font-semibold text-[#120820] transition-colors"
        >
          My Bookings
        </button>
        <button
          type="button"
          onClick={onBookAnother}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/8 hover:bg-white/15 border border-white/14 text-sm font-medium text-white transition-colors"
        >
          Explore Movies
        </button>
      </div>

      <TicketDownloadModal ticket={ticketPreview} onClose={() => setTicketPreview(null)} />
    </div>
  );
}
