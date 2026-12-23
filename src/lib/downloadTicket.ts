import QRCode from 'qrcode';
import { formatInr } from './api';
import type { BookingRecord } from '../types';

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current) {
    let tail = current;
    if (lines.length === maxLines - 1 && words.join(' ').length > [...lines, current].join(' ').length) {
      while (tail.length > 0 && ctx.measureText(`${tail}…`).width > maxWidth) {
        tail = tail.slice(0, -1);
      }
      tail = `${tail}…`;
    }
    lines.push(tail);
  }
  return lines.slice(0, maxLines);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load QR image'));
    img.src = src;
  });
}

export function formatBookingMessageText(booking: BookingRecord): string {
  const seats = booking.seats.map((s) => `${s.id} (${s.tier})`).join(', ');
  return [
    `Movie Magic E-Ticket (${booking.id})`,
    `Movie: ${booking.movieTitle} (${booking.languageLabel})`,
    `Theatre: ${booking.theatreName} (${booking.screenLabel}), ${booking.city}`,
    `Show: ${booking.date} at ${booking.time}`,
    `Seats: ${seats}`,
    `Total Paid: ${formatInr(booking.total)}`,
    `Ref: ${booking.paymentRef}`,
  ].join('\n');
}

export async function generateTicketPng(
  booking: BookingRecord
): Promise<{ blob: Blob; dataUrl: string; filename: string }> {
  const width = 1200;
  const height = 640;
  const stubX = 860;
  const pad = 28;
  const cardX = pad;
  const cardY = pad;
  const cardW = width - pad * 2;
  const cardH = height - pad * 2;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas not supported on this device.');
  }

  // Outer Midnight Premiere backdrop
  const outerBg = ctx.createLinearGradient(0, 0, width, height);
  outerBg.addColorStop(0, '#07050c');
  outerBg.addColorStop(1, '#120822');
  ctx.fillStyle = outerBg;
  ctx.fillRect(0, 0, width, height);

  // Main ticket card fill
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  const cardGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
  cardGrad.addColorStop(0, '#1e1038');
  cardGrad.addColorStop(0.65, '#140b27');
  cardGrad.addColorStop(1, '#0d061b');
  ctx.fillStyle = cardGrad;
  ctx.fill();

  // Ambient glows inside clipped ticket
  ctx.save();
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.clip();

  const magentaGlow = ctx.createRadialGradient(780, 120, 10, 780, 120, 320);
  magentaGlow.addColorStop(0, 'rgba(240, 42, 166, 0.28)');
  magentaGlow.addColorStop(1, 'rgba(240, 42, 166, 0)');
  ctx.fillStyle = magentaGlow;
  ctx.fillRect(0, 0, width, height);

  const goldGlow = ctx.createRadialGradient(140, 560, 10, 140, 560, 280);
  goldGlow.addColorStop(0, 'rgba(244, 196, 78, 0.16)');
  goldGlow.addColorStop(1, 'rgba(244, 196, 78, 0)');
  ctx.fillStyle = goldGlow;
  ctx.fillRect(0, 0, width, height);

  // Right stub subtle tint
  ctx.fillStyle = 'rgba(11, 5, 22, 0.58)';
  ctx.fillRect(stubX, cardY, width - stubX, cardH);

  // Top neon accent strip
  const strip = ctx.createLinearGradient(cardX, 0, cardX + cardW, 0);
  strip.addColorStop(0, '#f02aa6');
  strip.addColorStop(0.55, '#f4c44e');
  strip.addColorStop(1, '#f02aa6');
  ctx.fillStyle = strip;
  ctx.fillRect(cardX, cardY, cardW, 7);
  ctx.restore();

  // Ticket border
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 32);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = 'rgba(244, 196, 78, 0.55)';
  ctx.stroke();

  // Perforated vertical tear line
  ctx.save();
  ctx.strokeStyle = 'rgba(244, 196, 78, 0.5)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([10, 10]);
  ctx.beginPath();
  ctx.moveTo(stubX, cardY + 26);
  ctx.lineTo(stubX, cardY + cardH - 26);
  ctx.stroke();
  ctx.restore();

  // Semicircular notches
  for (const ny of [cardY, cardY + cardH]) {
    ctx.beginPath();
    ctx.arc(stubX, ny, 20, 0, Math.PI * 2);
    ctx.fillStyle = '#07050c';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(244, 196, 78, 0.5)';
    ctx.stroke();
  }

  // Left section content
  const lx = cardX + 52;
  const maxTextW = stubX - lx - 48;

  ctx.fillStyle = '#f4c44e';
  ctx.font = '700 19px "JetBrains Mono", monospace';
  ctx.fillText(`MOVIE MAGIC  ·  ${booking.languageLabel.toUpperCase()}`, lx, 104);

  // Movie Title
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 56px "Big Shoulders Display", system-ui, sans-serif';
  const titleLines = wrapText(ctx, booking.movieTitle.toUpperCase(), maxTextW, 2);
  let y = 166;
  for (const line of titleLines) {
    ctx.fillText(line, lx, y);
    y += 58;
  }

  // Theatre & screen
  ctx.fillStyle = '#cfc5e8';
  ctx.font = '500 22px "DM Sans", system-ui, sans-serif';
  ctx.fillText(`${booking.theatreName}  ·  ${booking.screenLabel}`, lx, y + 6);
  ctx.fillStyle = '#9e90be';
  ctx.font = '500 18px "DM Sans", system-ui, sans-serif';
  ctx.fillText(booking.city, lx, y + 34);

  // Divider line
  const divY = 342;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(lx, divY);
  ctx.lineTo(stubX - 44, divY);
  ctx.stroke();

  // Date / Showtime / Total Paid grid
  const col1 = lx;
  const col2 = lx + 230;
  const col3 = lx + 470;

  ctx.fillStyle = '#9c8fbb';
  ctx.font = '500 16px "DM Sans", system-ui, sans-serif';
  ctx.fillText('DATE', col1, divY + 38);
  ctx.fillText('SHOWTIME', col2, divY + 38);
  ctx.fillText('TOTAL PAID', col3, divY + 38);

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 26px "JetBrains Mono", monospace';
  ctx.fillText(booking.date, col1, divY + 74);

  ctx.fillStyle = '#f4c44e';
  ctx.fillText(booking.time, col2, divY + 74);

  ctx.fillStyle = '#ffffff';
  ctx.fillText(formatInr(booking.total), col3, divY + 74);

  // Seats
  const seatLabelY = 468;
  ctx.fillStyle = '#9c8fbb';
  ctx.font = '500 16px "DM Sans", system-ui, sans-serif';
  ctx.fillText(`SEATS (${booking.seats.length})`, lx, seatLabelY);

  ctx.fillStyle = '#ff6bc8';
  ctx.font = '700 24px "JetBrains Mono", monospace';
  const seatText = booking.seats.map((s) => `${s.id} (${s.tier})`).join(', ');
  const seatLines = wrapText(ctx, seatText, maxTextW, 2);
  let sy = seatLabelY + 34;
  for (const sl of seatLines) {
    ctx.fillText(sl, lx, sy);
    sy += 30;
  }

  // Footer meta
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.fillRect(lx, 540, stubX - lx - 44, 1.5);

  ctx.fillStyle = '#b4a8cf';
  ctx.font = '500 17px "JetBrains Mono", monospace';
  ctx.fillText(`${booking.userName}${booking.userPhone ? ` · ${booking.userPhone}` : ''}`, lx, 574);

  ctx.textAlign = 'right';
  ctx.fillText(`REF ${booking.paymentRef}`, stubX - 44, 574);
  ctx.textAlign = 'left';

  // Right stub QR code
  const qrDataUrl = await QRCode.toDataURL(booking.qrPayload, {
    width: 320,
    margin: 2,
    color: { dark: '#0b0614', light: '#ffffff' },
  });
  const qrImg = await loadImage(qrDataUrl);

  const stubCenterX = stubX + (cardX + cardW - stubX) / 2;
  const qrBoxSize = 216;
  const qrBoxX = stubCenterX - qrBoxSize / 2;
  const qrBoxY = 148;

  ctx.fillStyle = '#f4c44e';
  ctx.textAlign = 'center';
  ctx.font = '700 20px "JetBrains Mono", monospace';
  ctx.fillText(`ADMIT ${booking.seats.length}`, stubCenterX, 114);

  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxSize, qrBoxSize, 20);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.drawImage(qrImg, qrBoxX + 12, qrBoxY + 12, qrBoxSize - 24, qrBoxSize - 24);

  ctx.fillStyle = '#ffffff';
  ctx.font = '700 26px "JetBrains Mono", monospace';
  ctx.fillText(booking.id, stubCenterX, qrBoxY + qrBoxSize + 52);

  ctx.fillStyle = '#b4a8cf';
  ctx.font = '600 15px "JetBrains Mono", monospace';
  ctx.fillText('SCAN AT CINEMA GATE', stubCenterX, qrBoxY + qrBoxSize + 84);

  ctx.fillStyle = '#ff6bc8';
  ctx.font = '500 14px "DM Sans", system-ui, sans-serif';
  ctx.fillText(booking.paymentMethod, stubCenterX, 558);
  ctx.textAlign = 'left';

  const safeId = booking.id.replace(/[^A-Za-z0-9_-]/g, '');
  const filename = `MovieMagic-${safeId}.png`;
  const dataUrl = canvas.toDataURL('image/png');
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode ticket PNG.'))), 'image/png');
  });

  return { blob, dataUrl, filename };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export async function canShareFiles(blob: Blob, filename: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') {
    return false;
  }
  try {
    const file = new File([blob], filename, { type: 'image/png' });
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export async function shareTicketFile(blob: Blob, filename: string, title: string): Promise<boolean> {
  try {
    const file = new File([blob], filename, { type: 'image/png' });
    await navigator.share({
      title: `Movie Magic Ticket — ${title}`,
      text: `Movie Magic e-ticket (${filename})`,
      files: [file],
    });
    return true;
  } catch {
    return false;
  }
}
