import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { AlertCircle, Check, CheckCircle2, Database, Download, Mail, Phone, RefreshCw, Ticket, Trash2 } from 'lucide-react';
import { cancelBooking, fetchMyBookings, formatInr, resendBookingNotification, resubscribeSns } from '../lib/api';
import { cancelFirestoreBooking, listUserBookings, updateUserPhone } from '../lib/firestoreDb';
import { generateTicketPng, triggerBlobDownload } from '../lib/downloadTicket';
import { TicketDownloadModal, type ReadyTicketImage } from './TicketDownloadModal';
import type { BookingRecord, EmailNotificationStatus, UserProfile } from '../types';

interface MyBookingsViewProps {
  user: UserProfile | null;
  onUserUpdated?: (user: UserProfile) => void;
  onOpenAuth: () => void;
  onExplore: () => void;
}

function MiniQr({ payload, id }: { payload: string; id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(payload, {
      width: 120,
      margin: 1,
      color: { dark: '#0b0614', light: '#f8f5ff' },
    })
      .then((u) => {
        if (!cancelled) setUrl(u);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [payload]);

  return url ? (
    <img src={url} alt={`QR code for ${id}`} className="w-24 h-24 rounded-md" />
  ) : (
    <div className="w-24 h-24 rounded-md mm-skeleton" />
  );
}

export function MyBookingsView({ user, onUserUpdated, onOpenAuth, onExplore }: MyBookingsViewProps) {
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resubLoading, setResubLoading] = useState(false);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [ticketPreview, setTicketPreview] = useState<ReadyTicketImage | null>(null);
  const [snsBanner, setSnsBanner] = useState<EmailNotificationStatus | null>(user?.snsSubscription || null);
  const [phoneInput, setPhoneInput] = useState(user?.phone || '');
  const [savingPhone, setSavingPhone] = useState(false);
  const [phoneSaved, setPhoneSaved] = useState(false);

  const isFirebase = user?.authProvider === 'firebase';

  useEffect(() => {
    setPhoneInput(user?.phone || '');
  }, [user?.phone]);

  useEffect(() => {
    if (!user) return;
    setSnsBanner(user.snsSubscription || null);
    let cancelled = false;
    setLoading(true);
    setError(null);
    const loader =
      user.authProvider === 'firebase'
        ? listUserBookings(user.id)
        : fetchMyBookings().then((res) => res.bookings);
    loader
      .then((list) => {
        if (!cancelled) setBookings(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Unable to load bookings.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const handleSavePhone = async () => {
    if (!user || !isFirebase) return;
    setSavingPhone(true);
    setPhoneSaved(false);
    setError(null);
    try {
      const updated = await updateUserPhone(user, phoneInput);
      onUserUpdated?.(updated);
      setPhoneSaved(true);
      window.setTimeout(() => setPhoneSaved(false), 2000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save mobile number.');
    } finally {
      setSavingPhone(false);
    }
  };

  const handleResubscribe = async () => {
    setResubLoading(true);
    try {
      const res = await resubscribeSns();
      setSnsBanner(res.snsSubscription);
    } catch (err) {
      setSnsBanner({
        status: 'failed',
        message: err instanceof Error ? err.message : 'Unable to reach Amazon SNS.',
      });
    } finally {
      setResubLoading(false);
    }
  };

  const handleRetryNotification = async (bookingId: string) => {
    setResendingId(bookingId);
    try {
      const res = await resendBookingNotification(bookingId);
      setBookings((prev) => prev.map((item) => (item.id === bookingId ? res.booking : item)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not resend notification.');
    } finally {
      setResendingId(null);
    }
  };

  const handleCancelBooking = async (booking: BookingRecord) => {
    setCancellingId(booking.id);
    setError(null);
    try {
      if (isFirebase || booking.showtimeKey) {
        await cancelFirestoreBooking(booking);
      } else {
        await cancelBooking(booking.id);
      }
      setBookings((prev) => prev.filter((item) => item.id !== booking.id));
      setConfirmCancelId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel booking.');
    } finally {
      setCancellingId(null);
    }
  };

  const handleDownload = async (booking: BookingRecord) => {
    setDownloadingId(booking.id);
    setError(null);
    try {
      const rendered = await generateTicketPng(booking);
      triggerBlobDownload(rendered.blob, rendered.filename);
      setTicketPreview({ booking, ...rendered });
    } catch {
      setError('Could not generate the ticket image on this device.');
    } finally {
      setDownloadingId(null);
    }
  };

  if (!user) {
    return (
      <section className="max-w-3xl mx-auto px-4 sm:px-6 py-20 text-center space-y-5">
        <Ticket className="w-12 h-12 mx-auto text-[#f4c44e]/85" />
        <h1 className="font-display text-4xl sm:text-5xl font-extrabold text-white">
          Sign In to View Your Tickets
        </h1>
        <p className="text-sm sm:text-base text-[#b8abcf] max-w-md mx-auto">
          Access all your confirmed Midnight Premiere bookings, scannable QR codes, and Amazon SNS email delivery statuses.
        </p>
        <button
          type="button"
          onClick={onOpenAuth}
          className="px-6 py-3 rounded-xl bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] text-sm font-semibold text-white shadow-[0_8px_24px_rgba(240,42,166,0.35)] transition-all"
        >
          Sign In / Register
        </button>
      </section>
    );
  }

  return (
    <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="font-mono-tech text-xs text-[#f4c44e]">MY BOOKINGS</p>
          <h1 className="font-display text-4xl sm:text-5xl font-extrabold text-white leading-none mt-1">
            {user.name}’s Passes
          </h1>
          <p className="text-sm text-[#b2a5cc] mt-1">
            {user.phone ? `${user.phone} (SMS)` : ''}
            {user.phone && user.email ? ' · ' : ''}
            {user.email || ''}
          </p>
        </div>

        {isFirebase ? (
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/12 border border-emerald-400/30 text-[11px] font-medium text-emerald-200">
              <Database className="w-3.5 h-3.5" />
              Cloud Firestore
            </span>
            <div className="flex items-center gap-1.5">
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-[#8d7fae] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="Mobile for SMS"
                  aria-label="Mobile number"
                  className="w-36 pl-8 pr-2.5 py-1.5 rounded-xl bg-[#0a0614] border border-white/12 focus:border-[#f02aa6] text-xs text-white placeholder-[#72658d] outline-none"
                />
              </div>
              <button
                type="button"
                onClick={handleSavePhone}
                disabled={savingPhone}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-xs font-medium text-white transition-colors"
              >
                {phoneSaved ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : null}
                {savingPhone ? 'Saving…' : phoneSaved ? 'Saved' : 'Save'}
              </button>
            </div>
          </div>
        ) : user.email ? (
          <button
            type="button"
            onClick={handleResubscribe}
            disabled={resubLoading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/7 hover:bg-white/13 border border-white/12 text-xs font-medium text-white transition-colors self-start sm:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${resubLoading ? 'animate-spin' : ''}`} />
            Send AWS Confirmation Email
          </button>
        ) : null}
      </div>

      {snsBanner && (
        <div
          className={`rounded-xl p-4 border text-xs sm:text-sm flex items-start gap-3 ${
            snsBanner.status === 'subscribed_pending_confirmation'
              ? 'bg-emerald-500/10 border-emerald-400/35 text-emerald-100'
              : snsBanner.status === 'missing_secrets'
                ? 'bg-[#f4c44e]/10 border-[#f4c44e]/35 text-[#fce8b2]'
                : 'bg-rose-500/10 border-rose-400/35 text-rose-100'
          }`}
        >
          <Mail className="w-4 h-4 shrink-0 mt-0.5" />
          <p>{snsBanner.message}</p>
        </div>
      )}

      {error && (
        <div className="rounded-xl p-4 border bg-rose-500/10 border-rose-400/35 text-sm text-rose-100 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {loading ? (
        <div className="space-y-4">
          <div className="h-40 rounded-2xl mm-skeleton" />
          <div className="h-40 rounded-2xl mm-skeleton" />
        </div>
      ) : bookings.length === 0 ? (
        <div className="mm-glass rounded-2xl p-10 text-center space-y-4">
          <Ticket className="w-10 h-10 mx-auto text-[#f4c44e]/75" />
          <h2 className="font-display text-2xl font-bold text-white">No bookings yet</h2>
          <p className="text-sm text-[#b2a5cc]">Pick a premiere and lock your favorite seats.</p>
          <button
            type="button"
            onClick={onExplore}
            className="px-5 py-2.5 rounded-xl bg-[#f02aa6] hover:bg-[#ff42b9] text-sm font-semibold text-white transition-colors"
          >
            Browse Movies
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {bookings.map((b) => {
            const sent = b.emailNotification.status === 'sent';
            const confirmingCancel = confirmCancelId === b.id;
            return (
              <article
                key={b.id}
                className="mm-glass rounded-2xl overflow-hidden flex flex-col md:flex-row items-stretch border border-white/12"
              >
                <div className="flex-1 p-5 sm:p-6 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-mono-tech text-[11px] text-[#f4c44e]">
                        {b.id} · {b.languageLabel.toUpperCase()}
                      </p>
                      <h2 className="font-display text-3xl font-bold text-white leading-tight mt-0.5">
                        {b.movieTitle}
                      </h2>
                      <p className="text-xs text-[#b8abcf] mt-0.5">
                        {b.theatreName} · {b.screenLabel} · {b.city}
                      </p>
                    </div>
                    <div className="text-right font-mono-tech">
                      <p className="text-lg font-bold text-[#f4c44e]">{formatInr(b.total)}</p>
                      <p className="text-[11px] text-[#9e91ba]">{b.paymentMethod}</p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-[#d7cee8]">
                    <span className="font-mono-tech">{b.date}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tech text-[#f4c44e]">{b.time}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tech text-[#ff70cc]">
                      Seats: {b.seats.map((s) => `${s.id} (${s.tier})`).join(', ')}
                    </span>
                  </div>

                  <div className="pt-2 border-t border-white/8 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      {sent ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                      ) : (
                        <AlertCircle className="w-4 h-4 text-[#f4c44e] shrink-0 mt-0.5" />
                      )}
                      <span className={sent ? 'text-emerald-200' : 'text-[#f2d68a]'}>
                        {b.emailNotification.message}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleDownload(b)}
                        disabled={downloadingId === b.id}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] text-[11px] font-semibold text-white transition-all"
                      >
                        <Download className="w-3 h-3" />
                        {downloadingId === b.id ? 'Preparing…' : 'Download'}
                      </button>
                      {!sent && !isFirebase && !b.showtimeKey && (
                        <button
                          type="button"
                          onClick={() => handleRetryNotification(b.id)}
                          disabled={resendingId === b.id}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/8 hover:bg-white/15 border border-white/14 text-[11px] font-medium text-white transition-colors"
                        >
                          <RefreshCw className={`w-3 h-3 ${resendingId === b.id ? 'animate-spin' : ''}`} />
                          {resendingId === b.id ? 'Sending…' : 'Retry SMS/Email'}
                        </button>
                      )}
                      {confirmingCancel ? (
                        <>
                          <button
                            type="button"
                            onClick={() => handleCancelBooking(b)}
                            disabled={cancellingId === b.id}
                            className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-[11px] font-semibold text-white transition-colors"
                          >
                            {cancellingId === b.id ? 'Cancelling…' : 'Confirm Cancel'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCancelId(null)}
                            className="px-2.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/14 text-[11px] text-[#d7cee8] transition-colors"
                          >
                            Keep
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmCancelId(b.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 border border-white/10 hover:border-rose-400/40 text-[11px] text-[#c7bddb] hover:text-rose-200 transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="md:w-44 bg-[#0b0615]/90 border-t md:border-t-0 md:border-l border-dashed border-[#f4c44e]/40 p-5 flex flex-col items-center justify-center gap-2">
                  <div className="p-1.5 bg-white rounded-lg">
                    <MiniQr payload={b.qrPayload} id={b.id} />
                  </div>
                  <span className="font-mono-tech text-[11px] text-[#b8abcf]">SCAN AT GATE</span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <TicketDownloadModal ticket={ticketPreview} onClose={() => setTicketPreview(null)} />
    </section>
  );
}
