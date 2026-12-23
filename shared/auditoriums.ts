export type SeatTier = 'Silver' | 'Gold' | 'Recliner';
export type SeatCategory = 'standard' | 'premium' | 'recliner';
export type AuditoriumLayoutType =
  | 'standard_rect'
  | 'luxury_recliner'
  | 'imax_mega'
  | 'premium_amphitheatre';

export interface PricingConfig {
  Silver: number;
  Gold: number;
  Recliner: number;
  convenienceFeePerSeat: number;
  gstRate: number;
}

export interface SeatLayoutItem {
  id: string;
  row: string;
  rowIndex: number;
  number: number;
  tier: SeatTier;
  category: SeatCategory;
  price: number;
  // 3D world coordinates (meters, screen faces +Z, audience sits at +Z looking toward -Z)
  x: number;
  y: number;
  z: number;
  rotY: number;
  width: number;
  depth: number;
  povHeight: number;
  aisleAfter?: boolean;
}

export interface ScreenDimensions {
  width: number;
  depth: number;
  wallHeight: number;
  riserStep: number;
  frontOffset: number;
}

export interface ScreenSurfaceConfig {
  width: number;
  height: number;
  curvature: number; // 0 = flat, >0 concave curve
  z: number;
  y: number;
  frameColor: string;
  glowColor: string;
}

export interface AuditoriumAccent {
  primary: string;
  secondary: string;
  wallTint: string;
  floorTint: string;
  ledColor: string;
}

export interface CameraPreset {
  position: [number, number, number];
  target: [number, number, number];
  fov?: number;
}

export interface AuditoriumScreenDef {
  id: string;
  name: string;
  shortLabel: string;
  layoutType: AuditoriumLayoutType;
  layoutLabel: string;
  format: string;
  soundSystem: string;
  description: string;
  times: string[];
  pricing: PricingConfig;
  dimensions: ScreenDimensions;
  screen: ScreenSurfaceConfig;
  accent: AuditoriumAccent;
  camera: {
    overview: CameraPreset;
    front: CameraPreset;
  };
  seats: SeatLayoutItem[];
  totalSeats: number;
  rowCount: number;
  hasBalcony?: boolean;
}

export interface TheatreCatalogItem {
  id: string;
  templateId: string;
  name: string;
  city: string;
  area: string;
  address: string;
  rating: number;
  info: string;
  amenities: string[];
  formats: string[];
  availableLanguages: string[];
  startingPrice: number;
  screens: AuditoriumScreenDef[];
}

export const CITIES = [
  'Hyderabad',
  'Mumbai',
  'Bengaluru',
  'Chennai',
  'Delhi NCR',
  'Kochi',
  'Pune',
  'Kolkata',
];

const ROW_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

interface RowBlueprint {
  count: number;
  tier: SeatTier;
  category: SeatCategory;
  aislesAfter: number[];
  seatWidth?: number;
  seatDepth?: number;
  gap?: number;
  aisleGap?: number;
  curveFactor?: number; // extra Z pull forward at outer edges
  balconyStep?: number; // extra elevation for tiered balcony rows
  rowZ?: number;
  rowY?: number;
}

function buildRowsFromBlueprint(
  rows: RowBlueprint[],
  pricing: PricingConfig,
  opts: {
    startZ: number;
    rowSpacing: number;
    riserStep: number;
    defaultSeatWidth: number;
    defaultSeatDepth: number;
    defaultGap: number;
    defaultAisleGap: number;
    povHeightBase: number;
    screenZ: number;
  }
): SeatLayoutItem[] {
  const seats: SeatLayoutItem[] = [];

  rows.forEach((rowDef, rIdx) => {
    const rowLabel = ROW_LETTERS[rIdx] || `R${rIdx + 1}`;
    const sw = rowDef.seatWidth ?? opts.defaultSeatWidth;
    const sd = rowDef.seatDepth ?? opts.defaultSeatDepth;
    const gap = rowDef.gap ?? opts.defaultGap;
    const aisleGap = rowDef.aisleGap ?? opts.defaultAisleGap;
    const aisleSet = new Set(rowDef.aislesAfter);

    // Compute exact total row width so seats center cleanly around x = 0
    let totalWidth = 0;
    for (let i = 1; i <= rowDef.count; i += 1) {
      totalWidth += sw;
      if (i < rowDef.count) {
        totalWidth += gap + (aisleSet.has(i) ? aisleGap : 0);
      }
    }

    const baseZ = rowDef.rowZ ?? opts.startZ + rIdx * opts.rowSpacing;
    const baseY = rowDef.rowY ?? rIdx * opts.riserStep + (rowDef.balconyStep ?? 0);
    const price = pricing[rowDef.tier];
    const curve = rowDef.curveFactor ?? 0;

    let cursorX = -totalWidth / 2;
    for (let i = 1; i <= rowDef.count; i += 1) {
      const centerX = cursorX + sw / 2;
      const normX = totalWidth > 0 ? centerX / (totalWidth / 2) : 0; // -1 .. 1
      // Outer seats subtly curve closer to screen
      const z = baseZ - curve * (normX * normX);
      const dx = -centerX;
      const dz = opts.screenZ - z;
      // Rotate seat slightly to face center of the screen (screen is at -Z)
      const faceScreenAngle = Math.atan2(dx, -dz);
      const rotY = rowDef.curveFactor && rowDef.curveFactor > 0 ? -faceScreenAngle * 0.58 : 0;

      seats.push({
        id: `${rowLabel}${i}`,
        row: rowLabel,
        rowIndex: rIdx,
        number: i,
        tier: rowDef.tier,
        category: rowDef.category,
        price,
        x: Number(centerX.toFixed(3)),
        y: Number(baseY.toFixed(3)),
        z: Number(z.toFixed(3)),
        rotY: Number(rotY.toFixed(4)),
        width: sw,
        depth: sd,
        povHeight: rowDef.category === 'recliner' ? opts.povHeightBase + 0.08 : opts.povHeightBase,
        aisleAfter: aisleSet.has(i),
      });

      cursorX += sw + gap + (aisleSet.has(i) ? aisleGap : 0);
    }
  });

  return seats;
}

// ---------------------------------------------------------------------------
// 4 Distinct Theatres, 8 Completely Unique Auditorium Screen Designs
// ---------------------------------------------------------------------------

function makeStandardRectClassic(pricing: PricingConfig): AuditoriumScreenDef {
  const rows: RowBlueprint[] = [
    { count: 10, tier: 'Silver', category: 'standard', aislesAfter: [5] },
    { count: 10, tier: 'Silver', category: 'standard', aislesAfter: [5] },
    { count: 10, tier: 'Silver', category: 'standard', aislesAfter: [5] },
    { count: 10, tier: 'Gold', category: 'premium', aislesAfter: [5] },
    { count: 10, tier: 'Gold', category: 'premium', aislesAfter: [5] },
    { count: 10, tier: 'Gold', category: 'premium', aislesAfter: [5] },
    { count: 8, tier: 'Recliner', category: 'recliner', aislesAfter: [4], seatWidth: 0.92, seatDepth: 1.05, gap: 0.22 },
  ];
  const screenZ = -7.6;
  const seats = buildRowsFromBlueprint(rows, pricing, {
    startZ: -2.2,
    rowSpacing: 1.48,
    riserStep: 0.28,
    defaultSeatWidth: 0.72,
    defaultSeatDepth: 0.72,
    defaultGap: 0.16,
    defaultAisleGap: 1.25,
    povHeightBase: 1.15,
    screenZ,
  });

  return {
    id: 'lumiere-audi-1',
    name: 'Audi 1 · Classic Rectangular',
    shortLabel: 'Audi 1',
    layoutType: 'standard_rect',
    layoutLabel: 'Standard Rectangular',
    format: '2K / 4K Digital',
    soundSystem: 'Dolby 7.1 Surround',
    description: 'Traditional rectangular cinema hall with crisp sightlines, a flat-framed screen, and central walkway.',
    times: ['10:15 AM', '01:30 PM', '04:45 PM', '07:45 PM', '10:50 PM'],
    pricing,
    dimensions: { width: 13.6, depth: 19.5, wallHeight: 7.4, riserStep: 0.28, frontOffset: 5.4 },
    screen: { width: 10.2, height: 4.5, curvature: 0, z: screenZ, y: 2.85, frameColor: '#f4c44e', glowColor: '#38bdf8' },
    accent: { primary: '#38bdf8', secondary: '#f4c44e', wallTint: '#161326', floorTint: '#0e0b1a', ledColor: '#38bdf8' },
    camera: {
      overview: { position: [8.8, 7.6, 13.6], target: [0, 1.4, -0.5], fov: 46 },
      front: { position: [0, 2.2, -3.5], target: [0, 1.2, 6.2] },
    },
    seats,
    totalSeats: seats.length,
    rowCount: rows.length,
  };
}

function makeStandardRectWide(pricing: PricingConfig): AuditoriumScreenDef {
  const rows: RowBlueprint[] = [
    { count: 12, tier: 'Silver', category: 'standard', aislesAfter: [3, 9] },
    { count: 12, tier: 'Silver', category: 'standard', aislesAfter: [3, 9] },
    { count: 12, tier: 'Silver', category: 'standard', aislesAfter: [3, 9] },
    { count: 12, tier: 'Gold', category: 'premium', aislesAfter: [3, 9] },
    { count: 12, tier: 'Gold', category: 'premium', aislesAfter: [3, 9] },
    { count: 12, tier: 'Gold', category: 'premium', aislesAfter: [3, 9] },
    { count: 12, tier: 'Gold', category: 'premium', aislesAfter: [3, 9] },
    { count: 10, tier: 'Recliner', category: 'recliner', aislesAfter: [2, 8], seatWidth: 0.88, seatDepth: 1.0, gap: 0.2 },
  ];
  const screenZ = -8.4;
  const seats = buildRowsFromBlueprint(rows, pricing, {
    startZ: -2.4,
    rowSpacing: 1.42,
    riserStep: 0.31,
    defaultSeatWidth: 0.72,
    defaultSeatDepth: 0.72,
    defaultGap: 0.14,
    defaultAisleGap: 1.05,
    povHeightBase: 1.15,
    screenZ,
  });

  return {
    id: 'lumiere-audi-2',
    name: 'Audi 2 · Dolby Atmos Twin-Aisle',
    shortLabel: 'Audi 2',
    layoutType: 'standard_rect',
    layoutLabel: 'Twin-Aisle Rectangular',
    format: '4K Laser Projection',
    soundSystem: 'Dolby Atmos 64-Ch',
    description: 'Wider rectangular stadium hall with dual side aisles for effortless center-block access.',
    times: ['11:00 AM', '02:20 PM', '05:40 PM', '09:00 PM'],
    pricing,
    dimensions: { width: 16.4, depth: 21.5, wallHeight: 8.2, riserStep: 0.31, frontOffset: 6.0 },
    screen: { width: 12.6, height: 5.4, curvature: 0.08, z: screenZ, y: 3.1, frameColor: '#38bdf8', glowColor: '#f02aa6' },
    accent: { primary: '#38bdf8', secondary: '#f02aa6', wallTint: '#141226', floorTint: '#0b0a17', ledColor: '#60a5fa' },
    camera: {
      overview: { position: [10.6, 8.8, 15.2], target: [0, 1.7, -0.4], fov: 48 },
      front: { position: [0, 2.4, -3.5], target: [0, 1.6, 7.0] },
    },
    seats,
    totalSeats: seats.length,
    rowCount: rows.length,
  };
}

function makeLuxuryReclinerPods(pricing: PricingConfig): AuditoriumScreenDef {
  const rows: RowBlueprint[] = [
    { count: 6, tier: 'Gold', category: 'premium', aislesAfter: [3], seatWidth: 1.05, seatDepth: 0.96, gap: 0.42, aisleGap: 1.5, curveFactor: 0.4 },
    { count: 6, tier: 'Recliner', category: 'recliner', aislesAfter: [3], seatWidth: 1.18, seatDepth: 1.25, gap: 0.46, aisleGap: 1.55, curveFactor: 0.5 },
    { count: 6, tier: 'Recliner', category: 'recliner', aislesAfter: [3], seatWidth: 1.18, seatDepth: 1.25, gap: 0.46, aisleGap: 1.55, curveFactor: 0.5 },
    { count: 6, tier: 'Recliner', category: 'recliner', aislesAfter: [3], seatWidth: 1.18, seatDepth: 1.25, gap: 0.46, aisleGap: 1.55, curveFactor: 0.5 },
  ];
  const screenZ = -6.8;
  const seats = buildRowsFromBlueprint(rows, pricing, {
    startZ: -1.6,
    rowSpacing: 2.35,
    riserStep: 0.42,
    defaultSeatWidth: 1.15,
    defaultSeatDepth: 1.2,
    defaultGap: 0.44,
    defaultAisleGap: 1.5,
    povHeightBase: 1.18,
    screenZ,
  });

  return {
    id: 'velvet-suite-1',
    name: 'Luxe Suite 1 · Royal Recliners',
    shortLabel: 'Suite 1',
    layoutType: 'luxury_recliner',
    layoutLabel: 'Luxury Recliner Lounge',
    format: '4K HDR Dolby Vision',
    soundSystem: 'Dolby Atmos Lounge',
    description: 'Intimate 24-seat boutique lounge featuring oversized motorized leather recliners with butler tables.',
    times: ['11:30 AM', '02:45 PM', '06:00 PM', '09:15 PM'],
    pricing,
    dimensions: { width: 13.0, depth: 16.5, wallHeight: 6.4, riserStep: 0.42, frontOffset: 5.2 },
    screen: { width: 9.8, height: 4.3, curvature: 0.14, z: screenZ, y: 2.65, frameColor: '#c084fc', glowColor: '#a855f7' },
    accent: { primary: '#a855f7', secondary: '#f4c44e', wallTint: '#1f0f2e', floorTint: '#12081c', ledColor: '#c084fc' },
    camera: {
      overview: { position: [8.4, 6.2, 11.2], target: [0, 1.35, -0.4], fov: 46 },
      front: { position: [0, 2.0, -3.2], target: [0, 1.1, 4.8] },
    },
    seats,
    totalSeats: seats.length,
    rowCount: rows.length,
  };
}

function makeLuxuryCoupleCabins(pricing: PricingConfig): AuditoriumScreenDef {
  // 3 paired couple cabins per row (aisles after seat 2 and seat 4)
  const rows: RowBlueprint[] = [
    { count: 6, tier: 'Gold', category: 'premium', aislesAfter: [2, 4], seatWidth: 1.0, seatDepth: 0.96, gap: 0.14, aisleGap: 1.35, curveFactor: 0.3 },
    { count: 6, tier: 'Recliner', category: 'recliner', aislesAfter: [2, 4], seatWidth: 1.12, seatDepth: 1.25, gap: 0.12, aisleGap: 1.4, curveFactor: 0.4 },
    { count: 6, tier: 'Recliner', category: 'recliner', aislesAfter: [2, 4], seatWidth: 1.12, seatDepth: 1.25, gap: 0.12, aisleGap: 1.4, curveFactor: 0.4 },
    { count: 6, tier: 'Recliner', category: 'recliner', aislesAfter: [2, 4], seatWidth: 1.12, seatDepth: 1.25, gap: 0.12, aisleGap: 1.4, curveFactor: 0.4 },
    { count: 6, tier: 'Recliner', category: 'recliner', aislesAfter: [2, 4], seatWidth: 1.12, seatDepth: 1.25, gap: 0.12, aisleGap: 1.4, curveFactor: 0.4 },
  ];
  const screenZ = -7.2;
  const seats = buildRowsFromBlueprint(rows, pricing, {
    startZ: -1.8,
    rowSpacing: 2.25,
    riserStep: 0.38,
    defaultSeatWidth: 1.1,
    defaultSeatDepth: 1.2,
    defaultGap: 0.12,
    defaultAisleGap: 1.4,
    povHeightBase: 1.16,
    screenZ,
  });

  return {
    id: 'velvet-suite-2',
    name: 'Luxe Suite 2 · Couple Cabins',
    shortLabel: 'Suite 2',
    layoutType: 'luxury_recliner',
    layoutLabel: 'Couple Recliner Pods',
    format: 'Laser 4K HDR',
    soundSystem: 'Dolby Atmos',
    description: 'Private twin-seat recliner cabins separated by wide walkways and ambient violet floor runners.',
    times: ['12:15 PM', '03:30 PM', '06:45 PM', '10:00 PM'],
    pricing,
    dimensions: { width: 13.8, depth: 18.8, wallHeight: 6.8, riserStep: 0.38, frontOffset: 5.4 },
    screen: { width: 10.6, height: 4.5, curvature: 0.12, z: screenZ, y: 2.8, frameColor: '#f02aa6', glowColor: '#c084fc' },
    accent: { primary: '#f02aa6', secondary: '#c084fc', wallTint: '#210e2b', floorTint: '#11071a', ledColor: '#f02aa6' },
    camera: {
      overview: { position: [-8.8, 6.8, 12.6], target: [0, 1.4, 0.2], fov: 46 },
      front: { position: [0, 2.1, -3.4], target: [0, 1.3, 5.5] },
    },
    seats,
    totalSeats: seats.length,
    rowCount: rows.length,
  };
}

function makeImaxGiantCurved(pricing: PricingConfig): AuditoriumScreenDef {
  const rows: RowBlueprint[] = [
    { count: 10, tier: 'Silver', category: 'standard', aislesAfter: [5], curveFactor: 0.9 },
    { count: 12, tier: 'Silver', category: 'standard', aislesAfter: [3, 9], curveFactor: 1.05 },
    { count: 12, tier: 'Silver', category: 'standard', aislesAfter: [3, 9], curveFactor: 1.15 },
    { count: 14, tier: 'Gold', category: 'premium', aislesAfter: [3, 11], curveFactor: 1.3 },
    { count: 14, tier: 'Gold', category: 'premium', aislesAfter: [3, 11], curveFactor: 1.4 },
    { count: 14, tier: 'Gold', category: 'premium', aislesAfter: [3, 11], curveFactor: 1.45 },
    { count: 12, tier: 'Recliner', category: 'recliner', aislesAfter: [3, 9], seatWidth: 0.92, seatDepth: 1.1, gap: 0.22, curveFactor: 1.2 },
    { count: 10, tier: 'Recliner', category: 'recliner', aislesAfter: [2, 8], seatWidth: 0.98, seatDepth: 1.15, gap: 0.24, curveFactor: 1.05 },
  ];
  const screenZ = -10.2;
  const seats = buildRowsFromBlueprint(rows, pricing, {
    startZ: -3.2,
    rowSpacing: 1.56,
    riserStep: 0.56,
    defaultSeatWidth: 0.78,
    defaultSeatDepth: 0.76,
    defaultGap: 0.16,
    defaultAisleGap: 1.15,
    povHeightBase: 1.22,
    screenZ,
  });

  return {
    id: 'titan-imax-1',
    name: 'IMAX Screen 1 · Mega Curved Dome',
    shortLabel: 'IMAX 1',
    layoutType: 'imax_mega',
    layoutLabel: 'Giant Curved IMAX',
    format: 'IMAX with Laser 1.90:1',
    soundSystem: 'IMAX 12-Channel Precision',
    description: 'Colossal steep-raked stadium hall with a floor-to-ceiling curved screen wrapping around every seat.',
    times: ['09:45 AM', '12:55 PM', '04:10 PM', '07:15 PM', '10:25 PM'],
    pricing,
    dimensions: { width: 21.8, depth: 24.5, wallHeight: 11.4, riserStep: 0.56, frontOffset: 7.0 },
    screen: { width: 18.6, height: 8.6, curvature: 0.34, z: screenZ, y: 4.5, frameColor: '#f4c44e', glowColor: '#f02aa6' },
    accent: { primary: '#f4c44e', secondary: '#38bdf8', wallTint: '#111022', floorTint: '#080712', ledColor: '#f4c44e' },
    camera: {
      overview: { position: [12.4, 11.2, 16.5], target: [0, 2.8, -1.8], fov: 50 },
      front: { position: [0, 3.0, -5.0], target: [0, 2.8, 6.2] },
    },
    seats,
    totalSeats: seats.length,
    rowCount: rows.length,
  };
}

function makeImaxLaserWide(pricing: PricingConfig): AuditoriumScreenDef {
  const rows: RowBlueprint[] = [
    { count: 10, tier: 'Silver', category: 'standard', aislesAfter: [5], curveFactor: 0.7 },
    { count: 10, tier: 'Silver', category: 'standard', aislesAfter: [5], curveFactor: 0.8 },
    { count: 12, tier: 'Gold', category: 'premium', aislesAfter: [3, 9], curveFactor: 1.0 },
    { count: 12, tier: 'Gold', category: 'premium', aislesAfter: [3, 9], curveFactor: 1.05 },
    { count: 12, tier: 'Gold', category: 'premium', aislesAfter: [3, 9], curveFactor: 1.1 },
    { count: 10, tier: 'Recliner', category: 'recliner', aislesAfter: [2, 8], seatWidth: 0.94, seatDepth: 1.08, gap: 0.22, curveFactor: 0.95 },
    { count: 10, tier: 'Recliner', category: 'recliner', aislesAfter: [2, 8], seatWidth: 0.94, seatDepth: 1.08, gap: 0.22, curveFactor: 0.95 },
  ];
  const screenZ = -9.0;
  const seats = buildRowsFromBlueprint(rows, pricing, {
    startZ: -2.8,
    rowSpacing: 1.54,
    riserStep: 0.48,
    defaultSeatWidth: 0.76,
    defaultSeatDepth: 0.76,
    defaultGap: 0.16,
    defaultAisleGap: 1.1,
    povHeightBase: 1.18,
    screenZ,
  });

  return {
    id: 'titan-laser-2',
    name: 'Screen 2 · Ultra-Wide Laser 4K',
    shortLabel: 'Laser 2',
    layoutType: 'imax_mega',
    layoutLabel: 'Wide Curved Stadium',
    format: '4K Dual Laser',
    soundSystem: 'Dolby Atmos',
    description: 'Deeply curved wide-format auditorium engineered for dramatic side-angle depth and crisp brightness.',
    times: ['10:40 AM', '01:50 PM', '05:00 PM', '08:15 PM'],
    pricing,
    dimensions: { width: 18.6, depth: 21.8, wallHeight: 9.8, riserStep: 0.48, frontOffset: 6.2 },
    screen: { width: 15.6, height: 6.8, curvature: 0.28, z: screenZ, y: 3.7, frameColor: '#38bdf8', glowColor: '#f4c44e' },
    accent: { primary: '#38bdf8', secondary: '#f4c44e', wallTint: '#111326', floorTint: '#080914', ledColor: '#38bdf8' },
    camera: {
      overview: { position: [-11.5, 9.6, 14.8], target: [0, 2.2, -1.2], fov: 49 },
      front: { position: [0, 2.6, -4.4], target: [0, 2.0, 5.8] },
    },
    seats,
    totalSeats: seats.length,
    rowCount: rows.length,
  };
}

function makeAmphitheatreHallA(pricing: PricingConfig): AuditoriumScreenDef {
  // Dramatic fan-shape widening backward + elevated VIP balcony recliner rows!
  const rows: RowBlueprint[] = [
    { count: 6, tier: 'Silver', category: 'standard', aislesAfter: [3], curveFactor: 0.45 },
    { count: 8, tier: 'Silver', category: 'standard', aislesAfter: [4], curveFactor: 0.7 },
    { count: 8, tier: 'Gold', category: 'premium', aislesAfter: [2, 6], curveFactor: 0.85 },
    { count: 10, tier: 'Gold', category: 'premium', aislesAfter: [3, 7], curveFactor: 1.05 },
    { count: 12, tier: 'Gold', category: 'premium', aislesAfter: [3, 9], curveFactor: 1.25 },
    // Elevated balcony section (+1.6m vertical step + pushed back)
    {
      count: 8,
      tier: 'Recliner',
      category: 'recliner',
      aislesAfter: [4],
      seatWidth: 1.0,
      seatDepth: 1.15,
      gap: 0.28,
      aisleGap: 1.4,
      curveFactor: 0.9,
      balconyStep: 1.5,
      rowZ: 5.8,
    },
    {
      count: 8,
      tier: 'Recliner',
      category: 'recliner',
      aislesAfter: [4],
      seatWidth: 1.0,
      seatDepth: 1.15,
      gap: 0.28,
      aisleGap: 1.4,
      curveFactor: 0.9,
      balconyStep: 1.95,
      rowZ: 7.9,
    },
  ];
  const screenZ = -8.6;
  const seats = buildRowsFromBlueprint(rows, pricing, {
    startZ: -2.4,
    rowSpacing: 1.45,
    riserStep: 0.34,
    defaultSeatWidth: 0.76,
    defaultSeatDepth: 0.74,
    defaultGap: 0.16,
    defaultAisleGap: 1.15,
    povHeightBase: 1.16,
    screenZ,
  });

  return {
    id: 'obsidian-hall-a',
    name: 'Hall A · Premiere Amphitheatre',
    shortLabel: 'Hall A',
    layoutType: 'premium_amphitheatre',
    layoutLabel: 'Fan Amphitheatre + Balcony',
    format: 'RGB Laser 4K',
    soundSystem: 'DTS:X Spatial Audio',
    description: 'Signature fan-shaped auditorium with gold-ribbed acoustic walls and a floating VIP recliner balcony.',
    times: ['12:00 PM', '03:15 PM', '06:30 PM', '09:45 PM'],
    pricing,
    dimensions: { width: 17.8, depth: 22.0, wallHeight: 10.2, riserStep: 0.34, frontOffset: 6.2 },
    screen: { width: 13.8, height: 5.9, curvature: 0.2, z: screenZ, y: 3.35, frameColor: '#f02aa6', glowColor: '#f4c44e' },
    accent: { primary: '#f02aa6', secondary: '#f4c44e', wallTint: '#1b0d24', floorTint: '#0d0614', ledColor: '#f02aa6' },
    camera: {
      overview: { position: [11.0, 9.6, 15.6], target: [0, 2.3, 0.2], fov: 49 },
      front: { position: [0, 2.5, -4.0], target: [0, 2.1, 6.2] },
    },
    seats,
    totalSeats: seats.length,
    rowCount: rows.length,
    hasBalcony: true,
  };
}

function makeDirectorsClub(pricing: PricingConfig): AuditoriumScreenDef {
  const rows: RowBlueprint[] = [
    { count: 6, tier: 'Gold', category: 'premium', aislesAfter: [3], curveFactor: 0.4, seatWidth: 0.86, seatDepth: 0.86 },
    { count: 8, tier: 'Gold', category: 'premium', aislesAfter: [4], curveFactor: 0.6, seatWidth: 0.86, seatDepth: 0.86 },
    { count: 10, tier: 'Gold', category: 'premium', aislesAfter: [3, 7], curveFactor: 0.8, seatWidth: 0.86, seatDepth: 0.86 },
    {
      count: 6,
      tier: 'Recliner',
      category: 'recliner',
      aislesAfter: [3],
      seatWidth: 1.12,
      seatDepth: 1.2,
      gap: 0.36,
      aisleGap: 1.45,
      curveFactor: 0.6,
      balconyStep: 1.15,
      rowZ: 3.9,
    },
    {
      count: 6,
      tier: 'Recliner',
      category: 'recliner',
      aislesAfter: [3],
      seatWidth: 1.12,
      seatDepth: 1.2,
      gap: 0.36,
      aisleGap: 1.45,
      curveFactor: 0.6,
      balconyStep: 1.55,
      rowZ: 6.1,
    },
  ];
  const screenZ = -7.6;
  const seats = buildRowsFromBlueprint(rows, pricing, {
    startZ: -2.0,
    rowSpacing: 1.55,
    riserStep: 0.36,
    defaultSeatWidth: 0.86,
    defaultSeatDepth: 0.86,
    defaultGap: 0.2,
    defaultAisleGap: 1.25,
    povHeightBase: 1.18,
    screenZ,
  });

  return {
    id: 'obsidian-club-b',
    name: "Hall B · Director's Club",
    shortLabel: 'Club B',
    layoutType: 'premium_amphitheatre',
    layoutLabel: 'Boutique Fan + Skybox',
    format: '4K Dolby Vision',
    soundSystem: 'Dolby Atmos Reference',
    description: 'Curated 36-seat screening room tuned for filmmakers with raised skybox recliners overlooking the curve.',
    times: ['01:15 PM', '04:30 PM', '07:45 PM', '10:55 PM'],
    pricing,
    dimensions: { width: 15.2, depth: 18.6, wallHeight: 8.6, riserStep: 0.36, frontOffset: 5.6 },
    screen: { width: 11.8, height: 5.0, curvature: 0.22, z: screenZ, y: 2.95, frameColor: '#f4c44e', glowColor: '#c084fc' },
    accent: { primary: '#f4c44e', secondary: '#f02aa6', wallTint: '#1a0e22', floorTint: '#0c0612', ledColor: '#f4c44e' },
    camera: {
      overview: { position: [-9.8, 8.2, 13.4], target: [0, 2.0, 0.2], fov: 47 },
      front: { position: [0, 2.3, -3.5], target: [0, 1.8, 5.4] },
    },
    seats,
    totalSeats: seats.length,
    rowCount: rows.length,
    hasBalcony: true,
  };
}

interface TheatreTemplate {
  templateId: string;
  name: string;
  area: string;
  address: string;
  rating: number;
  info: string;
  amenities: string[];
  buildScreens: () => AuditoriumScreenDef[];
}

const THEATRE_TEMPLATES: TheatreTemplate[] = [
  {
    templateId: 't1',
    name: 'Lumiere Grand Multiplex',
    area: 'Central District',
    address: 'Plot 14, Cinema Boulevard, Central District',
    rating: 4.5,
    info: 'Classic multi-screen rectangular auditoriums built for crystal-clear everyday moviegoing with Dolby 7.1 and Atmos.',
    amenities: ['M-Ticket', 'Dolby Atmos', 'Food Court', 'Valet Parking'],
    buildScreens: () => [
      makeStandardRectClassic({ Silver: 170, Gold: 250, Recliner: 420, convenienceFeePerSeat: 30, gstRate: 0.18 }),
      makeStandardRectWide({ Silver: 190, Gold: 270, Recliner: 440, convenienceFeePerSeat: 30, gstRate: 0.18 }),
    ],
  },
  {
    templateId: 't2',
    name: 'Velvet Luxe Recliner Lounge',
    area: 'Westgate Avenue',
    address: 'Level 4, Westgate Promenade, Westgate Avenue',
    rating: 4.9,
    info: 'Ultra-luxury boutique lounge featuring all-recliner suites, couple cabins, personal side tables, and plush violet ambiance.',
    amenities: ['All Recliners', 'Gourmet Dining', 'Couple Cabins', 'Lounge Access'],
    buildScreens: () => [
      makeLuxuryReclinerPods({ Silver: 320, Gold: 390, Recliner: 560, convenienceFeePerSeat: 35, gstRate: 0.18 }),
      makeLuxuryCoupleCabins({ Silver: 340, Gold: 420, Recliner: 620, convenienceFeePerSeat: 35, gstRate: 0.18 }),
    ],
  },
  {
    templateId: 't3',
    name: 'Titan IMAX Dome',
    area: 'Heritage Quarter',
    address: 'Titan Square, Heritage Quarter',
    rating: 4.8,
    info: 'Flagship large-format multiplex anchored by a towering curved IMAX screen and steep stadium sightlines.',
    amenities: ['IMAX Laser', '12-Ch Audio', 'Wide Stadium', 'Wheelchair Friendly'],
    buildScreens: () => [
      makeImaxGiantCurved({ Silver: 240, Gold: 360, Recliner: 540, convenienceFeePerSeat: 35, gstRate: 0.18 }),
      makeImaxLaserWide({ Silver: 220, Gold: 330, Recliner: 490, convenienceFeePerSeat: 30, gstRate: 0.18 }),
    ],
  },
  {
    templateId: 't4',
    name: 'Obsidian Premiere Amphitheatre',
    area: 'Lakeside Boulevard',
    address: 'Pier 9, Lakeside Boulevard',
    rating: 4.7,
    info: 'Architectural fan-shaped amphitheatre halls with elevated VIP skybox recliner balconies and sculpted acoustic walls.',
    amenities: ['VIP Balcony', 'DTS:X / Atmos', '3D Laser', 'Reserved Entry'],
    buildScreens: () => [
      makeAmphitheatreHallA({ Silver: 210, Gold: 320, Recliner: 520, convenienceFeePerSeat: 30, gstRate: 0.18 }),
      makeDirectorsClub({ Silver: 280, Gold: 350, Recliner: 550, convenienceFeePerSeat: 35, gstRate: 0.18 }),
    ],
  },
];

export function getTheatresForCity(city: string): TheatreCatalogItem[] {
  const safeCity = CITIES.includes(city) ? city : CITIES[0];
  const slug = safeCity.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const shortCity = safeCity === 'Delhi NCR' ? 'NCR' : safeCity;

  return THEATRE_TEMPLATES.map((tpl) => {
    const screens = tpl.buildScreens();
    const minPrice = Math.min(
      ...screens.flatMap((s) => s.seats.map((seat) => seat.price))
    );
    const formats = Array.from(new Set(screens.map((s) => s.format)));
    return {
      id: `${slug}-${tpl.templateId}`,
      templateId: tpl.templateId,
      name: `${tpl.name} · ${shortCity}`,
      city: safeCity,
      area: tpl.area,
      address: `${tpl.address}, ${safeCity}`,
      rating: tpl.rating,
      info: tpl.info,
      amenities: tpl.amenities,
      formats,
      availableLanguages: ['Telugu', 'Hindi', 'English', 'Tamil'],
      startingPrice: minPrice,
      screens,
    };
  });
}

export function findTheatreAndScreen(
  city: string,
  theatreId: string,
  screenId?: string
): { theatre: TheatreCatalogItem; screen: AuditoriumScreenDef } | null {
  const theatres = getTheatresForCity(city);
  const theatre = theatres.find((t) => t.id === theatreId);
  if (!theatre) return null;
  const screen =
    (screenId ? theatre.screens.find((s) => s.id === screenId) : null) ||
    theatre.screens[0];
  if (!screen) return null;
  return { theatre, screen };
}

export function findScreenByIdGlobal(
  theatreId: string,
  screenId: string
): { theatre: TheatreCatalogItem; screen: AuditoriumScreenDef } | null {
  for (const city of CITIES) {
    const theatres = getTheatresForCity(city);
    const theatre = theatres.find((t) => t.id === theatreId);
    if (theatre) {
      const screen = theatre.screens.find((s) => s.id === screenId);
      if (screen) return { theatre, screen };
    }
  }
  return null;
}

export function getScreenSeatMap(screen: AuditoriumScreenDef): Map<string, SeatLayoutItem> {
  const map = new Map<string, SeatLayoutItem>();
  for (const s of screen.seats) {
    map.set(s.id, s);
  }
  return map;
}

export function groupSeatsByRow(screen: AuditoriumScreenDef): {
  row: string;
  rowIndex: number;
  tier: SeatTier;
  category: SeatCategory;
  price: number;
  isBalcony: boolean;
  seats: SeatLayoutItem[];
}[] {
  const groups = new Map<number, SeatLayoutItem[]>();
  for (const seat of screen.seats) {
    const list = groups.get(seat.rowIndex) || [];
    list.push(seat);
    groups.set(seat.rowIndex, list);
  }
  return Array.from(groups.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([rowIndex, list]) => {
      list.sort((a, b) => a.number - b.number);
      const first = list[0];
      const expectedY = rowIndex * screen.dimensions.riserStep;
      return {
        row: first.row,
        rowIndex,
        tier: first.tier,
        category: first.category,
        price: first.price,
        isBalcony: Boolean(screen.hasBalcony && first.y - expectedY > 0.7),
        seats: list,
      };
    });
}
