import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

interface CinemaScreen3DProps {
  movieTitle: string;
  languageLabel: string;
  theatreName: string;
  showtimeLabel: string;
  selectedCount: number;
}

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

function drawScreenCanvas(
  canvas: HTMLCanvasElement,
  props: CinemaScreen3DProps,
  phase: number
): void {
  const ctx = canvas.getContext('2d')!;
  const w = canvas.width;
  const h = canvas.height;

  // Deep cinema screen projection backdrop
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#180726');
  bg.addColorStop(0.5, '#2b0d3e');
  bg.addColorStop(1, '#140622');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Moving subtle magenta & gold projector sweep
  const sweepX = ((Math.sin(phase) + 1) / 2) * w;
  const rad1 = ctx.createRadialGradient(sweepX, h * 0.42, 10, sweepX, h * 0.42, 420);
  rad1.addColorStop(0, 'rgba(240, 42, 166, 0.38)');
  rad1.addColorStop(1, 'rgba(240, 42, 166, 0)');
  ctx.fillStyle = rad1;
  ctx.fillRect(0, 0, w, h);

  const rad2 = ctx.createRadialGradient(w - sweepX * 0.7, h * 0.65, 10, w - sweepX * 0.7, h * 0.65, 360);
  rad2.addColorStop(0, 'rgba(244, 196, 78, 0.24)');
  rad2.addColorStop(1, 'rgba(244, 196, 78, 0)');
  ctx.fillStyle = rad2;
  ctx.fillRect(0, 0, w, h);

  // Subtle horizontal cinema scanlines
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
  for (let y = 0; y < h; y += 6) {
    ctx.fillRect(0, y, w, 1);
  }

  // Framing border
  ctx.strokeStyle = 'rgba(244, 196, 78, 0.45)';
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, w - 36, h - 36);

  // Title & info
  ctx.textAlign = 'center';
  ctx.fillStyle = '#f4c44e';
  ctx.font = '600 22px monospace';
  ctx.fillText(`NOW SCREENING · ${props.languageLabel.toUpperCase()}`, w / 2, 92);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 58px sans-serif';
  const title = props.movieTitle.length > 26 ? `${props.movieTitle.slice(0, 25)}…` : props.movieTitle;
  ctx.fillText(title.toUpperCase(), w / 2, 178);

  ctx.fillStyle = '#e5dcf9';
  ctx.font = '500 24px sans-serif';
  ctx.fillText(`${props.theatreName} · ${props.showtimeLabel}`, w / 2, 234);

  if (props.selectedCount > 0) {
    ctx.fillStyle = '#ff5ac2';
    ctx.font = '600 20px monospace';
    ctx.fillText(`${props.selectedCount} SEAT${props.selectedCount > 1 ? 'S' : ''} SELECTED`, w / 2, 282);
  } else {
    ctx.fillStyle = 'rgba(248, 245, 255, 0.65)';
    ctx.font = '500 19px monospace';
    ctx.fillText('ALL EYES THIS WAY · SELECT YOUR SEATS BELOW', w / 2, 282);
  }
}

export function CinemaScreen3D(props: CinemaScreen3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const prefersReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const isSoftwareGl = detectSoftwareGl();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setFallback(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);

    const width = Math.max(container.clientWidth, 300);
    const height = Math.max(container.clientHeight, 150);
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 40);
    camera.position.set(0, 0.25, 5.2);
    camera.lookAt(0, -0.05, 0);

    // Dynamic curved screen canvas texture
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 340;
    drawScreenCanvas(canvas, propsRef.current, 0);
    const screenTex = new THREE.CanvasTexture(canvas);
    screenTex.colorSpace = THREE.SRGBColorSpace;
    screenTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    // Build concave curved cinema screen (facing +Z camera)
    const arc = Math.PI * 0.42;
    const radius = 5.4;
    const screenGeo = new THREE.CylinderGeometry(radius, radius, 1.85, 48, 1, true, Math.PI - arc / 2, arc);
    // Flip normals/UV horizontally so texture reads left-to-right from inside arc
    screenGeo.scale(-1, 1, 1);

    const screenMat = new THREE.MeshBasicMaterial({
      map: screenTex,
      side: THREE.FrontSide,
    });
    const screenMesh = new THREE.Mesh(screenGeo, screenMat);
    screenMesh.position.set(0, 0.22, 4.15);
    scene.add(screenMesh);

    // Glowing curved top & bottom gold/magenta rail accents
    const railGeo = new THREE.CylinderGeometry(radius + 0.03, radius + 0.03, 0.055, 48, 1, true, Math.PI - arc / 2, arc);
    railGeo.scale(-1, 1, 1);
    const topRailMat = new THREE.MeshBasicMaterial({ color: 0xf4c44e, side: THREE.DoubleSide });
    const botRailMat = new THREE.MeshBasicMaterial({ color: 0xf02aa6, side: THREE.DoubleSide });

    const topRail = new THREE.Mesh(railGeo, topRailMat);
    topRail.position.set(0, 1.17, 4.15);
    scene.add(topRail);

    const botRail = new THREE.Mesh(railGeo, botRailMat);
    botRail.position.set(0, -0.73, 4.15);
    scene.add(botRail);

    // Soft glowing floor reflection apron beneath screen
    const apronGeo = new THREE.PlaneGeometry(7.2, 2.2);
    const apronCanvas = document.createElement('canvas');
    apronCanvas.width = 512;
    apronCanvas.height = 128;
    const actx = apronCanvas.getContext('2d')!;
    const agrad = actx.createRadialGradient(256, 0, 10, 256, 0, 260);
    agrad.addColorStop(0, 'rgba(240, 42, 166, 0.45)');
    agrad.addColorStop(0.55, 'rgba(244, 196, 78, 0.14)');
    agrad.addColorStop(1, 'rgba(7, 5, 12, 0)');
    actx.fillStyle = agrad;
    actx.fillRect(0, 0, 512, 128);
    const apronTex = new THREE.CanvasTexture(apronCanvas);
    apronTex.colorSpace = THREE.SRGBColorSpace;
    const apronMat = new THREE.MeshBasicMaterial({
      map: apronTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const apron = new THREE.Mesh(apronGeo, apronMat);
    apron.rotation.x = -Math.PI / 2;
    apron.position.set(0, -0.85, -0.45);
    scene.add(apron);

    const handleResize = () => {
      if (!container) return;
      const w = Math.max(container.clientWidth, 300);
      const h = Math.max(container.clientHeight, 150);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    let disposed = false;
    let frameId = 0;
    let elapsed = 0;
    let lastDraw = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        frameId = window.setTimeout(cb, 120);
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
          frameId = window.setTimeout(poll, 8);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 120);
        }
      };
      frameId = window.setTimeout(poll, 8);
    }

    const renderFrame = (timeMs: number) => {
      if (disposed) return;
      elapsed = timeMs * 0.001;
      // Redraw dynamic canvas texture smoothly at ~12fps to stay ultra-fast
      if (timeMs - lastDraw > 85) {
        drawScreenCanvas(canvas, propsRef.current, elapsed * 0.85);
        screenTex.needsUpdate = true;
        lastDraw = timeMs;
      }
      renderer.render(scene, camera);
      if (!prefersReduced) {
        if (isSoftwareGl) {
          afterDraw(() => renderFrame(performance.now()));
        } else {
          frameId = requestAnimationFrame(renderFrame);
        }
      }
    };

    renderFrame(0);

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      screenGeo.dispose();
      railGeo.dispose();
      apronGeo.dispose();
      screenMat.dispose();
      topRailMat.dispose();
      botRailMat.dispose();
      apronMat.dispose();
      screenTex.dispose();
      apronTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  if (fallback) {
    return (
      <div className="relative mx-auto max-w-3xl h-36 rounded-t-[100%] border-t-2 border-[#f4c44e]/70 bg-gradient-to-b from-[#f02aa6]/25 via-[#2a1140]/60 to-transparent flex flex-col items-center justify-center px-6 text-center">
        <span className="font-mono-tech text-[11px] text-[#f4c44e] tracking-widest">
          NOW SCREENING · {props.languageLabel.toUpperCase()}
        </span>
        <span className="font-display text-2xl sm:text-3xl font-bold text-white truncate max-w-full">
          {props.movieTitle}
        </span>
        <span className="text-xs text-[#c7bddb]">{props.theatreName} · {props.showtimeLabel}</span>
      </div>
    );
  }

  return (
    <div className="relative w-full h-44 sm:h-56 overflow-hidden">
      <div ref={mountRef} className="w-full h-full" aria-label={`Curved 3D cinema screen showing ${props.movieTitle}`} />
    </div>
  );
}
