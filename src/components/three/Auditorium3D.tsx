import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  ChevronDown,
  ChevronUp,
  Eye,
  Grid,
  LayoutGrid,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatInr } from '../../lib/api';
import { groupSeatsByRow, type AuditoriumScreenDef, type SeatLayoutItem } from '../../../shared/auditoriums';

export type AuditoriumCameraMode = 'overview' | 'pov';

interface Auditorium3DProps {
  screen: AuditoriumScreenDef;
  theatreName: string;
  movieTitle: string;
  languageLabel: string;
  showtimeLabel: string;
  bookedSeats: string[];
  selectedSeats: string[];
  povSeatId: string | null;
  cameraMode: AuditoriumCameraMode;
  onCameraModeChange: (mode: AuditoriumCameraMode) => void;
  onRequestPov: () => void;
  onToggleSeat: (seatId: string) => void;
  onSwitchTo2D: () => void;
  onWebglFallback?: () => void;
}

// Reusable module-scope math temporaries (zero GC in render loop)
const _targetPos = new THREE.Vector3();
const _targetLook = new THREE.Vector3();
const _pointer = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function drawScreenTextureCanvas(
  canvas: HTMLCanvasElement,
  info: {
    movieTitle: string;
    languageLabel: string;
    theatreName: string;
    screenName: string;
    format: string;
    showtimeLabel: string;
    primary: string;
    secondary: string;
    selectedCount: number;
    povSeatLabel: string | null;
  }
): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;

  const grad = ctx.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#0f0620');
  grad.addColorStop(0.5, '#260b3d');
  grad.addColorStop(1, '#0b0a1f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Cinematic projector lens glows
  const r1 = ctx.createRadialGradient(w * 0.28, h * 0.36, 20, w * 0.28, h * 0.36, w * 0.42);
  r1.addColorStop(0, 'rgba(240, 42, 166, 0.38)');
  r1.addColorStop(1, 'rgba(240, 42, 166, 0)');
  ctx.fillStyle = r1;
  ctx.fillRect(0, 0, w, h);

  const r2 = ctx.createRadialGradient(w * 0.72, h * 0.62, 20, w * 0.72, h * 0.62, w * 0.42);
  r2.addColorStop(0, 'rgba(56, 189, 248, 0.30)');
  r2.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = r2;
  ctx.fillRect(0, 0, w, h);

  const r3 = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, w * 0.36);
  r3.addColorStop(0, 'rgba(244, 196, 78, 0.24)');
  r3.addColorStop(1, 'rgba(244, 196, 78, 0)');
  ctx.fillStyle = r3;
  ctx.fillRect(0, 0, w, h);

  // Subtle scanlines
  ctx.fillStyle = 'rgba(255,255,255,0.03)';
  for (let y = 0; y < h; y += 6) {
    ctx.fillRect(0, y, w, 1);
  }

  // Framing border
  ctx.strokeStyle = info.secondary;
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = 5;
  ctx.strokeRect(20, 20, w - 40, h - 40);
  ctx.globalAlpha = 1;

  ctx.textAlign = 'center';
  ctx.fillStyle = '#f4c44e';
  ctx.font = '700 22px monospace';
  ctx.fillText(`${info.format.toUpperCase()}  ·  ${info.languageLabel.toUpperCase()}`, w / 2, h * 0.26);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 68px sans-serif';
  const cleanTitle = info.movieTitle.length > 26 ? `${info.movieTitle.slice(0, 25)}…` : info.movieTitle;
  ctx.fillText(cleanTitle.toUpperCase(), w / 2, h * 0.52);

  ctx.fillStyle = '#e5dcf9';
  ctx.font = '500 25px sans-serif';
  ctx.fillText(`${info.theatreName}  ·  ${info.screenName}`, w / 2, h * 0.67);

  ctx.fillStyle = info.povSeatLabel ? '#4ade80' : '#ff70cc';
  ctx.font = '700 22px monospace';
  ctx.fillText(
    info.povSeatLabel
      ? `AUDIENCE VIEW FROM SEAT ${info.povSeatLabel}`
      : info.selectedCount > 0
        ? `${info.selectedCount} SEAT${info.selectedCount > 1 ? 'S' : ''} SELECTED  ·  ${info.showtimeLabel}`
        : `SELECT YOUR SEATS  ·  ${info.showtimeLabel}`,
    w / 2,
    h * 0.80
  );
}

function makeRowLabelSprite(text: string, accentHex: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = 'rgba(11, 7, 22, 0.9)';
  ctx.strokeStyle = accentHex;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(64, 64, 48, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#f8f5ff';
  ctx.font = '800 58px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 64, 68);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(0.62, 0.62, 1);
  return sprite;
}

function buildCurvedScreenGeometry(
  width: number,
  height: number,
  curvature: number
): THREE.BufferGeometry {
  const segX = curvature > 0 ? 48 : 2;
  const geo = new THREE.PlaneGeometry(width, height, segX, 1);
  if (curvature > 0) {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const norm = x / (width / 2); // -1 .. 1
      // Outer edges bend toward +Z (wrapping softly around audience)
      const zOffset = curvature * width * 0.14 * norm * norm;
      pos.setZ(i, zOffset);
    }
    geo.computeVertexNormals();
  }
  return geo;
}

function buildBezelLine(
  width: number,
  y: number,
  curvature: number,
  color: string
): THREE.Mesh {
  const pts: THREE.Vector3[] = [];
  const steps = curvature > 0 ? 40 : 4;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = -width / 2 + t * width;
    const norm = x / (width / 2);
    const z = curvature > 0 ? curvature * width * 0.14 * norm * norm + 0.04 : 0.04;
    pts.push(new THREE.Vector3(x, y, z));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const geo = new THREE.TubeGeometry(curve, steps, 0.055, 8, false);
  const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(color) });
  return new THREE.Mesh(geo, mat);
}

interface SeatVisualEntry {
  seat: SeatLayoutItem;
  group: THREE.Group;
  cushionMesh: THREE.Mesh;
  backMesh: THREE.Mesh;
  baseGlow: THREE.Mesh;
  haloRing: THREE.Mesh;
  footrestMesh?: THREE.Mesh;
  hitBox: THREE.Mesh;
  baseY: number;
}

export function Auditorium3D({
  screen,
  theatreName,
  movieTitle,
  languageLabel,
  showtimeLabel,
  bookedSeats,
  selectedSeats,
  povSeatId,
  cameraMode,
  onCameraModeChange,
  onRequestPov,
  onToggleSeat,
  onSwitchTo2D,
  onWebglFallback,
}: Auditorium3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [dockOpen, setDockOpen] = useState(true);
  const [hoveredSeat, setHoveredSeat] = useState<SeatLayoutItem | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  const bookedSet = useMemo(() => new Set(bookedSeats), [bookedSeats]);
  const selectedSet = useMemo(() => new Set(selectedSeats), [selectedSeats]);

  // Mutable refs so React state updates never tear down WebGL canvas
  const callbacksRef = useRef({
    onToggleSeat,
    onWebglFallback,
    onCameraModeChange,
  });
  callbacksRef.current = { onToggleSeat, onWebglFallback, onCameraModeChange };

  const liveStateRef = useRef({
    bookedSet,
    selectedSet,
    hoveredId: null as string | null,
    povSeatId,
    cameraMode,
    movieTitle,
    languageLabel,
    theatreName,
    showtimeLabel,
  });
  liveStateRef.current = {
    bookedSet,
    selectedSet,
    hoveredId: hoveredSeat?.id || null,
    povSeatId,
    cameraMode,
    movieTitle,
    languageLabel,
    theatreName,
    showtimeLabel,
  };

  // Control hooks wired from Three.js effect
  const sceneActionsRef = useRef<{
    applySeatStates: () => void;
    updateScreenTexture: () => void;
    transitionToMode: (mode: AuditoriumCameraMode, seatId?: string | null) => void;
    resetCamera: () => void;
    zoomBy: (factor: number) => void;
  } | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglFailed(true);
      callbacksRef.current.onWebglFallback?.();
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x07050c, 1);

    const width = Math.max(container.clientWidth, 320);
    const height = Math.max(container.clientHeight, 320);
    renderer.setSize(width, height);
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07050c);
    scene.fog = new THREE.FogExp2(0x07050c, 0.02);

    // Studio PBR reflection environment on every device
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const overviewFov = screen.camera.overview.fov ?? 48;
    const camera = new THREE.PerspectiveCamera(overviewFov, width / height, 0.1, 100);
    camera.position.set(...screen.camera.overview.position);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...screen.camera.overview.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.enableRotate = true;
    controls.enableZoom = true;
    controls.enablePan = true;
    controls.minDistance = 0.8;
    controls.maxDistance = Math.max(screen.dimensions.depth * 1.45, 26);
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.minPolarAngle = 0.18;
    controls.update();

    // Balanced warm/cool lighting rig
    const hemi = new THREE.HemisphereLight(0xcab6ff, 0x160a24, 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffe7c2, 1.35);
    keyLight.position.set(screen.dimensions.width * 0.45, screen.dimensions.wallHeight + 5, 10);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 50;
    const shadowBound = Math.max(screen.dimensions.width, screen.dimensions.depth) * 0.72;
    keyLight.shadow.camera.left = -shadowBound;
    keyLight.shadow.camera.right = shadowBound;
    keyLight.shadow.camera.top = shadowBound;
    keyLight.shadow.camera.bottom = -shadowBound;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x9b5de5, 0.75);
    rimLight.position.set(-screen.dimensions.width * 0.6, screen.dimensions.wallHeight, -8);
    scene.add(rimLight);

    const screenBounce = new THREE.PointLight(
      new THREE.Color(screen.screen.glowColor),
      4.5,
      screen.dimensions.depth * 1.35,
      1.4
    );
    screenBounce.position.set(0, screen.screen.y, screen.screen.z + 2.6);
    scene.add(screenBounce);

    const accentPoint = new THREE.PointLight(
      new THREE.Color(screen.accent.primary),
      2.4,
      screen.dimensions.width * 1.5,
      1.5
    );
    accentPoint.position.set(0, screen.dimensions.wallHeight - 0.8, 3.0);
    scene.add(accentPoint);

    // Track disposable resources
    const disposables: { dispose: () => void }[] = [envTex];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    // Architectural Shell (tailored per screen's exact dimensions)
    const hallW = screen.dimensions.width;
    const hallD = screen.dimensions.depth;
    const hallH = screen.dimensions.wallHeight;
    const shellCenterZ = screen.screen.z + hallD / 2 - 1.2;

    const floorMat = track(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(screen.accent.floorTint),
        roughness: 0.78,
        metalness: 0.14,
      })
    );
    const wallMat = track(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(screen.accent.wallTint),
        roughness: 0.88,
        metalness: 0.08,
      })
    );
    const ribMat = track(
      new THREE.MeshStandardMaterial({
        color: new THREE.Color(screen.accent.wallTint).offsetHSL(0, 0.08, 0.06),
        roughness: 0.45,
        metalness: 0.42,
      })
    );
    const ledMat = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(screen.accent.ledColor),
      })
    );
    const goldMetalMat = track(
      new THREE.MeshStandardMaterial({
        color: 0xf4c44e,
        roughness: 0.25,
        metalness: 0.9,
      })
    );

    // Base floor slab
    const baseFloor = new THREE.Mesh(track(new THREE.BoxGeometry(hallW, 0.2, hallD)), floorMat);
    baseFloor.position.set(0, -0.22, shellCenterZ);
    baseFloor.receiveShadow = true;
    scene.add(baseFloor);

    // Back wall (behind screen)
    const screenWall = new THREE.Mesh(track(new THREE.BoxGeometry(hallW, hallH, 0.25)), wallMat);
    screenWall.position.set(0, hallH / 2 - 0.2, screen.screen.z - 0.9);
    scene.add(screenWall);

    // Side acoustic walls + glowing vertical ribs unique per layoutType
    const sideWallGeo = track(new THREE.BoxGeometry(0.24, hallH, hallD));
    const leftWall = new THREE.Mesh(sideWallGeo, wallMat);
    leftWall.position.set(-hallW / 2, hallH / 2 - 0.2, shellCenterZ);
    scene.add(leftWall);

    const rightWall = new THREE.Mesh(sideWallGeo, wallMat);
    rightWall.position.set(hallW / 2, hallH / 2 - 0.2, shellCenterZ);
    scene.add(rightWall);

    const ribCount = screen.layoutType === 'imax_mega' ? 8 : screen.layoutType === 'luxury_recliner' ? 5 : 6;
    const ribGeo = track(new THREE.BoxGeometry(0.22, hallH * 0.84, 0.28));
    const sconceGeo = track(new THREE.BoxGeometry(0.06, hallH * 0.62, 0.08));
    for (let i = 0; i < ribCount; i += 1) {
      const z = screen.screen.z + 2.2 + (i / Math.max(1, ribCount - 1)) * (hallD - 4.4);
      [-1, 1].forEach((side) => {
        const rib = new THREE.Mesh(ribGeo, ribMat);
        rib.position.set(side * (hallW / 2 - 0.16), hallH * 0.42, z);
        scene.add(rib);

        const sconce = new THREE.Mesh(sconceGeo, ledMat);
        sconce.position.set(side * (hallW / 2 - 0.28), hallH * 0.42, z + 0.04);
        scene.add(sconce);
      });
    }

    // Subtle ceiling edge rails for framing (open top so Overview camera can inspect clearly)
    const ceilingBeamGeo = track(new THREE.BoxGeometry(hallW, 0.18, 0.28));
    const frontBeam = new THREE.Mesh(ceilingBeamGeo, ribMat);
    frontBeam.position.set(0, hallH - 0.25, screen.screen.z - 0.8);
    scene.add(frontBeam);

    // Cinema Screen Group (flat or concave curved depending on theatre!)
    const screenGroup = new THREE.Group();
    screenGroup.position.set(0, screen.screen.y, screen.screen.z);
    scene.add(screenGroup);

    const screenCanvas = document.createElement('canvas');
    screenCanvas.width = 1024;
    screenCanvas.height = 512;
    const screenTex = track(new THREE.CanvasTexture(screenCanvas));
    screenTex.colorSpace = THREE.SRGBColorSpace;
    screenTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    const screenGeo = track(
      buildCurvedScreenGeometry(screen.screen.width, screen.screen.height, screen.screen.curvature)
    );
    const screenMat = track(
      new THREE.MeshBasicMaterial({
        map: screenTex,
        side: THREE.DoubleSide,
      })
    );
    const screenMesh = new THREE.Mesh(screenGeo, screenMat);
    screenGroup.add(screenMesh);

    const topBezel = buildBezelLine(
      screen.screen.width + 0.25,
      screen.screen.height / 2 + 0.05,
      screen.screen.curvature,
      screen.screen.frameColor
    );
    track(topBezel.geometry);
    track(topBezel.material as THREE.Material);
    screenGroup.add(topBezel);

    const botBezel = buildBezelLine(
      screen.screen.width + 0.25,
      -screen.screen.height / 2 - 0.05,
      screen.screen.curvature,
      screen.screen.glowColor
    );
    track(botBezel.geometry);
    track(botBezel.material as THREE.Material);
    screenGroup.add(botBezel);

    // Glowing apron beneath screen
    const apronMat = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(screen.screen.glowColor),
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      })
    );
    const apron = new THREE.Mesh(
      track(new THREE.PlaneGeometry(screen.screen.width * 1.05, 3.2)),
      apronMat
    );
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(0, -0.1, screen.screen.z + 1.8);
    scene.add(apron);

    // Holographic overhead projector beam shooting toward screen
    const beamMat = track(
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(screen.accent.secondary),
        transparent: true,
        opacity: 0.045,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      })
    );
    const beamLen = Math.abs(screen.dimensions.depth * 0.65);
    const beamGeo = track(new THREE.ConeGeometry(screen.screen.width * 0.36, beamLen, 24, 1, true));
    beamGeo.rotateX(-Math.PI / 2);
    const beamMesh = new THREE.Mesh(beamGeo, beamMat);
    beamMesh.position.set(0, hallH * 0.68, screen.screen.z + beamLen * 0.5);
    beamMesh.lookAt(0, screen.screen.y, screen.screen.z);
    scene.add(beamMesh);

    // Stepped Risers & Balcony per Actual Row Layout
    const groupedRows = groupSeatsByRow(screen);
    groupedRows.forEach((rowObj) => {
      const xs = rowObj.seats.map((s) => s.x);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const rowZ = rowObj.seats.reduce((s, item) => s + item.z, 0) / rowObj.seats.length;
      const rowY = rowObj.seats[0].y;
      const stepWidth = Math.min(hallW - 0.6, Math.max(maxX - minX + 2.4, hallW * 0.68));
      const stepDepth = rowObj.category === 'recliner' ? 2.15 : 1.5;
      const slabHeight = Math.max(0.18, rowY + 0.14);

      const riserMesh = new THREE.Mesh(
        track(new THREE.BoxGeometry(stepWidth, slabHeight, stepDepth)),
        floorMat
      );
      riserMesh.position.set(0, rowY - slabHeight / 2, rowZ);
      riserMesh.receiveShadow = true;
      scene.add(riserMesh);

      // Glowing neon step-edge strip
      const strip = new THREE.Mesh(
        track(new THREE.BoxGeometry(stepWidth, 0.035, 0.04)),
        rowObj.isBalcony ? goldMetalMat : ledMat
      );
      strip.position.set(0, rowY - 0.02, rowZ - stepDepth / 2 + 0.02);
      scene.add(strip);

      // Elevated balcony balustrade railing on first balcony row
      if (rowObj.isBalcony && rowObj.rowIndex === groupedRows.find((r) => r.isBalcony)?.rowIndex) {
        const railY = rowY + 0.65;
        const railZ = rowZ - stepDepth / 2 + 0.06;
        const railBar = new THREE.Mesh(
          track(new THREE.BoxGeometry(stepWidth, 0.07, 0.07)),
          goldMetalMat
        );
        railBar.position.set(0, railY, railZ);
        scene.add(railBar);

        const glassMat = track(
          new THREE.MeshPhysicalMaterial({
            color: 0xf4c44e,
            transparent: true,
            opacity: 0.18,
            roughness: 0.1,
            metalness: 0.2,
            depthWrite: false,
          })
        );
        const glassPanel = new THREE.Mesh(
          track(new THREE.BoxGeometry(stepWidth - 0.2, 0.6, 0.03)),
          glassMat
        );
        glassPanel.position.set(0, rowY + 0.32, railZ);
        scene.add(glassPanel);
      }

      // Row end signpost sprites (left and right sides)
      const leftSprite = makeRowLabelSprite(rowObj.row, screen.accent.primary);
      leftSprite.position.set(minX - 1.1, rowY + 0.8, rowZ);
      scene.add(leftSprite);
      track(leftSprite.material.map as THREE.Texture);
      track(leftSprite.material);

      const rightSprite = makeRowLabelSprite(rowObj.row, screen.accent.primary);
      rightSprite.position.set(maxX + 1.1, rowY + 0.8, rowZ);
      scene.add(rightSprite);
      track(rightSprite.material.map as THREE.Texture);
      track(rightSprite.material);
    });

    // Shared Seat State Materials (Exact requested colors!)
    const matAvailableBlue = track(
      new THREE.MeshStandardMaterial({
        color: 0x1d4ed8,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.32,
        roughness: 0.42,
        metalness: 0.22,
      })
    );
    const matPremiumGold = track(
      new THREE.MeshStandardMaterial({
        color: 0xd4a017,
        emissive: 0xf4c44e,
        emissiveIntensity: 0.28,
        roughness: 0.32,
        metalness: 0.58,
      })
    );
    const matReclinerPurple = track(
      new THREE.MeshStandardMaterial({
        color: 0x7e22ce,
        emissive: 0xc084fc,
        emissiveIntensity: 0.34,
        roughness: 0.38,
        metalness: 0.32,
      })
    );
    const matSelectedGreen = track(
      new THREE.MeshStandardMaterial({
        color: 0x16a34a,
        emissive: 0x22c55e,
        emissiveIntensity: 0.72,
        roughness: 0.3,
        metalness: 0.25,
      })
    );
    const matBookedRed = track(
      new THREE.MeshStandardMaterial({
        color: 0x6b1d24,
        emissive: 0xef4444,
        emissiveIntensity: 0.16,
        roughness: 0.78,
        metalness: 0.08,
      })
    );
    const matArmrest = track(
      new THREE.MeshStandardMaterial({
        color: 0x1a1326,
        roughness: 0.36,
        metalness: 0.65,
      })
    );
    const glowAvail = track(new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
    const glowGold = track(new THREE.MeshBasicMaterial({ color: 0xf4c44e }));
    const glowPurple = track(new THREE.MeshBasicMaterial({ color: 0xc084fc }));
    const glowGreen = track(new THREE.MeshBasicMaterial({ color: 0x4ade80 }));
    const glowRed = track(new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.45 }));
    const haloMat = track(
      new THREE.MeshBasicMaterial({
        color: 0x4ade80,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
      })
    );
    const hitBoxMat = track(
      new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
      })
    );

    const haloGeo = track(new THREE.RingGeometry(0.16, 0.24, 24));
    const seatEntries: SeatVisualEntry[] = [];
    const hitBoxes: THREE.Mesh[] = [];
    const seatById = new Map<string, SeatVisualEntry>();

    screen.seats.forEach((seat) => {
      const group = new THREE.Group();
      group.position.set(seat.x, seat.y, seat.z);
      group.rotation.y = seat.rotY;
      scene.add(group);

      const isRecliner = seat.category === 'recliner';
      const isPremium = seat.category === 'premium';
      const sw = seat.width;
      const sd = seat.depth;

      // 1. Pedestal base
      const pedestal = new THREE.Mesh(
        track(new THREE.BoxGeometry(sw * 0.62, 0.22, sd * 0.56)),
        matArmrest
      );
      pedestal.position.set(0, 0.11, 0);
      pedestal.castShadow = !isSoftwareGl;
      group.add(pedestal);

      // 2. Holographic glowing base rim
      const baseGlow = new THREE.Mesh(
        track(new THREE.BoxGeometry(sw * 0.88, 0.035, sd * 0.84)),
        glowAvail
      );
      baseGlow.position.set(0, 0.02, 0);
      group.add(baseGlow);

      // 3. Seat cushion
      const cushionMesh = new THREE.Mesh(
        track(new THREE.BoxGeometry(sw * 0.84, isRecliner ? 0.22 : 0.16, sd * (isRecliner ? 0.62 : 0.68))),
        matAvailableBlue
      );
      cushionMesh.position.set(0, isRecliner ? 0.34 : 0.3, isRecliner ? -0.05 : -0.04);
      cushionMesh.castShadow = !isSoftwareGl;
      cushionMesh.receiveShadow = true;
      group.add(cushionMesh);

      // 4. Reclined contoured backrest
      const backH = isRecliner ? 0.78 : isPremium ? 0.68 : 0.56;
      const backMesh = new THREE.Mesh(
        track(new THREE.BoxGeometry(sw * 0.84, backH, isRecliner ? 0.22 : 0.14)),
        matAvailableBlue
      );
      backMesh.position.set(0, (isRecliner ? 0.34 : 0.3) + backH * 0.48, sd * 0.28);
      backMesh.rotation.x = isRecliner ? 0.34 : isPremium ? 0.18 : 0.1;
      backMesh.castShadow = !isSoftwareGl;
      group.add(backMesh);

      // 5. Gold crest trim on Premium / Luxury side tables on Recliner
      let footrestMesh: THREE.Mesh | undefined;
      if (isRecliner) {
        footrestMesh = new THREE.Mesh(
          track(new THREE.BoxGeometry(sw * 0.76, 0.13, sd * 0.42)),
          matReclinerPurple
        );
        footrestMesh.position.set(0, 0.24, -sd * 0.36);
        footrestMesh.rotation.x = -0.32;
        group.add(footrestMesh);
      } else if (isPremium) {
        const crest = new THREE.Mesh(
          track(new THREE.BoxGeometry(sw * 0.72, 0.06, 0.08)),
          goldMetalMat
        );
        crest.position.set(0, 0.3 + backH - 0.03, sd * 0.28 + 0.03);
        group.add(crest);
      }

      // 6. Twin armrests
      const armGeo = track(new THREE.BoxGeometry(isRecliner ? 0.16 : 0.1, 0.22, sd * 0.62));
      [-1, 1].forEach((side) => {
        const arm = new THREE.Mesh(armGeo, matArmrest);
        arm.position.set(side * (sw * 0.46), 0.44, 0.02);
        group.add(arm);
      });

      // 7. Holographic selected indicator ring above headrest
      const haloRing = new THREE.Mesh(haloGeo, haloMat);
      haloRing.position.set(0, (isRecliner ? 0.34 : 0.3) + backH + 0.24, sd * 0.24);
      haloRing.rotation.x = Math.PI / 2;
      haloRing.visible = false;
      group.add(haloRing);

      // 8. Invisible simplified raycast hit box
      const hitBox = new THREE.Mesh(
        track(new THREE.BoxGeometry(sw * 1.02, 1.15, sd * 1.06)),
        hitBoxMat
      );
      hitBox.position.set(0, 0.56, 0);
      hitBox.userData = { seatId: seat.id };
      group.add(hitBox);
      hitBoxes.push(hitBox);

      const entry: SeatVisualEntry = {
        seat,
        group,
        cushionMesh,
        backMesh,
        baseGlow,
        haloRing,
        footrestMesh,
        hitBox,
        baseY: seat.y,
      };
      seatEntries.push(entry);
      seatById.set(seat.id, entry);
    });

    // Rendering / Coalesced Animation Loop
    let disposed = false;
    let frameId = 0;
    let animatingTransition = false;
    let targetFov = overviewFov;
    let renderBusy = false;
    let renderDirty = false;
    let lastTickMs = performance.now();

    const applySeatStates = () => {
      const { bookedSet: bk, selectedSet: sl, hoveredId } = liveStateRef.current;
      for (const entry of seatEntries) {
        const id = entry.seat.id;
        const isBooked = bk.has(id);
        const isSelected = sl.has(id);
        const isHovered = hoveredId === id && !isBooked;

        let seatMat = matAvailableBlue;
        let glow = glowAvail;
        if (isBooked) {
          seatMat = matBookedRed;
          glow = glowRed;
        } else if (isSelected) {
          seatMat = matSelectedGreen;
          glow = glowGreen;
        } else if (entry.seat.category === 'recliner') {
          seatMat = matReclinerPurple;
          glow = glowPurple;
        } else if (entry.seat.category === 'premium') {
          seatMat = matPremiumGold;
          glow = glowGold;
        }

        entry.cushionMesh.material = seatMat;
        entry.backMesh.material = seatMat;
        entry.baseGlow.material = glow;
        if (entry.footrestMesh) entry.footrestMesh.material = seatMat;

        entry.haloRing.visible = isSelected;
        entry.group.position.y = entry.baseY + (isSelected ? 0.1 : isHovered ? 0.05 : 0);
        const s = isHovered ? 1.06 : isSelected ? 1.03 : 1.0;
        entry.group.scale.set(s, s, s);
      }
      requestRender();
    };

    const updateScreenTexture = () => {
      const st = liveStateRef.current;
      drawScreenTextureCanvas(screenCanvas, {
        movieTitle: st.movieTitle,
        languageLabel: st.languageLabel,
        theatreName,
        screenName: screen.name,
        format: screen.format,
        showtimeLabel: st.showtimeLabel,
        primary: screen.accent.primary,
        secondary: screen.accent.secondary,
        selectedCount: st.selectedSet.size,
        povSeatLabel: st.cameraMode === 'pov' ? st.povSeatId : null,
      });
      screenTex.needsUpdate = true;
      requestRender();
    };

    const transitionToMode = (mode: AuditoriumCameraMode, seatId?: string | null) => {
      if (mode === 'pov' && seatId) {
        const entry = seatById.get(seatId);
        if (entry) {
          _targetPos.set(entry.seat.x, entry.seat.y + entry.seat.povHeight, entry.seat.z + 0.1);
          _targetLook.set(entry.seat.x * 0.1, screen.screen.y, screen.screen.z);
          targetFov = 62;
          animatingTransition = true;
          controls.minDistance = 0.25;
          requestRender();
          return;
        }
      }
      _targetPos.set(...screen.camera.overview.position);
      _targetLook.set(...screen.camera.overview.target);
      targetFov = overviewFov;
      controls.minDistance = 1.2;
      animatingTransition = true;
      requestRender();
    };

    const resetCamera = () => {
      callbacksRef.current.onCameraModeChange('overview');
      transitionToMode('overview', null);
    };

    const zoomBy = (factor: number) => {
      animatingTransition = false;
      const dir = new THREE.Vector3().subVectors(camera.position, controls.target);
      const nextLen = THREE.MathUtils.clamp(dir.length() * factor, controls.minDistance, controls.maxDistance);
      dir.setLength(nextLen);
      camera.position.copy(controls.target).add(dir);
      controls.update();
      requestRender();
    };

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      gl.flush();
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 6);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 6);
    }

    function requestRender() {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame((nowMs) => {
        renderDirty = false;
        const dt = Math.min(0.08, Math.max(0.008, (nowMs - lastTickMs) / 1000));
        lastTickMs = nowMs;

        if (animatingTransition) {
          if (isSoftwareGl) {
            camera.position.copy(_targetPos);
            controls.target.copy(_targetLook);
            camera.fov = targetFov;
            camera.updateProjectionMatrix();
            animatingTransition = false;
          } else {
            const k = 7.5;
            camera.position.x = THREE.MathUtils.damp(camera.position.x, _targetPos.x, k, dt);
            camera.position.y = THREE.MathUtils.damp(camera.position.y, _targetPos.y, k, dt);
            camera.position.z = THREE.MathUtils.damp(camera.position.z, _targetPos.z, k, dt);
            controls.target.x = THREE.MathUtils.damp(controls.target.x, _targetLook.x, k, dt);
            controls.target.y = THREE.MathUtils.damp(controls.target.y, _targetLook.y, k, dt);
            controls.target.z = THREE.MathUtils.damp(controls.target.z, _targetLook.z, k, dt);
            camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, k, dt);
            camera.updateProjectionMatrix();

            const distPos = camera.position.distanceTo(_targetPos);
            const distLook = controls.target.distanceTo(_targetLook);
            if (distPos < 0.04 && distLook < 0.04 && Math.abs(camera.fov - targetFov) < 0.1) {
              camera.position.copy(_targetPos);
              controls.target.copy(_targetLook);
              camera.fov = targetFov;
              camera.updateProjectionMatrix();
              animatingTransition = false;
            } else {
              renderDirty = true;
            }
          }
        }

        controls.update();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty || animatingTransition) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    // Cancel scripted camera fly-to if user drags/scrolls manually
    const onControlStart = () => {
      animatingTransition = false;
    };
    const onControlChange = () => {
      requestRender();
    };
    controls.addEventListener('start', onControlStart);
    controls.addEventListener('change', onControlChange);

    // Raycasted Mouse / Touch Seat Picking
    let downX = 0;
    let downY = 0;
    let lastHoverTs = 0;

    const pickSeatAtClient = (clientX: number, clientY: number): SeatLayoutItem | null => {
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      _raycaster.setFromCamera(_pointer, camera);
      const hits = _raycaster.intersectObjects(hitBoxes, false);
      if (hits.length === 0) return null;
      const seatId = String(hits[0].object.userData?.seatId || '');
      return seatById.get(seatId)?.seat || null;
    };

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const onPointerUp = (e: PointerEvent) => {
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (moved > 7) return; // User was rotating/panning camera
      const seat = pickSeatAtClient(e.clientX, e.clientY);
      if (seat && !liveStateRef.current.bookedSet.has(seat.id)) {
        callbacksRef.current.onToggleSeat(seat.id);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastHoverTs < 45) return;
      lastHoverTs = now;
      const seat = pickSeatAtClient(e.clientX, e.clientY);
      const nextId = seat?.id || null;
      if (nextId !== liveStateRef.current.hoveredId) {
        liveStateRef.current.hoveredId = nextId;
        setHoveredSeat(seat);
        renderer.domElement.style.cursor =
          seat && !liveStateRef.current.bookedSet.has(seat.id) ? 'pointer' : 'grab';
        applySeatStates();
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointermove', onPointerMove);

    const onResize = () => {
      if (!container || disposed) return;
      const w = Math.max(container.clientWidth, 320);
      const h = Math.max(container.clientHeight, 320);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    };
    window.addEventListener('resize', onResize);

    // Expose live imperative hooks
    sceneActionsRef.current = {
      applySeatStates,
      updateScreenTexture,
      transitionToMode,
      resetCamera,
      zoomBy,
    };

    // Initial paint
    updateScreenTexture();
    applySeatStates();
    if (liveStateRef.current.cameraMode === 'pov' && liveStateRef.current.povSeatId) {
      transitionToMode('pov', liveStateRef.current.povSeatId);
    }

    return () => {
      disposed = true;
      sceneActionsRef.current = null;
      cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      window.removeEventListener('resize', onResize);
      controls.removeEventListener('start', onControlStart);
      controls.removeEventListener('change', onControlChange);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      controls.dispose();
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [screen, theatreName]);

  // Sync dynamic props into mounted Three.js scene without tearing down canvas
  useEffect(() => {
    sceneActionsRef.current?.applySeatStates();
    sceneActionsRef.current?.updateScreenTexture();
  }, [bookedSeats, selectedSeats, movieTitle, languageLabel, showtimeLabel]);

  useEffect(() => {
    sceneActionsRef.current?.updateScreenTexture();
    sceneActionsRef.current?.transitionToMode(cameraMode, povSeatId);
  }, [cameraMode, povSeatId]);

  if (webglFailed) {
    return (
      <div className="p-8 text-center space-y-3 bg-[#0c0717]">
        <p className="text-sm text-[#f4c44e] font-semibold">3D WebGL is unavailable on this device.</p>
        <button
          type="button"
          onClick={onSwitchTo2D}
          className="px-4 py-2 rounded-xl bg-[#f02aa6] text-white text-xs font-semibold"
        >
          Use Interactive 2D Seat Map
        </button>
      </div>
    );
  }

  return (
    <div className="relative w-full h-[460px] sm:h-[560px] lg:h-[600px] bg-[#07050c] overflow-hidden select-none">
      {/* Isolated WebGL mount container */}
      <div
        ref={mountRef}
        className="w-full h-full touch-none"
        aria-label={`Interactive 3D auditorium for ${theatreName} ${screen.name}`}
      />

      {/* Minimal top-left theatre spec pill (NO backdrop-blur over WebGL) */}
      <div className="absolute top-3 left-3 z-10 pointer-events-none px-3.5 py-2 rounded-xl bg-[#0d071a]/88 border border-white/15">
        <p className="font-mono-tech text-[10px] text-[#f4c44e] tracking-wider uppercase">
          {screen.layoutLabel} · {screen.totalSeats} Seats
        </p>
        <p className="text-xs sm:text-sm font-semibold text-white leading-tight">
          {cameraMode === 'pov' && povSeatId
            ? `Audience POV · Seat ${povSeatId}`
            : `${screen.shortLabel} · ${screen.format}`}
        </p>
      </div>

      {/* Hover / Inspect Seat Readout (solid dark tint, no backdrop-blur) */}
      {hoveredSeat && (
        <div className="absolute top-3 right-3 z-10 pointer-events-none px-3.5 py-2 rounded-xl bg-[#0d071a]/92 border border-[#f4c44e]/45 text-xs">
          <p className="font-mono-tech font-bold text-white">
            Seat {hoveredSeat.id}{' '}
            <span className="text-[#f4c44e]">· {formatInr(hoveredSeat.price)}</span>
          </p>
          <p className="text-[11px] text-[#cbbfe5]">
            {hoveredSeat.tier} ({hoveredSeat.category}) ·{' '}
            {bookedSet.has(hoveredSeat.id)
              ? 'Booked'
              : selectedSet.has(hoveredSeat.id)
                ? 'Selected'
                : 'Available'}
          </p>
        </div>
      )}

      {/* Collapsible Bottom Control Dock (Zero backdrop-blur over WebGL!) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center max-w-[96%]">
        <button
          type="button"
          onClick={() => setDockOpen((v) => !v)}
          className="mb-1 px-3 py-1 rounded-t-lg bg-[#0d071a]/90 border border-b-0 border-white/15 text-[10px] font-mono-tech text-[#cbbfe5] hover:text-white inline-flex items-center gap-1"
        >
          {dockOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
          {dockOpen ? 'Hide Controls' : 'Show Controls'}
        </button>

        {dockOpen && (
          <div className="px-2.5 py-2 rounded-2xl bg-[#0d071a]/92 border border-white/15 shadow-[0_14px_34px_rgba(0,0,0,0.72)] flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => onCameraModeChange('overview')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                cameraMode === 'overview'
                  ? 'bg-[#f4c44e] text-[#110820]'
                  : 'bg-white/8 hover:bg-white/14 text-white'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              3D Overview
            </button>

            <button
              type="button"
              onClick={onRequestPov}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap ${
                cameraMode === 'pov'
                  ? 'bg-[#16a34a] text-white'
                  : 'bg-gradient-to-r from-[#f02aa6] to-[#cf1e89] hover:from-[#ff42b9] hover:to-[#e12798] text-white'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              Experience Your View
            </button>

            <button
              type="button"
              onClick={() => sceneActionsRef.current?.zoomBy(0.8)}
              aria-label="Zoom in"
              className="p-1.5 rounded-xl bg-white/8 hover:bg-white/14 text-white transition-colors"
            >
              <ZoomIn className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => sceneActionsRef.current?.zoomBy(1.25)}
              aria-label="Zoom out"
              className="p-1.5 rounded-xl bg-white/8 hover:bg-white/14 text-white transition-colors"
            >
              <ZoomOut className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => sceneActionsRef.current?.resetCamera()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/8 hover:bg-white/14 text-xs text-[#e5dcf9] hover:text-white transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>

            <button
              type="button"
              onClick={onSwitchTo2D}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white/8 hover:bg-white/14 text-xs text-[#e5dcf9] hover:text-white transition-colors whitespace-nowrap"
            >
              <Grid className="w-3.5 h-3.5" />
              2D Map
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
